import { describe, expect, test } from "bun:test";
import { addUsage, createClaudeStream, noUsage } from "../chat/claude-stream";
import { blocksHarness } from "../chat/fallback";
import { HarnessError, budgetCeilingCents, claudeArgs, harnessMessage } from "../chat/harness";
import { failureKind, retryDelayMs } from "../chat/retry";
import { outcomeOf } from "../features/audit";
import { retryable } from "../features/workflow";
import { periodOf, raisedLimit } from "./service";

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const result = (extra: object = {}) =>
  line({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "ok",
    usage: { input_tokens: 10, output_tokens: 5 },
    ...extra,
  });

describe("what a run cost", () => {
  test("Claude Code's total in dollars becomes millionths", () => {
    const s = createClaudeStream();
    s.push(result({ total_cost_usd: 0.0123 }));
    s.end();
    expect(s.state.usage?.costMicroUsd).toBe(12_300);
  });
  test("a run that reports no cost has none: it is never guessed", () => {
    const s = createClaudeStream();
    s.push(result());
    s.end();
    expect(s.state.usage?.costMicroUsd).toBeUndefined();
    for (const bad of [Number.NaN, -1, "3", null]) {
      const t = createClaudeStream();
      t.push(result({ total_cost_usd: bad }));
      t.end();
      expect(t.state.usage?.costMicroUsd).toBeUndefined();
    }
  });
  test("a process that answers twice reports a running total: the last one is the cost, not their sum", () => {
    const s = createClaudeStream();
    s.push(result({ total_cost_usd: 0.1 }));
    s.push(result({ total_cost_usd: 0.25 }));
    s.end();
    expect(s.state.usage?.costMicroUsd).toBe(250_000);
  });
  test("separate processes of one reply add up", () => {
    const total = noUsage();
    addUsage(total, { ...noUsage(), costMicroUsd: 100_000 });
    addUsage(total, { ...noUsage(), costMicroUsd: 50_000 });
    addUsage(total, noUsage());
    expect(total.costMicroUsd).toBe(150_000);
    const none = noUsage();
    addUsage(none, noUsage());
    expect(none.costMicroUsd).toBeUndefined();
  });
});

describe("the ceiling of a run", () => {
  test("what is left of the month, in cents, rounded up, and at least one", () => {
    expect(budgetCeilingCents(2_340_000, null)).toBe(234);
    expect(budgetCeilingCents(2_340_001, null)).toBe(235);
    expect(budgetCeilingCents(1, null)).toBe(1);
  });
  test("the bot's own per-run ceiling wins when it is lower", () => {
    expect(budgetCeilingCents(5_000_000, 100)).toBe(100);
    expect(budgetCeilingCents(50_000, 100)).toBe(5);
  });
  test("it reaches Claude Code as --max-budget-usd", () => {
    const profile = {
      preset: "auto" as const,
      allow: [],
      deny: [],
      appendPrompt: "",
      effort: null,
      maxBudgetCents: budgetCeilingCents(2_340_000, null),
      files: {},
      skills: [],
    };
    const argv = claudeArgs("hi", null, undefined, profile);
    expect(
      argv.slice(argv.indexOf("--max-budget-usd"), argv.indexOf("--max-budget-usd") + 2),
    ).toEqual(["--max-budget-usd", "2.34"]);
  });
});

describe("a bot that spent its month is not retried or moved to another engine", () => {
  const e = new HarnessError("budget_exceeded");
  test("it does not trigger the engine fallback, which would spend more", () => {
    expect(blocksHarness(e)).toBe(false);
    expect(blocksHarness(new HarnessError("quota"))).toBe(true);
  });
  test("it needs a person: no waiting, no retry", () => {
    expect(failureKind("budget_exceeded")).toBe("needs_person");
    expect(retryDelayMs(failureKind("budget_exceeded"), 1)).toBeNull();
    expect(retryable(e)).toBe(false);
  });
  test("the run log has a word of its own for it, apart from quota", () => {
    expect(outcomeOf("budget_exceeded")).toBe("budget");
    expect(outcomeOf("quota")).toBe("quota");
  });
  test("the message says what happened and what to do", () => {
    const text = harnessMessage("Claude Code", "budget_exceeded");
    expect(text).toContain("budget");
    expect(text).toContain("next month");
  });
});

describe("months", () => {
  test("a budget starts over at the first instant of the month, in UTC", () => {
    expect(periodOf(new Date("2026-12-31T23:59:59.999Z"))).toBe("2026-12");
    expect(periodOf(new Date("2027-01-01T00:00:00.000Z"))).toBe("2027-01");
  });
  test("raising by half goes to a whole dollar", () => {
    expect(raisedLimit(10_000_000)).toBe(15_000_000);
    expect(raisedLimit(3_000_000)).toBe(5_000_000);
    expect(raisedLimit(10_000)).toBe(1_000_000);
  });
});
