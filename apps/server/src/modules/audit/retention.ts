import { tenant, type Database } from "@zetta/db";
import { and, isNull, lt, lte, sql } from "@zetta/db/query";
import { auditEvent, auditSeal } from "@zetta/db/schema/features";
import { readSetting, type SettingsReader } from "../settings/service";

const YEARS = { "1y": 1, "2y": 2, "5y": 5 } as const;

/**
 * Removes events older than the workspace's `auditRetention`, and only ones a seal already covers: an event that is not sealed yet is
 * never removed. The seals of the days it cleared are marked, so a pack knows their events are gone on purpose and checks only their
 * chain and signature. Runs inside a workspace.
 */
export function createAuditRetention(db: Database, settings?: SettingsReader) {
  return {
    async pruneOnce(now: Date = new Date()): Promise<number> {
      const workspaceId = tenant.current();
      if (!workspaceId) throw new Error("audit retention runs inside a workspace");
      const keep = await readSetting(settings, "auditRetention", { organizationId: workspaceId });
      const years = keep in YEARS ? YEARS[keep as keyof typeof YEARS] : undefined;
      // "forever", or a value this code does not know: nothing is removed.
      if (!years) return 0;
      const cutoff = new Date(now);
      cutoff.setUTCFullYear(cutoff.getUTCFullYear() - years);
      // Only what a seal covers: the older of the cutoff and the end of the last seal.
      const removed = await db
        .delete(auditEvent)
        .where(
          and(
            lt(auditEvent.createdAt, cutoff),
            lt(auditEvent.createdAt, sql`(select max(${auditSeal.periodEnd}) from ${auditSeal})`),
          ),
        )
        .returning({ id: auditEvent.id });
      if (removed.length)
        await db
          .update(auditSeal)
          .set({ eventsPrunedAt: now })
          .where(and(lte(auditSeal.periodEnd, cutoff), isNull(auditSeal.eventsPrunedAt)));
      return removed.length;
    },
  };
}
export type AuditRetention = ReturnType<typeof createAuditRetention>;
