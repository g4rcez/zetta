import type { Database } from "@zetta/db";
import { and, eq, getTableColumns, notInArray } from "@zetta/db/query";
import { auditEvent } from "@zetta/db/schema/features";
import { topics } from "@zetta/core/live-topics";
import { events } from "../events/bus";
import { keyset, type PageInput } from "../pagination";

export type AuditKind = (typeof auditEvent.$inferInsert)["kind"];
export type AuditOutcome = (typeof auditEvent.$inferInsert)["outcome"];
/** `detail` is a short closed token (e.g. a tool kind or an action name), never user text, URLs, prompts or provider errors. */
const SAFE_DETAIL = /^[a-z0-9_:.-]{1,40}$/;

/** `prefix:tool` when the tool name fits the closed token shape, else just the prefix (tool names come from third-party servers). */
export const auditToolDetail = (prefix: string, tool: string) => {
  const d = `${prefix}:${tool.toLowerCase()}`;
  return SAFE_DETAIL.test(d) ? d : prefix;
};

/** Best-effort audit write: never throws and never blocks the caller's work. */
export async function audit(
  db: Pick<Database, "insert">,
  ownerUserId: string,
  e: {
    kind: AuditKind;
    outcome: AuditOutcome;
    botId?: string | null;
    subjectId?: string | null;
    detail?: string;
    /** Token counts of a `harness_run` (see TokenUsage in chat/claude-stream.ts). Absent for harnesses that do not report them. */
    usage?: {
      input: number;
      cacheRead: number;
      cacheWrite: number;
      output: number;
      /** Millionths of a US dollar, as the engine reported it. Absent: the engine reports none, and the row says `unknown`. */
      costMicroUsd?: number | undefined;
    };
    /** How long a `harness_run` took, in ms (the bot's numbers read the median and the slowest 10%). */
    durationMs?: number;
    /** A `harness_run` on an agent account: the account, and its owner when that is not the person who asked. */
    accountId?: string | null;
    payerUserId?: string | null;
    /** A plugin `tool_call`: whose account at the app it used (a person's id, or `team:<server id>`). */
    accountOwner?: string | null;
    /** The workspace rule that refused the action or asked first, with its description as it reads now (modules/workspace-rules). */
    rule?: { id: string; description: string };
  },
) {
  try {
    await db.insert(auditEvent).values({
      ownerUserId,
      kind: e.kind,
      outcome: e.outcome,
      botId: e.botId ?? null,
      subjectId: e.subjectId ?? null,
      detail: e.detail && SAFE_DETAIL.test(e.detail) ? e.detail : null,
      accountId: e.accountId ?? null,
      payerUserId: e.payerUserId ?? null,
      accountOwner: e.accountOwner ?? null,
      ruleId: e.rule?.id || null,
      ruleDescription: e.rule ? e.rule.description.slice(0, 300) : null,
      costMicroUsd: e.usage?.costMicroUsd ?? null,
      costSource:
        e.kind === "harness_run"
          ? e.usage?.costMicroUsd === undefined
            ? "unknown"
            : "reported"
          : null,
      inputTokens: e.usage?.input ?? null,
      cacheReadTokens: e.usage?.cacheRead ?? null,
      cacheWriteTokens: e.usage?.cacheWrite ?? null,
      outputTokens: e.usage?.output ?? null,
      durationMs:
        e.durationMs !== undefined && Number.isFinite(e.durationMs)
          ? Math.max(0, Math.min(Math.round(e.durationMs), 2_147_000_000))
          : null,
    });
    // The last run's outcome is part of the bot's status.
    if (e.kind === "harness_run") events.publish([ownerUserId], topics.botStatus);
  } catch {
    /* auditing must not break the product */
  }
}

const PROBLEM_FREE: AuditOutcome[] = ["ok", "cancelled", "busy", "denied", "held"];

/** Owner-scoped activity, newest first, a page at a time. */
export async function listActivity(
  db: Pick<Database, "select">,
  ownerUserId: string,
  opts: PageInput & { kind?: AuditKind; outcome?: AuditOutcome | "problems" } = {},
) {
  const k = keyset(
    [
      { expr: auditEvent.createdAt, type: "timestamptz" },
      { expr: auditEvent.id, type: "uuid" },
    ],
    "desc",
    opts,
  );
  const page = k.page(
    await db
      .select({ ...getTableColumns(auditEvent), cursorKey: k.key })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.ownerUserId, ownerUserId),
          opts.kind ? eq(auditEvent.kind, opts.kind) : undefined,
          // `problems`: everything a person may need to look into. A stop on purpose, a busy server, a refused action and a held one
          // are not problems; a limit is.
          opts.outcome === "problems"
            ? notInArray(auditEvent.outcome, PROBLEM_FREE)
            : opts.outcome
              ? eq(auditEvent.outcome, opts.outcome)
              : undefined,
          k.after,
        ),
      )
      .orderBy(...k.orderBy)
      .limit(k.limit),
  );
  return {
    items: page.items.map(({ ownerUserId: _o, ...e }) => e),
    nextCursor: page.nextCursor,
  };
}

export function outcomeOf(code: string | undefined): AuditOutcome {
  switch (code) {
    case undefined:
      return "ok";
    case "timeout":
      return "timeout";
    case "cancelled":
      return "cancelled";
    case "busy":
      return "busy";
    case "auth_required":
    // A person has to fix this one too; the run log has no separate word for it.
    case "account_needs_container":
      return "auth_required";
    case "not_installed":
      return "not_installed";
    // A usage limit, here or in the workspace: its own word, so the run log can show the limits that stopped bots.
    case "quota":
    case "workspace_quota":
      return "quota";
    // The bot's own monthly budget: not a limit of the engine, so it has its own word and nothing treats it as one.
    case "budget_exceeded":
      return "budget";
    default:
      return "failed";
  }
}
