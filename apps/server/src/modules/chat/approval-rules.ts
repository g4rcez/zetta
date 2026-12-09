import type { Database } from "@zetta/db";
import { and, desc, eq, isNull, ne, notInArray, or } from "@zetta/db/query";
import { approvalRule } from "@zetta/db/schema/features";
import { keyset, type PageInput } from "../pagination";

/**
 * "Always allow for this bot" on an approval card. The person answers a kind of card once, and the same kind of change by the same bot
 * applies from then on without asking (each one still shows as a receipt). A rule is per person and bot, listed and revoked on the bot
 * page.
 *
 * Some cards are never remembered: a permission grant (rm, sudo, mail), skills from outside, host code, a new computer, a plugin's
 * question and a room brief from outside people. Each of those is a decision about one specific thing, not a kind of change.
 */
export const NEVER_REMEMBERED = new Set([
  "bot_permission",
  "install_skills",
  "publish_app",
  "create_vm",
  "tool_resume",
  "discussion_brief",
]);

/**
 * Chief tools whose changes are never remembered, whatever the action: one rule would cover every action of the tool. The company chart is
 * shared by everyone and an administrator's choice each time (adding a seat and removing one are not the same decision). A mailbox: which
 * bot reads the person's mail, and disconnecting it, are decisions about one mailbox each time. A server setting changes the behaviour of the whole
 * installation: each one is its own decision. So is installing an agent CLI on the server.
 */
export const NEVER_REMEMBERED_TOOLS = new Set([
  "org",
  "team:people",
  "workflow_gate",
  "mailbox",
  "phone",
  "setting",
  "engine",
]);

/** What narrows a broad kind: the tool of a chief action, the call kinds of a held bot action. Empty for the other kinds. */
export function actionKeyOf(kind: string, patch: unknown): string {
  const p = (patch ?? {}) as { tool?: unknown; op?: unknown; calls?: unknown };
  // Adding a person to a team widens who reads its rooms: that is a decision each time, apart from the rest of the team tool.
  if (
    kind === "chief_action" &&
    p.tool === "team" &&
    (p.op === "add_people" || p.op === "remove_people")
  )
    return "team:people";
  if (kind === "chief_action" && typeof p.tool === "string") return p.tool;
  if (kind === "bot_action" && Array.isArray(p.calls))
    return [
      ...new Set(
        p.calls
          .map((c) => (c && typeof c === "object" ? (c as { kind?: unknown }).kind : undefined))
          .filter((k): k is string => typeof k === "string"),
      ),
    ]
      .sort()
      .join(",");
  return "";
}

/** A held bot action that runs a saved script: the code, not the kind of call, is what the person decided on. */
const runsSavedScript = (kind: string, patch: unknown): boolean =>
  kind === "bot_action" &&
  Array.isArray((patch as { calls?: unknown } | null)?.calls) &&
  ((patch as { calls: unknown[] }).calls as unknown[]).some((c) => {
    const call = c as { kind?: unknown; args?: { action?: unknown } } | null;
    return call?.kind === "playground" && call.args?.action === "run";
  });

export function canRemember(kind: string, patch: unknown): boolean {
  if (NEVER_REMEMBERED.has(kind)) return false;
  if (runsSavedScript(kind, patch)) return false;
  // A chief action with no named tool, or a held bot action with no calls, cannot be narrowed: it would allow too much.
  if ((kind === "chief_action" || kind === "bot_action") && !actionKeyOf(kind, patch)) return false;
  if (kind === "chief_action" && NEVER_REMEMBERED_TOOLS.has(actionKeyOf(kind, patch))) return false;
  return true;
}

/** A rule already saved for a kind that is no longer remembered stops working (`match` refuses it); this keeps it off the list too. */
const stillRemembered = (r: { kind: string; actionKey: string }) =>
  r.kind !== "chief_action" || !NEVER_REMEMBERED_TOOLS.has(r.actionKey);

const LABELS: Record<string, string> = {
  config: "Change its own settings",
  create_bot: "Create bots",
  create_routine: "Create routines",
  create_workflow: "Create workflows",
  open_discussion: "Open rooms with other bots",
  start_loop: "Start goal loops",
  team_goals: "Give team members goals",
  create_memory_item: "Save to memory",
  chief_action: "Setup action",
  bot_action: "Run",
};
export const ruleLabel = (kind: string, actionKey: string) =>
  [LABELS[kind] ?? kind, actionKey].filter(Boolean).join(": ");

