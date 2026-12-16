import type { RuleCondition } from "@zetta/core/workspace-rules";
import { ruleInput, ruleProblems } from "../../workspace-rules/condition";
import type { RuleRow } from "../../workspace-rules/store";
import { pick } from "./resolve";
import type { ChiefArgs } from "./schemas";
import type { Applied, ApplyCtx, ChiefCtx, Outcome } from "./types";

/** The store's own words for a person who is not an administrator (workspace-rules/store.ts). */
const NOT_ADMIN = "only an administrator manages workspace rules.";
/** At most this many rules are read for a list (five pages of the route's largest page). */
const LIST_PAGES = 5;

const value = (v: string | string[]) =>
  Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : JSON.stringify(v);

/** A condition in one line: `command starts_with "rm" and not (bot equals "…")`. */
export function conditionLine(c: RuleCondition | null | undefined, top = true): string {
  if (!c) return "(unreadable: refuses until an administrator fixes it)";
  const wrap = (s: string) => (top ? s : `(${s})`);
  if ("all" in c) return wrap(c.all.map((k) => conditionLine(k, false)).join(" and "));
  if ("any" in c) return wrap(c.any.map((k) => conditionLine(k, false)).join(" or "));
  if ("not" in c) return `not ${conditionLine(c.not, false)}`;
  return `${c.fact} ${c.op} ${value(c.value)}`;
}

async function allRules(ctx: ChiefCtx): Promise<RuleRow[]> {
  const rules = ctx.deps.rules!;
  const rows: RuleRow[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < LIST_PAGES; i++) {
    const page = await rules.list(ctx.actor, { limit: 100, ...(cursor && { cursor }) });
    rows.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return rows;
}

/**
 * Workspace rules (modules/workspace-rules, docs/decisions/workspace-rules.md), administrators only, for the list as much as for a change.
 * `propose` checks the rule with the routes' own schema before any card; `propose`, `enable`, `disable` and `delete` are cards, never
 * remembered: each rule is its own decision for the whole workspace.
 */
export async function runWorkspaceRule(
  ctx: ChiefCtx,
  a: ChiefArgs<"workspace_rule">,
): Promise<Outcome> {
  if (!ctx.deps.rules) return { error: "workspace rules are not available on this server." };
  if (!ctx.actor.isAdmin) return { error: NOT_ADMIN };

  if (a.action === "propose") {
    const parsed = ruleInput.safeParse({
      effect: a.effect,
      description: a.description,
      condition: a.condition,
    });
    if (!parsed.success)
      return { error: `this rule cannot be saved: ${ruleProblems(parsed.error).join("; ")}` };
    const r = parsed.data;
    return {
      plan: {
        title: `Add the workspace rule "${r.description}"`,
        diff: [
          { field: "effect", from: null, to: r.effect },
          { field: "description", from: null, to: r.description },
          { field: "when", from: null, to: conditionLine(r.condition) },
          { field: "state", from: null, to: r.state },
        ],
        patch: { tool: "workspace_rule", op: "create", rule: r },
      },
    };
  }

  const rows = await allRules(ctx);
  if (a.action === "list")
    return {
      read: `workspace_rule.list:\n${JSON.stringify(
        rows.map((r) => ({
          id: r.id,
          effect: r.effect,
          description: r.description,
          state: r.state,
          when: conditionLine(r.condition),
        })),
      )}`,
    };

  const found = pick(rows, a.rule, (r) => r.description, "rule");
  if ("error" in found) return found;
  const r = found.hit;
  if (a.action === "delete")
    return {
      plan: {
        title: `Delete the workspace rule "${r.description}"`,
        diff: [
          { field: "delete", from: `${r.effect}: ${r.description}`, to: "deleted" },
          { field: "when", from: conditionLine(r.condition), to: null },
        ],
        patch: { tool: "workspace_rule", op: "delete", ruleId: r.id },
      },
    };
  const state = a.action === "enable" ? "enabled" : "disabled";
  if (r.state === state) return { error: `the rule "${r.description}" is already ${state}.` };
  return {
    plan: {
      title: `${a.action === "enable" ? "Switch on" : "Switch off"} the workspace rule "${r.description}"`,
      diff: [
        { field: "rule", from: null, to: `${r.effect}: ${r.description}` },
        { field: "state", from: r.state, to: state },
      ],
      patch: { tool: "workspace_rule", op: "state", ruleId: r.id, state },
    },
  };
}

export async function applyWorkspaceRule(
  ctx: ApplyCtx,
  p: Record<string, unknown>,
): Promise<Applied> {
  const rules = ctx.deps.rules;
  if (!rules) throw new Error("workspace rules are not available on this server.");
  const v = p as { op: string; rule?: unknown; ruleId?: string; state?: "enabled" | "disabled" };
  // The store checks again that the person is an administrator and that the rule is valid.
  if (v.op === "create") await rules.create(ctx.actor, v.rule);
  else if (v.op === "state") await rules.setState(ctx.actor, v.ruleId!, v.state!);
  else if (v.op === "delete") await rules.remove(ctx.actor, v.ruleId!);
  else throw new Error(`unknown workspace rule change ${v.op}`);
}
