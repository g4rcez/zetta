/**
 * Workspace rules: what an administrator decides that bots may do, checked by the server before each bot action, after the code's own
 * fixed rules (docs/decisions/workspace-rules.md). Shared by the server (which saves and evaluates) and the web (which builds a rule in a
 * form and shows the facts).
 *
 * A rule is an effect, a sentence that says why, and a condition over the facts of an action. The condition is data, never code: a tree of
 * `all` / `any` / `not` over leaves `{ fact, op, value }`, with the operators below. Text is compared without case. A pattern is a glob
 * (`*` any run of characters, `?` one character), matched without regular expressions, so a saved pattern cannot make a check slow.
 *
 * Precedence: a matching `forbid` refuses, whatever else matches. Otherwise a matching `ask` puts the action on an approval card, unless a
 * matching `permit` is more specific than that ask (it has more comparisons). Ties go to the ask. A `permit` never opens what the fixed
 * code refuses and never beats a `forbid`.
 *
 * Fail closed: a fact the action has but the server cannot see (the page a click lands on) is `unknown`. A `forbid` or `ask` whose answer
 * depends on an unknown fact refuses the action, as does a stored rule that no longer reads as a rule.
 */

export const RULE_EFFECTS = ["forbid", "ask", "permit"] as const;
export type RuleEffect = (typeof RULE_EFFECTS)[number];

export const RULE_STATES = ["enabled", "disabled"] as const;
export type RuleState = (typeof RULE_STATES)[number];

/** What started the run an action belongs to. `system`: Zetta itself (a notice, a resumed run, a memory job). */
export const RUN_STARTERS = [
  "person",
  "routine",
  "trigger",
  "workflow",
  "loop",
  "bot",
  "inbound",
  "system",
] as const;
export type RunStarter = (typeof RUN_STARTERS)[number];

/**
 * The tools a rule can name: the kinds of block a bot writes (the server's `toolSchemas`), plus `computer` for the computer tools inside a
 * Claude Code run, `shell`, `file_read` and `file_write` for Claude Code's own tools, and `web` for its web tools and for a connection a
 * bot's program or a plugin opens through a person's computer or the administrator's proxy.
 * A server test keeps this list equal to the kinds the server knows.
 */
export const RULE_TOOLS = [
  "web",
  "plugin",
  "mcp",
  "browser",
  "desktop",
  "computer",
  "shell",
  "file_read",
  "file_write",
  "machine",
  "credential",
  "memory",
  "playground",
  "app",
  "discussion",
  "handoff",
  "agenda",
  "task",
  "canvas",
  "artifact",
  "review",
  "drive",
  "poll",
  "phone",
  "mailbox",
  "inbound",
  "setup",
  "config",
  "create_bot",
  "create_team",
  "add_to_team",
  "create_routine",
  "my_routine",
  "create_workflow",
  "create_vm",
  "computer_copies",
  "chats",
  "skills",
  "bot_claude",
  "permission",
  "escalate",
  "goal",
  "team_goals",
  "assign",
  "goal_progress",
  "goal_done",
  "goal_stop",
  "next_wave",
  "bot",
  "folder",
  "routine",
  "team",
  "org",
  "lessons",
  "limits",
  "project",
  "output_style",
  "artifacts",
  "plugins",
  "mcp_server",
  "skill_library",
  "hook",
  "claude",
  "room",
  "preferences",
  "conversation",
  "attention",
  "workflow",
  "snapshot",
  "source",
  "company_docs",
  "connection",
  "agenda_sync",
  "memory_admin",
  "browser_profile",
  "decision",
  "inbound_route",
  "admin",
  "import_bot",
  "setting",
  "engine",
  "account_use",
  "workspace_rule",
] as const;

/** `none`: the action has no kind of the six (action-kinds.ts). */
export const RULE_ACTION_KINDS = [
  "delete",
  "send",
  "share",
  "post",
  "pay",
  "credentials",
  "none",
] as const;

/**
 * The facts of an action. `choice`: one of a fixed list. `id`: a bot or a person, picked from a list. `text`: free text (a host, a path, a
 * program), compared without case.
 */
export const RULE_FACTS = {
  tool: { type: "choice", values: RULE_TOOLS },
  action_kind: { type: "choice", values: RULE_ACTION_KINDS },
  started_by: { type: "choice", values: RUN_STARTERS },
  bot: { type: "id" },
  person: { type: "id" },
  web_host: { type: "text" },
  web_url: { type: "text" },
  command: { type: "text" },
  file_path: { type: "text" },
  plugin: { type: "text" },
  plugin_tool: { type: "text" },
  recipient_domain: { type: "text" },
} as const;
export type RuleFact = keyof typeof RULE_FACTS;
export const RULE_FACT_NAMES = Object.keys(RULE_FACTS) as RuleFact[];
export const isRuleFact = (v: unknown): v is RuleFact =>
  typeof v === "string" && Object.hasOwn(RULE_FACTS, v);