export function createApprovalRules(db: Database) {
  return {
    /** The active rule that covers this card, if any. */
    async match(
      ownerUserId: string,
      botId: string | null,
      kind: string,
      patch: unknown,
      /** The chat the card comes from: a rule for that chat, or for every chat of the bot, covers it. */
      conversationId?: string,
    ) {
      if (!botId || !canRemember(kind, patch)) return undefined;
      const [row] = await db
        .select()
        .from(approvalRule)
        .where(
          and(
            eq(approvalRule.ownerUserId, ownerUserId),
            eq(approvalRule.botId, botId),
            eq(approvalRule.kind, kind),
            eq(approvalRule.actionKey, actionKeyOf(kind, patch)),
            eq(approvalRule.status, "active"),
            conversationId
              ? or(
                  isNull(approvalRule.conversationId),
                  eq(approvalRule.conversationId, conversationId),
                )
              : isNull(approvalRule.conversationId),
          ),
        )
        .limit(1);
      return row;
    },
    /** Saves "Always allow" from the card the person just approved. Repeating it for the same kind keeps one rule. */
    async remember(
      ownerUserId: string,
      p: { id: string; botId: string | null; kind: string; patch: unknown },
      /** "Allow for this chat": only this conversation. Absent: every chat of the bot. */
      conversationId?: string,
    ) {
      if (!p.botId || !canRemember(p.kind, p.patch)) return undefined;
      const existing = await this.match(ownerUserId, p.botId, p.kind, p.patch, conversationId);
      if (existing && (existing.conversationId ?? undefined) === conversationId) return existing;
      if (existing && !existing.conversationId) return existing; // already allowed in every chat
      const actionKey = actionKeyOf(p.kind, p.patch);
      const [row] = await db
        .insert(approvalRule)
        .values({
          ownerUserId,
          botId: p.botId,
          kind: p.kind,
          actionKey,
          label: ruleLabel(p.kind, actionKey),
          sourceProposalId: p.id,
          conversationId: conversationId ?? null,
        })
        .returning();
      return row;
    },
    async list(ownerUserId: string, botId: string) {
      const rows = await db
        .select({
          id: approvalRule.id,
          kind: approvalRule.kind,
          actionKey: approvalRule.actionKey,
          label: approvalRule.label,
          conversationId: approvalRule.conversationId,
          createdAt: approvalRule.createdAt,
        })
        .from(approvalRule)
        .where(
          and(
            eq(approvalRule.ownerUserId, ownerUserId),
            eq(approvalRule.botId, botId),
            eq(approvalRule.status, "active"),
          ),
        )
        .orderBy(desc(approvalRule.createdAt));
      return rows.filter(stillRemembered);
    },
    /** `list`, a page at a time. The same rows are left out in the query, so that no page comes back short. */
    async listPage(ownerUserId: string, botId: string, input: PageInput = {}) {
      const k = keyset(
        [
          { expr: approvalRule.createdAt, type: "timestamptz" },
          { expr: approvalRule.id, type: "uuid" },
        ],
        "desc",
        input,
      );
      const rows = await db
        .select({
          id: approvalRule.id,
          kind: approvalRule.kind,
          actionKey: approvalRule.actionKey,
          label: approvalRule.label,
          conversationId: approvalRule.conversationId,
          createdAt: approvalRule.createdAt,
          cursorKey: k.key,
        })
        .from(approvalRule)
        .where(
          and(
            eq(approvalRule.ownerUserId, ownerUserId),
            eq(approvalRule.botId, botId),
            eq(approvalRule.status, "active"),
            or(
              ne(approvalRule.kind, "chief_action"),
              notInArray(approvalRule.actionKey, [...NEVER_REMEMBERED_TOOLS]),
            ),
            k.after,
          ),
        )
        .orderBy(...k.orderBy)
        .limit(k.limit);
      return k.page(rows);
    },
    async revoke(ownerUserId: string, id: string) {
      const [row] = await db
        .update(approvalRule)
        .set({ status: "revoked", revokedAt: new Date() })
        .where(
          and(
            eq(approvalRule.id, id),
            eq(approvalRule.ownerUserId, ownerUserId),
            eq(approvalRule.status, "active"),
          ),
        )
        .returning({ id: approvalRule.id });
      return row;
    },
  };
}
export type ApprovalRules = ReturnType<typeof createApprovalRules>;
