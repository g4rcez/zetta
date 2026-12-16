import {
  NEVER_REMEMBERED,
  NEVER_REMEMBERED_CALLS,
  NEVER_REMEMBERED_TOOLS,
} from "@zetta/core/approval-never-remembered";
import type { Database } from "@zetta/db";
import { and, desc, eq, isNull, ne, notInArray, or } from "@zetta/db/query";
import { approvalRule } from "@zetta/db/schema/features";
import { keyset, type PageInput } from "../pagination";
import { mayRemember, type ActionKind, type AskPolicy } from "@zetta/core/action-kinds";
import type { SettingsReader } from "../settings/service";
import { askPolicy, cardActionKinds, kindKey } from "./ask-first";

/**
 * "Always allow for this bot" on an approval card. The person answers a kind of card once, and the same kind of change by the same bot
 * applies from then on without asking (each one still shows as a receipt). A rule is per person and bot, listed and revoked on the bot
 * page.
 *
 * The cards that are never remembered (`NEVER_REMEMBERED`, `NEVER_REMEMBERED_TOOLS`) are one list in `@zetta/core`, shared with the web.
 *
 * A card that has a kind of action (`@zetta/core/action-kinds`: delete, send, share, post, pay, credentials) is its own thing to
 * remember: the kind is part of the rule's key, so an answer given on an ordinary card never covers a payment or a send of the same
 * tool, and the other way round. While the workspace sets a kind to "ask every time", a card of that kind is not remembered and no
 * saved rule covers it; the rule stays stored and counts again when the setting goes back.
 */
export { NEVER_REMEMBERED, NEVER_REMEMBERED_TOOLS };

/** The longest key a rule keeps. A card whose key would be longer (many tools on one card) is answered each time. */
const KEY_MAX = 300;

/** What narrows a broad kind: the tool of a chief action, the call kinds of a held bot action. Empty for the other kinds. */
function baseKeyOf(kind: string, patch: unknown): string {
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

/** The key of a rule: what narrows the kind of card, then the kinds of action the card has and what they act on. */
export function actionKeyOf(kind: string, patch: unknown): string {
  const base = baseKeyOf(kind, patch);
  // A chief tool that is never remembered has no rule to tell apart: its key stays the tool's name.
  if (kind === "chief_action" && NEVER_REMEMBERED_TOOLS.has(base)) return base;
  return `${base}${kindKey(kind, patch, cardActionKinds(kind, patch))}`;
}

/** A held bot action that runs a saved script: the code, not the kind of call, is what the person decided on. */
const runsSavedScript = (kind: string, patch: unknown): boolean =>
  kind === "bot_action" &&
  Array.isArray((patch as { calls?: unknown } | null)?.calls) &&
  ((patch as { calls: unknown[] }).calls as unknown[]).some((c) => {
    const call = c as { kind?: unknown; args?: { action?: unknown } } | null;
    return call?.kind === "playground" && call.args?.action === "run";
  });

/** The card holds a call a workspace rule asks a person to approve (the chat service writes `workspaceRules` on it). */
const heldByWorkspaceRule = (patch: unknown): boolean => {
  const held = (patch as { workspaceRules?: unknown } | null)?.workspaceRules;
  return Array.isArray(held) && held.length > 0;
};

/** What the fixed list says about a card, whatever the workspace chose: see `@zetta/core/approval-never-remembered`. */
function fixedVerdict(kind: string, patch: unknown): "remembered" | "never" {
  if (NEVER_REMEMBERED.has(kind)) return "never";
  if (runsSavedScript(kind, patch)) return "never";
  // A workspace rule asked first for a call on this card (modules/workspace-rules): an "always" would outlive the rule, so it is answered once.
  if (heldByWorkspaceRule(patch)) return "never";
  if (
    kind === "bot_action" &&
    baseKeyOf(kind, patch)
      .split(",")
      .some((k) => NEVER_REMEMBERED_CALLS.has(k))
  )
    return "never";
  // A chief action with no named tool, or a held bot action with no calls, cannot be narrowed: it would allow too much.
  if ((kind === "chief_action" || kind === "bot_action") && !baseKeyOf(kind, patch)) return "never";
  if (kind === "chief_action" && NEVER_REMEMBERED_TOOLS.has(baseKeyOf(kind, patch))) return "never";
  if (actionKeyOf(kind, patch).length > KEY_MAX) return "never";
  return "remembered";
}

/**
 * Whether a card's answer may be remembered. `policy` is what the workspace says for the card's kinds of action (`askPolicy`):
 * "ask_every_time" refuses, and so does the fixed list, each on its own.
 */
export function canRemember(
  kind: string,
  patch: unknown,
  policy: AskPolicy = "members_choose",
): boolean {
  return mayRemember(fixedVerdict(kind, patch), policy);
}

/** What a card tells the person about its kinds: which they are, and whether the answer can be more than "this time". */
export type CardAnswers = {
  actionKinds: ActionKind[];
  /** `once`: allow this time or deny. `remember`: also "for this chat" and "always for this bot". */
  answers: "once" | "remember";
  /** Why only once, when the workspace decided it: the card says so. */
  askEveryTime: ActionKind[];
};

/** A rule already saved for a kind that is no longer remembered stops working (`match` refuses it); this keeps it off the list too. */
const stillRemembered = (r: { kind: string; actionKey: string }) =>
  r.kind !== "chief_action" || !NEVER_REMEMBERED_TOOLS.has(r.actionKey.split("!")[0]!);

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
/** `plugin!send@mail.send` reads "Run: plugin (send: mail.send)". */
export const ruleLabel = (kind: string, actionKey: string) => {
  const [base = "", kinds] = actionKey.split("!");
  const [names = "", targets] = (kinds ?? "").split("@");
  const narrowed = names
    ? ` (${names.replaceAll("+", ", ")}${targets ? `: ${targets.replaceAll(",", ", ")}` : ""})`
    : "";
  return `${[LABELS[kind] ?? kind, base].filter(Boolean).join(": ")}${narrowed}`;
};

export function createApprovalRules(
  db: Database,
  o: { settings?: SettingsReader | undefined } = {},
) {
  /** What the workspace says for the card's kinds of action, read on each use so a change of the setting counts at once. */
  const rememberOf = (kind: string, patch: unknown) =>
    askPolicy(o.settings, cardActionKinds(kind, patch));
  return {
    /** The kinds of a card and the answers it offers, for the card the person sees. */
    async answers(kind: string, patch: unknown): Promise<CardAnswers> {
      const actionKinds = cardActionKinds(kind, patch);
      const askEveryTime: ActionKind[] = [];
      for (const k of actionKinds)
        if ((await askPolicy(o.settings, [k])) === "ask_every_time") askEveryTime.push(k);
      const policy: AskPolicy = askEveryTime.length ? "ask_every_time" : "members_choose";
      return {
        actionKinds,
        answers: canRemember(kind, patch, policy) ? "remember" : "once",
        askEveryTime,
      };
    },
    /** The active rule that covers this card, if any. */
    async match(
      ownerUserId: string,
      botId: string | null,
      kind: string,
      patch: unknown,
      /** The chat the card comes from: a rule for that chat, or for every chat of the bot, covers it. */
      conversationId?: string,
    ) {
      if (!botId || !canRemember(kind, patch, await rememberOf(kind, patch))) return undefined;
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
      if (!p.botId || !canRemember(p.kind, p.patch, await rememberOf(p.kind, p.patch)))
        return undefined;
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
