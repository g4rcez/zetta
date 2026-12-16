/**
 * Workspace rules: stored per workspace (the wall keeps each workspace's rows to itself), read on every bot action from a short cache, and
 * decided by `decide` in `@zetta/core/workspace-rules`. See docs/decisions/workspace-rules.md.
 *
 * Freshness: each process keeps a workspace's rules for `ttlMs` (5 seconds, as the settings do). A change made through this process
 * drops its cache at once; another process (the server can run as several) sees it within `ttlMs`.
 */
import type { Database } from "@zetta/db";
import { tenant } from "@zetta/db";
import { and, eq } from "@zetta/db/query";
import { workspaceRule } from "@zetta/db/schema/workspace-rules";
import {
  decide,
  type ActionFacts,
  type LoadedRule,
  type RuleCondition,
  type RuleDecision,
  type RuleEffect,
  type RuleState,
} from "@zetta/core/workspace-rules";

import { audit } from "../features/audit";
import type { ActiveActor } from "../identity/access";
import { keyset, type PageInput } from "../pagination";
import { readCondition, ruleInput, type RuleInput } from "./condition";

export const RULES_CACHE_TTL_MS = 5000;

export class WorkspaceRuleError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "INVALID" | "FORBIDDEN",
    message: string,
    readonly problems: string[] = [],
  ) {
    super(message);
  }
}

