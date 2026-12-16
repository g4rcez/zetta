/**
 * The saved form of a workspace rule, checked with zod against the list of facts (`@zetta/core/workspace-rules`). An invalid rule is never
 * saved, and a stored rule that no longer reads (an older shape, a hand edit) is loaded as unreadable, which fails closed.
 */
import {
  RULE_EFFECTS,
  RULE_FACTS,
  RULE_LIMITS,
  RULE_OPERATORS,
  RULE_STATES,
  isRuleFact,
  operatorsFor,
  type RuleCondition,
} from "@zetta/core/workspace-rules";
import { z } from "zod";

const value = z.string().trim().min(1).max(RULE_LIMITS.value);

const leaf = z
  .strictObject({
    fact: z.string().refine(isRuleFact, "unknown fact"),
    op: z.enum(RULE_OPERATORS),
    value: z.union([value, z.array(value).min(1).max(RULE_LIMITS.inValues)]),
  })
  .superRefine((l, ctx) => {
    if (!isRuleFact(l.fact)) return;
    if (!operatorsFor(l.fact).includes(l.op))
      ctx.addIssue({ code: "custom", message: `${l.op} does not apply to ${l.fact}` });
    if ((l.op === "in") !== Array.isArray(l.value))
      ctx.addIssue({
        code: "custom",
        message: l.op === "in" ? "in takes a list" : `${l.op} takes one value`,
      });
    const spec = RULE_FACTS[l.fact];
    if (spec.type === "choice") {
      const allowed: readonly string[] = spec.values;
      const values = Array.isArray(l.value) ? l.value : [l.value];
      for (const v of values)
        if (!allowed.includes(v))
          ctx.addIssue({ code: "custom", message: `${v} is not a value of ${l.fact}` });
    }
  });

const condition: z.ZodType<RuleCondition> = z.lazy(() =>
  z.union([
    z.strictObject({ all: z.array(condition).min(1).max(RULE_LIMITS.leaves) }),
    z.strictObject({ any: z.array(condition).min(1).max(RULE_LIMITS.leaves) }),
    z.strictObject({ not: condition }),
    leaf,
  ]),
) as z.ZodType<RuleCondition>;

function measure(c: RuleCondition, depth = 1): { leaves: number; depth: number } {
  const kids = "all" in c ? c.all : "any" in c ? c.any : "not" in c ? [c.not] : undefined;
  if (!kids) return { leaves: 1, depth };
  return kids.reduce(
    (acc, k) => {
      const m = measure(k, depth + 1);
      return { leaves: acc.leaves + m.leaves, depth: Math.max(acc.depth, m.depth) };
    },
    { leaves: 0, depth },
  );
}

export const conditionSchema = condition.superRefine((c, ctx) => {
  const m = measure(c);
  if (m.leaves > RULE_LIMITS.leaves)
    ctx.addIssue({ code: "custom", message: `at most ${RULE_LIMITS.leaves} comparisons` });
  if (m.depth > RULE_LIMITS.depth)
    ctx.addIssue({ code: "custom", message: `at most ${RULE_LIMITS.depth} levels` });
});

export const ruleInput = z.strictObject({
  effect: z.enum(RULE_EFFECTS),
  description: z.string().trim().min(1).max(RULE_LIMITS.description),
  condition: conditionSchema,
  state: z.enum(RULE_STATES).default("enabled"),
});
export type RuleInput = z.infer<typeof ruleInput>;

/** The stored condition, or undefined when it no longer reads as one. */
export function readCondition(stored: unknown): RuleCondition | undefined {
  const r = conditionSchema.safeParse(stored);
  return r.success ? r.data : undefined;
}

/** Why a rule was refused, in one line a form can show next to the field. */
export function ruleProblems(e: z.ZodError): string[] {
  return e.issues
    .slice(0, 5)
    .map((i) => `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`);
}
