/**
 * The rule form: a flat list of comparisons joined by "all" or "any", each "is" or "is not". It writes the typed condition of
 * `@zetta/core/workspace-rules` and reads one back when it has that shape. Pure, so it is tested on its own.
 */
import {
  RULE_FACTS,
  operatorsFor,
  type RuleCondition,
  type RuleEffect,
  type RuleFact,
  type RuleLeaf,
  type RuleOperator,
  type RuleState,
} from "@zetta/core/workspace-rules";

export type Join = "all" | "any";
export type Polarity = "is" | "is_not";
export type FormRow = {
  key: string;
  fact: RuleFact;
  polarity: Polarity;
  op: RuleOperator;
  /** One value, or for `in` a comma-separated list (text and ids). */
  value: string;
  /** For `in` on a choice fact: the ticked values. */
  values: string[];
};
export type RuleDraft = {
  effect: RuleEffect;
  description: string;
  state: RuleState;
  join: Join;
  rows: FormRow[];
};

let next = 0;
const key = () => `row-${++next}`;

export const emptyRow = (fact: RuleFact = "action_kind"): FormRow => ({
  key: key(),
  fact,
  polarity: "is",
  op: operatorsFor(fact)[0]!,
  value:
    RULE_FACTS[fact].type === "choice"
      ? String((RULE_FACTS[fact] as { values: readonly string[] }).values[0])
      : "",
  values: [],
});

export const emptyDraft = (): RuleDraft => ({
  effect: "ask",
  description: "",
  state: "enabled",
  join: "all",
  rows: [emptyRow()],
});

/** A row after its fact changed: an operator and a value that fit the new fact. */
export function withFact(row: FormRow, fact: RuleFact): FormRow {
  const fresh = emptyRow(fact);
  return { ...fresh, key: row.key, polarity: row.polarity };
}

export function withOp(row: FormRow, op: RuleOperator): FormRow {
  return { ...row, op };
}

const listOf = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/** The leaf a row writes, or undefined while it has no value. */
function leafOf(row: FormRow): RuleCondition | undefined {
  let value: string | string[];
  if (row.op === "in")
    value = RULE_FACTS[row.fact].type === "choice" ? row.values : listOf(row.value);
  else value = row.value.trim();
  if (Array.isArray(value) ? value.length === 0 : !value) return undefined;
  const leaf: RuleLeaf = { fact: row.fact, op: row.op, value };
  return row.polarity === "is_not" ? { not: leaf } : leaf;
}

/** The condition of a draft, or undefined while a row is incomplete. One row is the leaf itself. */
export function toCondition(d: Pick<RuleDraft, "join" | "rows">): RuleCondition | undefined {
  const leaves = d.rows.map(leafOf);
  if (!leaves.length || leaves.some((l) => !l)) return undefined;
  const all = leaves as RuleCondition[];
  if (all.length === 1) return all[0];
  return d.join === "all" ? { all } : { any: all };
}

function rowOf(c: RuleCondition): FormRow | undefined {
  const polarity: Polarity = "not" in c ? "is_not" : "is";
  const leaf = "not" in c ? c.not : c;
  if ("all" in leaf || "any" in leaf || "not" in leaf) return undefined;
  const isList = Array.isArray(leaf.value);
  return {
    key: key(),
    fact: leaf.fact,
    polarity,
    op: leaf.op,
    value: isList ? (leaf.value as string[]).join(", ") : String(leaf.value),
    values: isList ? [...(leaf.value as string[])] : [],
  };
}

/** The form rows of a stored condition, or undefined when it does not fit the form (nested groups). */
export function fromCondition(c: RuleCondition): Pick<RuleDraft, "join" | "rows"> | undefined {
  const kids = "all" in c ? c.all : "any" in c ? c.any : [c];
  const rows = kids.map(rowOf);
  if (rows.some((r) => !r)) return undefined;
  return { join: "any" in c ? "any" : "all", rows: rows as FormRow[] };
}

/** The value a What if row sends: a list for several comma-separated values. */
export function whatIfValue(raw: string): string | string[] | undefined {
  const list = listOf(raw);
  if (!list.length) return undefined;
  return list.length === 1 ? list[0] : list;
}