export type RuleRow = {
  id: string;
  effect: RuleEffect;
  description: string;
  condition: RuleCondition | null;
  state: RuleState;
  createdByUserId: string | null;
  updatedByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/** The answer for one action, with what the caller does next. */
export type RuleGate = {
  /** The workspace's answer for this action (never throws: a failure to read the rules refuses). */
  check(facts: ActionFacts): Promise<RuleDecision>;
  /** The enabled rules, to tell whether any could concern a run before it starts (engine-hook.ts). Without it, every run counts. */
  active?(): Promise<readonly LoadedRule[]>;
};

const UNREADABLE_STORE = {
  id: "",
  description: "The workspace rules could not be read just now.",
} as const;

export function createWorkspaceRules(db: Database, o: { ttlMs?: number; now?: () => number } = {}) {
  const ttlMs = o.ttlMs ?? RULES_CACHE_TTL_MS;
  const now = o.now ?? Date.now;
  const cache = new Map<string, { at: number; rules: LoadedRule[] }>();
  /** Bumped by every local write: a read that started before it must not put its older rows in the cache. */
  let generation = 0;
  const keyOf = () => tenant.current() ?? "";

  const toLoaded = (r: typeof workspaceRule.$inferSelect): LoadedRule => ({
    id: r.id,
    effect: r.effect,
    description: r.description,
    state: r.state,
    condition: readCondition(r.condition),
  });

  async function loaded(): Promise<LoadedRule[]> {
    const key = keyOf();
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.rules;
    const started = generation;
    const rows = await db
      .select()
      .from(workspaceRule)
      .where(eq(workspaceRule.state, "enabled"))
      .orderBy(workspaceRule.createdAt, workspaceRule.id);
    const rules = rows.map(toLoaded);
    if (started === generation) cache.set(key, { at: now(), rules });
    return rules;
  }

  const invalidate = () => {
    generation++;
    cache.clear();
  };

  const requireAdmin = (actor: ActiveActor) => {
    if (!actor.isAdmin)
      throw new WorkspaceRuleError("FORBIDDEN", "Only an administrator manages rules.");
  };

  const parse = (input: unknown): RuleInput => {
    const r = ruleInput.safeParse(input);
    if (!r.success)
      throw new WorkspaceRuleError(
        "INVALID",
        "This rule cannot be saved.",
        r.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "rule"}: ${i.message}`),
      );
    return r.data;
  };

  const shape = (r: typeof workspaceRule.$inferSelect): RuleRow => ({
    id: r.id,
    effect: r.effect,
    description: r.description,
    condition: readCondition(r.condition) ?? null,
    state: r.state,
    createdByUserId: r.createdByUserId,
    updatedByUserId: r.updatedByUserId,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  });

  const changed = (actor: ActiveActor, op: string, row: { id: string; description: string }) =>
    audit(db, actor.userId, {
      kind: "workspace_rule",
      outcome: "ok",
      subjectId: row.id,
      detail: `rule:${op}`,
      rule: row,
    });

  return {
    /** Every rule of the workspace, a page at a time, oldest first (the order they were written in). Administrators only. */
    async list(actor: ActiveActor, input: PageInput = {}) {
      requireAdmin(actor);
      const k = keyset(
        [
          { expr: workspaceRule.createdAt, type: "timestamptz" },
          { expr: workspaceRule.id, type: "uuid" },
        ],
        "asc",
        input,
      );
      const rows = await db
        .select({ row: workspaceRule, cursorKey: k.key })
        .from(workspaceRule)
        .where(k.after)
        .orderBy(...k.orderBy)
        .limit(k.limit);
      const page = k.page(rows);
      return { items: page.items.map((r) => shape(r.row)), nextCursor: page.nextCursor };
    },

    async create(actor: ActiveActor, input: unknown) {
      requireAdmin(actor);
      const v = parse(input);
      const [row] = await db
        .insert(workspaceRule)
        .values({
          effect: v.effect,
          description: v.description,
          condition: v.condition,
          state: v.state,
          createdByUserId: actor.userId,
          updatedByUserId: actor.userId,
        })
        .returning();
      invalidate();
      await changed(actor, "create", row!);
      return shape(row!);
    },

    /** Replaces a rule's effect, description, condition and state. */
    async update(actor: ActiveActor, id: string, input: unknown) {
      requireAdmin(actor);
      const v = parse(input);
      const [row] = await db
        .update(workspaceRule)
        .set({
          effect: v.effect,
          description: v.description,
          condition: v.condition,
          state: v.state,
          updatedByUserId: actor.userId,
          updatedAt: new Date(),
        })
        .where(eq(workspaceRule.id, id))
        .returning();
      if (!row) throw new WorkspaceRuleError("NOT_FOUND", "No such rule.");
      invalidate();
      await changed(actor, v.state === "enabled" ? "update" : "disable", row);
      return shape(row);
    },

    async setState(actor: ActiveActor, id: string, state: RuleState) {
      requireAdmin(actor);
      const [row] = await db
        .update(workspaceRule)
        .set({ state, updatedByUserId: actor.userId, updatedAt: new Date() })
        .where(eq(workspaceRule.id, id))
        .returning();
      if (!row) throw new WorkspaceRuleError("NOT_FOUND", "No such rule.");
      invalidate();
      await changed(actor, state === "enabled" ? "enable" : "disable", row);
      return shape(row);
    },

    async remove(actor: ActiveActor, id: string) {
      requireAdmin(actor);
      const [row] = await db
        .delete(workspaceRule)
        .where(and(eq(workspaceRule.id, id)))
        .returning();
      if (!row) throw new WorkspaceRuleError("NOT_FOUND", "No such rule.");
      invalidate();
      await changed(actor, "delete", row);
      return { id: row.id };
    },

    /**
     * What the workspace's rules say about an action the administrator describes, without running anything. `draft` is a rule being
     * edited: it is checked as it would be saved, and in place of the stored rule with the same id (or added, for a new one).
     */
    async whatIf(actor: ActiveActor, facts: ActionFacts, draft?: unknown, draftId?: string) {
      requireAdmin(actor);
      let rules = await loaded();
      if (draft !== undefined) {
        const v = parse(draft);
        const mine: LoadedRule = {
          id: draftId ?? "draft",
          effect: v.effect,
          description: v.description,
          condition: v.condition,
          state: v.state,
        };
        rules = draftId ? [...rules.filter((r) => r.id !== draftId), mine] : [...rules, mine];
      } else if (draftId) rules = rules.filter((r) => r.id !== draftId);
      return decide(rules, facts);
    },

    /** The gate every hook point calls. */
    gate: {
      async check(facts: ActionFacts): Promise<RuleDecision> {
        try {
          return decide(await loaded(), facts);
        } catch {
          return {
            outcome: "forbid",
            rule: UNREADABLE_STORE,
            reason: "unreadable_rule",
            trace: [],
          };
        }
      },
      active: loaded,
    } satisfies RuleGate,

    /** Drops this process's cache (tests, and a change made elsewhere in this process). */
    invalidate,
  };
}
export type WorkspaceRules = ReturnType<typeof createWorkspaceRules>;

/** What the bot is told when a rule refuses: the rule's own words, and that asking does not change it. */
export function refusalForBot(d: Extract<RuleDecision, { outcome: "forbid" }>, what: string) {
  const why =
    d.reason === "rule"
      ? `the workspace rule “${d.rule.description}” forbids it`
      : d.reason === "unknown_fact"
        ? `the workspace rule “${d.rule.description}” needs a fact the server cannot see for this action, so it is refused`
        : d.rule.id
          ? `the workspace rule “${d.rule.description}” can no longer be read, so actions are refused until an administrator fixes it`
          : "the workspace rules could not be read just now, so the action is refused";
  return `${what}: not allowed, ${why}. This is an administrator's rule: asking the user to approve it does not change it. Do not try it again another way; tell the user in one line what you could not do.`;
}
