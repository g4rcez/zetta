import {
  GENESIS_HASH,
  prepareSeal,
  sealMessage,
  type AuditEventRow,
  type AuditSealRow,
} from "@zetta/core/audit-seal";
import { tenant, type Database } from "@zetta/db";
import { and, asc, desc, gte, lt, sql, type SQL } from "@zetta/db/query";
import { auditEvent, auditSeal } from "@zetta/db/schema/features";
import type { AuditKeys } from "./keys";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How many days one call seals, so the first run over a long history does not hold the tick. The next tick carries on. */
const DAYS_PER_CALL = 31;

/** The start of the UTC day `d` falls in. */
export const utcDay = (d: Date) => new Date(Math.floor(d.getTime() / DAY) * DAY);

/**
 * The newest moment a seal may end at: the start of the UTC day that began at least an hour ago. The hour is a grace: a row's
 * `created_at` is its transaction's start, so a row stamped just before midnight can be committed a little after it.
 */
export const sealableBefore = (now: Date) => utcDay(new Date(now.getTime() - HOUR));

/** SQL that is true when this workspace has events that a seal can take now: the ticker runs the unit only then. */
export function auditSealWork(now: Date): SQL {
  const limit = sealableBefore(now).toISOString();
  return sql`exists (
    select 1 from ${auditEvent}
    where ${auditEvent.createdAt} >= coalesce((select max(${auditSeal.periodEnd}) from ${auditSeal}), '-infinity'::timestamptz)
      and ${auditEvent.createdAt} < ${limit}::timestamptz
  )`;
}

type EventRow = typeof auditEvent.$inferSelect;
const toRow = (e: EventRow): AuditEventRow => ({ ...e });

export type SealRecord = typeof auditSeal.$inferSelect;
export const toSealRow = (s: SealRecord): AuditSealRow => ({
  workspaceId: s.workspaceId,
  seq: s.seq,
  periodStart: s.periodStart.toISOString(),
  periodEnd: s.periodEnd.toISOString(),
  firstEventId: s.firstEventId,
  lastEventId: s.lastEventId,
  eventCount: s.eventCount,
  prevHash: s.prevHash,
  hash: s.hash,
  signature: s.signature,
  keyId: s.keyId,
  eventsPrunedAt: s.eventsPrunedAt ? s.eventsPrunedAt.toISOString() : null,
});

/**
 * Seals the closed days of the workspace the call runs in. A seal covers the events from the end of the previous seal to the end of
 * the next day that has any, so a quiet stretch is folded into the next seal and nothing between two seals is left uncovered. Runs
 * inside a workspace (the ticker's lane), so its queries see only that workspace's rows.
 */
export function createAuditSealer(db: Database, keys: AuditKeys) {
  async function sealOnce(now: Date = new Date()): Promise<number> {
    const workspaceId = tenant.current();
    if (!workspaceId) throw new Error("audit seal runs inside a workspace");
    const limit = sealableBefore(now);
    let made = 0;
    for (let i = 0; i < DAYS_PER_CALL; i++) {
      const [last] = await db.select().from(auditSeal).orderBy(desc(auditSeal.seq)).limit(1);
      const from = last?.periodEnd;
      // The first event not yet sealed.
      const [first] = await db
        .select({ at: auditEvent.createdAt })
        .from(auditEvent)
        .where(from ? gte(auditEvent.createdAt, from) : undefined)
        .orderBy(asc(auditEvent.createdAt))
        .limit(1);
      if (!first || first.at >= limit) break;
      const periodStart = from ?? utcDay(first.at);
      const periodEnd = new Date(utcDay(first.at).getTime() + DAY);
      const events = await db
        .select()
        .from(auditEvent)
        .where(and(gte(auditEvent.createdAt, periodStart), lt(auditEvent.createdAt, periodEnd)))
        .orderBy(asc(auditEvent.id));
      const prepared = prepareSeal({
        workspaceId,
        seq: (last?.seq ?? 0) + 1,
        periodStart,
        periodEnd,
        prevHash: last?.hash ?? GENESIS_HASH,
        events: events.map(toRow),
      });
      const { keyId, signature } = await keys.sign(sealMessage(prepared));
      const inserted = await db
        .insert(auditSeal)
        .values({
          seq: prepared.seq,
          periodStart,
          periodEnd,
          firstEventId: prepared.firstEventId,
          lastEventId: prepared.lastEventId,
          eventCount: prepared.eventCount,
          prevHash: prepared.prevHash,
          hash: prepared.hash,
          signature,
          keyId,
        })
        // Another process sealed this number first: its seal stands.
        .onConflictDoNothing()
        .returning({ seq: auditSeal.seq });
      if (!inserted.length) break;
      made++;
    }
    return made;
  }
  return { sealOnce };
}
export type AuditSealer = ReturnType<typeof createAuditSealer>;