export const RULE_OPERATORS = ["equals", "in", "starts_with", "ends_with", "matches_glob"] as const;
export type RuleOperator = (typeof RULE_OPERATORS)[number];

/** The operators that make sense for each type of fact: a choice or an id is equal to one value or one of several. */
export const OPERATORS_FOR = {
  choice: ["equals", "in"],
  id: ["equals", "in"],
  text: ["equals", "in", "starts_with", "ends_with", "matches_glob"],
} as const satisfies Record<string, readonly RuleOperator[]>;
export const operatorsFor = (fact: RuleFact): readonly RuleOperator[] =>
  OPERATORS_FOR[RULE_FACTS[fact].type];

/** Bounds of a condition, checked when a rule is saved. */
export const RULE_LIMITS = {
  description: 300,
  value: 300,
  inValues: 50,
  leaves: 20,
  depth: 4,
} as const;

export type RuleLeaf = { fact: RuleFact; op: RuleOperator; value: string | string[] };
export type RuleCondition =
  | RuleLeaf
  | { all: RuleCondition[] }
  | { any: RuleCondition[] }
  | { not: RuleCondition };

export type WorkspaceRule = {
  id: string;
  effect: RuleEffect;
  description: string;
  condition: RuleCondition;
  state: RuleState;
};

/** A fact the action has but the server cannot read (the address of the page a click is on). */
export const UNKNOWN = "\u0000unknown" as const;
export type FactValue = string | readonly string[] | typeof UNKNOWN;
/** The facts of one action. A fact that is absent does not apply to it: a plugin call has no shell command. */
export type ActionFacts = Partial<Record<RuleFact, FactValue>>;

type Tri = "yes" | "no" | "unknown";

/** `*` and `?` over the whole text, without backtracking past the last star: time grows with the product of the lengths at worst. */
export function globMatch(pattern: string, text: string): boolean {
  let p = 0,
    t = 0,
    star = -1,
    mark = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === "?" || pattern[p] === text[t])) {
      p++;
      t++;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p++;
      mark = t;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else return false;
  }
  while (p < pattern.length && pattern[p] === "*") p++;
  return p === pattern.length;
}

const low = (s: string) => s.toLowerCase();

function compare(op: RuleOperator, value: string | readonly string[], actual: string): boolean {
  const a = low(actual);
  const v = typeof value === "string" ? low(value) : "";
  switch (op) {
    case "equals":
      return a === v;
    case "in":
      return Array.isArray(value) && value.some((x) => low(x) === a);
    case "starts_with":
      return a.startsWith(v);
    case "ends_with":
      return a.endsWith(v);
    case "matches_glob":
      return globMatch(v, a);
  }
}

/** One leaf against facts that each hold one value (see `expand`). */
function leaf(l: RuleLeaf, facts: Record<string, string | typeof UNKNOWN | undefined>): Tri {
  const actual = facts[l.fact];
  if (actual === undefined) return "no";
  if (actual === UNKNOWN) return "unknown";
  return compare(l.op, l.value, actual) ? "yes" : "no";
}

function evaluate(
  c: RuleCondition,
  facts: Record<string, string | typeof UNKNOWN | undefined>,
): Tri {
  if ("all" in c) {
    let out: Tri = "yes";
    for (const x of c.all) {
      const r = evaluate(x, facts);
      if (r === "no") return "no";
      if (r === "unknown") out = "unknown";
    }
    return out;
  }
  if ("any" in c) {
    let out: Tri = "no";
    for (const x of c.any) {
      const r = evaluate(x, facts);
      if (r === "yes") return "yes";
      if (r === "unknown") out = "unknown";
    }
    return out;
  }
  if ("not" in c) {
    const r = evaluate(c.not, facts);
    return r === "unknown" ? "unknown" : r === "yes" ? "no" : "yes";
  }
  return leaf(c, facts);
}

/** The most combinations of several-valued facts one action is checked as. Past it the answer is unknown. */
const MAX_COMBINATIONS = 64;

/**
 * An action with several recipients (or paths, or programs) is checked once per value: "not ends with example.com" then means "a
 * recipient outside example.com", and the strictest answer counts.
 */
function expand(
  facts: ActionFacts,
): Record<string, string | typeof UNKNOWN | undefined>[] | undefined {
  let out: Record<string, string | typeof UNKNOWN | undefined>[] = [{}];
  for (const [k, v] of Object.entries(facts)) {
    if (v === undefined) continue;
    if (typeof v === "string") {
      for (const o of out) o[k] = v;
      continue;
    }
    // An empty list is a fact the action has with no value the server could read.
    const values: (string | typeof UNKNOWN)[] = v.length ? [...v] : [UNKNOWN];
    const next: typeof out = [];
    for (const o of out) for (const x of values) next.push({ ...o, [k]: x });
    if (next.length > MAX_COMBINATIONS) return undefined;
    out = next;
  }
  return out;
}

