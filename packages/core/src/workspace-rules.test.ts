import { describe, expect, test } from "bun:test";
import {
  UNKNOWN,
  decide,
  globMatch,
  ruleMatches,
  specificity,
  type ActionFacts,
  type LoadedRule,
  type RuleCondition,
} from "./workspace-rules";

const rule = (
  id: string,
  effect: LoadedRule["effect"],
  condition: RuleCondition | undefined,
  state: LoadedRule["state"] = "enabled",
): LoadedRule => ({ id, effect, description: `rule ${id}`, condition, state });

const send: ActionFacts = {
  tool: "plugin",
  action_kind: "send",
  plugin: "mail",
  plugin_tool: "send_email",
  started_by: "person",
  recipient_domain: ["example.invalid"],
};

describe("glob", () => {
  test.each([
    ["*.example.com", "api.example.com", true],
    ["*.example.com", "example.com", false],
    ["/etc/*", "/etc/passwd", true],
    ["a?c", "abc", true],
    ["a?c", "ac", false],
    ["*", "", true],
    ["**a", "bbba", true],
    ["a*b*c", "axxbyyc", true],
    ["a*b*c", "axxbyy", false],
  ])("%s on %s is %s", (p, t, want) => expect(globMatch(p, t)).toBe(want));

  test("a pathological pattern finishes quickly", () => {
    const started = performance.now();
    expect(globMatch(`${"*a".repeat(150)}b`, "a".repeat(2000))).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("conditions", () => {
  test("operators compare without case", () => {
    expect(ruleMatches({ fact: "plugin", op: "equals", value: "MAIL" }, send)).toBe("yes");
    expect(ruleMatches({ fact: "plugin_tool", op: "starts_with", value: "send" }, send)).toBe(
      "yes",
    );
    expect(ruleMatches({ fact: "plugin_tool", op: "ends_with", value: "_email" }, send)).toBe(
      "yes",
    );
    expect(ruleMatches({ fact: "plugin", op: "in", value: ["slack", "mail"] }, send)).toBe("yes");
    expect(ruleMatches({ fact: "plugin_tool", op: "matches_glob", value: "send_*" }, send)).toBe(
      "yes",
    );
  });

  test("a fact the action does not have makes a comparison false, not unknown", () => {
    expect(ruleMatches({ fact: "web_host", op: "equals", value: "x.example" }, send)).toBe("no");
    expect(ruleMatches({ not: { fact: "web_host", op: "equals", value: "x.example" } }, send)).toBe(
      "yes",
    );
  });

  test("an unknown fact is unknown, and all/any short-circuit around it", () => {
    const click: ActionFacts = { tool: "browser", web_host: UNKNOWN };
    const host: RuleCondition = { fact: "web_host", op: "ends_with", value: "bank.example" };
    expect(ruleMatches(host, click)).toBe("unknown");
    expect(ruleMatches({ not: host }, click)).toBe("unknown");
    expect(
      ruleMatches({ all: [{ fact: "tool", op: "equals", value: "plugin" }, host] }, click),
    ).toBe("no");
    expect(
      ruleMatches({ any: [{ fact: "tool", op: "equals", value: "browser" }, host] }, click),
    ).toBe("yes");
  });

  test("several recipients are checked one by one: not-ends-with means any recipient outside", () => {
    const outside: RuleCondition = {
      not: { fact: "recipient_domain", op: "ends_with", value: "example.invalid" },
    };
    expect(ruleMatches(outside, send)).toBe("no");
    expect(
      ruleMatches(outside, { ...send, recipient_domain: ["example.invalid", "other.test"] }),
    ).toBe("yes");
    // A recipient the server could not read a domain from is unknown.
    expect(ruleMatches(outside, { ...send, recipient_domain: [] })).toBe("unknown");
  });

  test("specificity counts comparisons", () => {
    expect(
      specificity({
        all: [
          { fact: "tool", op: "equals", value: "plugin" },
          { not: { fact: "plugin", op: "equals", value: "mail" } },
        ],
      }),
    ).toBe(2);
  });
});

describe("decide", () => {
  const sendRule = { fact: "action_kind", op: "equals", value: "send" } as const;
  const mailRule = {
    all: [sendRule, { fact: "plugin", op: "equals", value: "mail" }],
  } as RuleCondition;

  test("nothing matches: continue", () => {
    expect(decide([], send).outcome).toBe("continue");
    expect(
      decide([rule("a", "forbid", { fact: "tool", op: "equals", value: "browser" })], send).outcome,
    ).toBe("continue");
  });

  test("forbid beats ask beats nothing", () => {
    const d = decide([rule("ask", "ask", sendRule), rule("no", "forbid", sendRule)], send);
    expect(d).toMatchObject({ outcome: "forbid", rule: { id: "no" }, reason: "rule" });
    expect(decide([rule("ask", "ask", sendRule)], send)).toMatchObject({
      outcome: "ask",
      rule: { id: "ask", description: "rule ask" },
    });
  });

  test("a more specific permit stops a broader ask; a tie or a broader permit does not", () => {
    expect(
      decide([rule("ask", "ask", sendRule), rule("ok", "permit", mailRule)], send),
    ).toMatchObject({
      outcome: "continue",
      permittedBy: { id: "ok" },
    });
    expect(
      decide([rule("ask", "ask", mailRule), rule("ok", "permit", mailRule)], send).outcome,
    ).toBe("ask");
    expect(
      decide([rule("ask", "ask", mailRule), rule("ok", "permit", sendRule)], send).outcome,
    ).toBe("ask");
  });

  test("a permit never beats a forbid", () => {
    expect(
      decide([rule("no", "forbid", sendRule), rule("ok", "permit", mailRule)], send).outcome,
    ).toBe("forbid");
  });

  test("disabled rules do nothing", () => {
    expect(decide([rule("no", "forbid", sendRule, "disabled")], send).outcome).toBe("continue");
  });

  test("fail closed: a forbid or ask that needs an unknown fact refuses, a permit is just not applied", () => {
    const host: RuleCondition = { fact: "web_host", op: "ends_with", value: "bank.example" };
    const click: ActionFacts = { tool: "browser", web_host: UNKNOWN };
    expect(decide([rule("h", "ask", host)], click)).toMatchObject({
      outcome: "forbid",
      reason: "unknown_fact",
      rule: { id: "h" },
    });
    expect(decide([rule("h", "permit", host)], click).outcome).toBe("continue");
  });

  test("fail closed: an unreadable forbid or ask refuses everything; an unreadable permit is skipped", () => {
    expect(decide([rule("bad", "ask", undefined)], send)).toMatchObject({
      outcome: "forbid",
      reason: "unreadable_rule",
    });
    expect(decide([rule("bad", "permit", undefined)], send).outcome).toBe("continue");
  });

  test("a matching forbid is the reason over one that could not be checked", () => {
    const d = decide(
      [
        rule("unknown", "forbid", { fact: "web_host", op: "equals", value: "x" }),
        rule("match", "forbid", sendRule),
      ],
      { ...send, web_host: UNKNOWN },
    );
    expect(d).toMatchObject({ outcome: "forbid", reason: "rule", rule: { id: "match" } });
  });

  test("the trace lists every enabled rule with its answer", () => {
    const d = decide(
      [
        rule("a", "ask", sendRule),
        rule("b", "forbid", { fact: "tool", op: "equals", value: "browser" }),
      ],
      send,
    );
    expect(d.trace.map((t) => [t.id, t.answer])).toEqual([
      ["a", "matches"],
      ["b", "no_match"],
    ]);
  });
});
