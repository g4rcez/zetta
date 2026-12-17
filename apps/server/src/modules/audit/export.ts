import {
  csvCell,
  type AuditEventRow,
  type AuditPack,
  type AuditPublicKey,
} from "@zetta/core/audit-seal";
import { tenant, type Database } from "@zetta/db";
import { and, asc, desc, gte, lt, sql } from "@zetta/db/query";
import { auditEvent, auditSeal, configProposal } from "@zetta/db/schema/features";
import { identityAudit } from "@zetta/db/schema/identity";
import { isRoot, type ActiveActor } from "../identity/access";
import { pageArray, type PageInput } from "../pagination";
import type { AuditKeys } from "./keys";
import { toSealRow, type SealRecord } from "./seal";

const DAY = 24 * 3_600_000;
/** The longest range one export covers. */
export const EXPORT_MAX_DAYS = 366;
/** A pack with more events than this is refused: ask for a shorter range. */
export const EXPORT_MAX_EVENTS = 250_000;

export class AuditExportError extends Error {
  constructor(
    readonly code: "BAD_RANGE" | "TOO_LARGE",
    message: string,
  ) {
    super(message);
  }
}

/** The range an export asks for, checked: both ends dates, `from` before `to`, no longer than a year. */
export function exportRange(from: string, to: string) {
  const a = new Date(from);
  const b = new Date(to);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || a >= b)
    throw new AuditExportError("BAD_RANGE", "Pick a start before the end.");
  if (b.getTime() - a.getTime() > EXPORT_MAX_DAYS * DAY)
    throw new AuditExportError("BAD_RANGE", `A range is at most ${EXPORT_MAX_DAYS} days.`);
  return { from: a, to: b };
}

export function createAuditExport(db: Database, keys: AuditKeys) {
  /** The seals of the workspace the call runs in, newest first, a page at a time. */
  async function sealsPage(input: PageInput = {}) {
    const rows: SealRecord[] = await db.select().from(auditSeal).orderBy(desc(auditSeal.seq));
    return pageArray(rows.map(toSealRow), input);
  }

  /** Where the chain stands, for the Governance page. */
  async function status() {
    const [last] = await db.select().from(auditSeal).orderBy(desc(auditSeal.seq)).limit(1);
    const [unsealed] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(auditEvent)
      .where(last ? gte(auditEvent.createdAt, last.periodEnd) : undefined);
    return {
      sealedThrough: last ? last.periodEnd.toISOString() : null,
      lastSealSeq: last?.seq ?? 0,
      lastSealHash: last?.hash ?? null,
      lastSealedAt: last ? last.createdAt.toISOString() : null,
      eventsNotSealedYet: unsealed?.n ?? 0,
    };
  }

  /**
   * Everything needed to check a range offline. The range is widened to whole sealed days, since a seal can only be checked against all
   * the events of its day.
   */
  async function pack(actor: ActiveActor, range: { from: Date; to: Date }): Promise<AuditPack> {
    const workspaceId = tenant.current();
    if (!workspaceId) throw new Error("audit export runs inside a workspace");
    const seals: SealRecord[] = await db
      .select()
      .from(auditSeal)
      .where(
        and(
          sql`${auditSeal.periodEnd} > ${range.from.toISOString()}::timestamptz`,
          lt(auditSeal.periodStart, range.to),
        ),
      )
      .orderBy(asc(auditSeal.seq));
    const from = new Date(
      Math.min(range.from.getTime(), ...seals.map((s) => s.periodStart.getTime())),
    );
    const to = new Date(Math.max(range.to.getTime(), ...seals.map((s) => s.periodEnd.getTime())));
    const events = await db
      .select()
      .from(auditEvent)
      .where(and(gte(auditEvent.createdAt, from), lt(auditEvent.createdAt, to)))
      .orderBy(asc(auditEvent.id))
      .limit(EXPORT_MAX_EVENTS + 1);
    if (events.length > EXPORT_MAX_EVENTS)
      throw new AuditExportError(
        "TOO_LARGE",
        "That range holds too many events. Pick a shorter one.",
      );
    const keyIds = new Set(seals.map((s) => s.keyId));
    const allKeys: AuditPublicKey[] = (await keys.publicKeys()).filter((k) => keyIds.has(k.id));
    const approvals = await db
      .select({
        id: configProposal.id,
        kind: configProposal.kind,
        status: configProposal.status,
        decidedBy: configProposal.decidedBy,
        decidedAt: configProposal.decidedAt,
        createdAt: configProposal.createdAt,
        ownerUserId: configProposal.ownerUserId,
        proposedByBotId: configProposal.proposedByBotId,
      })
      .from(configProposal)
      .where(and(gte(configProposal.decidedAt, range.from), lt(configProposal.decidedAt, range.to)))
      .orderBy(asc(configProposal.decidedAt))
      .limit(EXPORT_MAX_EVENTS);
    const installation = isRoot(actor)
      ? await db
          .select({
            id: identityAudit.id,
            eventKind: identityAudit.eventKind,
            actorKind: identityAudit.actorKind,
            actorUserId: identityAudit.actorUserId,
            subjectUserId: identityAudit.subjectUserId,
            occurredAt: identityAudit.occurredAt,
          })
          .from(identityAudit)
          .where(
            and(gte(identityAudit.occurredAt, range.from), lt(identityAudit.occurredAt, range.to)),
          )
          .orderBy(asc(identityAudit.occurredAt))
      : undefined;
    return {
      version: 1,
      workspaceId,
      range: { from: from.toISOString(), to: to.toISOString() },
      generatedAt: new Date().toISOString(),
      events: events.map((e) => ({ ...e, createdAt: e.createdAt.toISOString() })),
      seals: seals.map(toSealRow),
      keys: allKeys,
      approvals,
      ...(installation ? { installation } : {}),
      manifest: {
        events: events.length,
        seals: seals.length,
        firstSealHash: seals[0]?.hash ?? null,
        lastSealHash: seals.at(-1)?.hash ?? null,
      },
    };
  }

  return { sealsPage, status, pack };
}
export type AuditExport = ReturnType<typeof createAuditExport>;

const CSV_COLUMNS: readonly (keyof AuditEventRow)[] = [
  "id",
  "createdAt",
  "ownerUserId",
  "kind",
  "outcome",
  "botId",
  "subjectId",
  "detail",
  "accountId",
  "payerUserId",
  "accountOwner",
  "inputTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "outputTokens",
  "durationMs",
  "ruleId",
  "ruleDescription",
];

/** The events of a pack as CSV, one row each, every cell made safe to open in a spreadsheet. */
export function eventsCsv(events: readonly AuditEventRow[]): string {
  const rows = events.map((e) => CSV_COLUMNS.map((c) => csvCell(e[c])).join(","));
  return `${[CSV_COLUMNS.join(","), ...rows].join("\r\n")}\r\n`;
}