/** How a rule answers for an action: it matches, it does not, or its answer depends on what the server cannot see. */
export function ruleMatches(condition: RuleCondition, facts: ActionFacts): Tri {
  const all = expand(facts);
  if (!all) return "unknown";
  let out: Tri = "no";
  for (const f of all) {
    const r = evaluate(condition, f);
    if (r === "yes") return "yes";
    if (r === "unknown") out = "unknown";
  }
  return out;
}

/** How many comparisons a condition makes: what "more specific" means between a permit and an ask. */
export function specificity(c: RuleCondition): number {
  if ("all" in c) return c.all.reduce((n, x) => n + specificity(x), 0);
  if ("any" in c) return c.any.reduce((n, x) => n + specificity(x), 0);
  if ("not" in c) return specificity(c.not);
  return 1;
}

/** The facts a condition reads, each once. */
export function factsOf(c: RuleCondition, into = new Set<RuleFact>()): Set<RuleFact> {
  if ("all" in c) for (const x of c.all) factsOf(x, into);
  else if ("any" in c) for (const x of c.any) factsOf(x, into);
  else if ("not" in c) factsOf(c.not, into);
  else into.add(c.fact);
  return into;
}

export type RuleRef = { id: string; description: string };
/** What one rule did in a decision: the What if panel lists every rule with its answer. */
export type RuleTrace = RuleRef & {
  effect: RuleEffect;
  answer: "matches" | "no_match" | "unknown" | "unreadable";
};
export type RuleDecision =
  | {
      outcome: "forbid";
      rule: RuleRef;
      reason: "rule" | "unknown_fact" | "unreadable_rule";
      trace: RuleTrace[];
    }
  | { outcome: "ask"; rule: RuleRef; trace: RuleTrace[] }
  | { outcome: "continue"; permittedBy?: RuleRef; trace: RuleTrace[] };

/** A stored rule, or one whose stored form no longer reads as a rule (`condition` undefined): it fails closed unless it is a permit. */
export type LoadedRule = Omit<WorkspaceRule, "condition"> & {
  condition: RuleCondition | undefined;
};

/**
 * The workspace's answer for one action. Disabled rules are skipped. See the file comment for the order: forbid, then ask unless a more
 * specific permit matches, then continue.
 */
export function decide(rules: readonly LoadedRule[], facts: ActionFacts): RuleDecision {
  const trace: RuleTrace[] = [];
  const ref = (r: LoadedRule): RuleRef => ({ id: r.id, description: r.description });
  let forbid: { rule: RuleRef; reason: "rule" | "unknown_fact" | "unreadable_rule" } | undefined;
  const asks: { rule: LoadedRule; specific: number }[] = [];
  const permits: { rule: LoadedRule; specific: number }[] = [];
  for (const r of rules) {
    if (r.state !== "enabled") continue;
    if (!r.condition) {
      trace.push({ ...ref(r), effect: r.effect, answer: "unreadable" });
      // A permit that cannot be read only loosens nothing; a forbid or an ask that cannot be read refuses.
      if (r.effect !== "permit") forbid ??= { rule: ref(r), reason: "unreadable_rule" };
      continue;
    }
    const answer = ruleMatches(r.condition, facts);
    trace.push({
      ...ref(r),
      effect: r.effect,
      answer: answer === "yes" ? "matches" : answer === "no" ? "no_match" : "unknown",
    });
    if (answer === "unknown") {
      if (r.effect !== "permit") forbid ??= { rule: ref(r), reason: "unknown_fact" };
      continue;
    }
    if (answer !== "yes") continue;
    if (r.effect === "forbid") {
      // A rule that matches is a clearer reason than one that could not be checked.
      if (!forbid || forbid.reason !== "rule") forbid = { rule: ref(r), reason: "rule" };
    } else if (r.effect === "ask") asks.push({ rule: r, specific: specificity(r.condition) });
    else permits.push({ rule: r, specific: specificity(r.condition) });
  }
  if (forbid) return { outcome: "forbid", ...forbid, trace };
  const topPermit = permits.reduce<(typeof permits)[number] | undefined>(
    (best, p) => (!best || p.specific > best.specific ? p : best),
    undefined,
  );
  const ask = asks.find((a) => !topPermit || topPermit.specific <= a.specific);
  if (ask) return { outcome: "ask", rule: ref(ask.rule), trace };
  return topPermit
    ? { outcome: "continue", permittedBy: ref(topPermit.rule), trace }
    : { outcome: "continue", trace };
}
