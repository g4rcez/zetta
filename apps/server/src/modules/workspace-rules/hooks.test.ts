// The hook points outside the chat's tool loop, with an in-memory set of rules: the computer tools inside a Claude Code run, a workflow's
// tool step and a connection through the egress gateway. Each refuses on a matching forbid and on a matching ask (none of them can show
// a card), and writes the rule in the audit row.
import { describe, expect, test } from "bun:test";
import { decide, type LoadedRule, type RuleCondition } from "@zetta/core/workspace-rules";

import { createRunToolRoutes, mintRunToken } from "../computer/run-tools";
import { computerCheck, egressHostAllowed, workflowStepAllowed } from "./chat-gate";
import type { RuleGate } from "./store";

const RULE_ID = "0192f3a0-0000-7000-8000-0000000000aa";
const gateOf = (effect: LoadedRule["effect"], condition: RuleCondition): RuleGate => ({
  check: async (facts) =>
    decide(
      [{ id: RULE_ID, effect, description: "Stay off the bank", condition, state: "enabled" }],
      facts,
    ),
});
const fakeDb = () => {
  const rows: Record<string, unknown>[] = [];
  return {
    rows,
    db: {
      insert: () => ({ values: async (v: Record<string, unknown>) => void rows.push(v) }),
    } as never,
  };
};
const bank: RuleCondition = { fact: "web_host", op: "ends_with", value: "bank.example" };

describe("computer tools inside a run", () => {
  const acted: string[] = [];
  const vms = {
    start: async () => ({ id: "vm-1", name: "Default" }),
    epochOf: () => 0,
    act: async (_u: string, _id: string, _by: "agent", a: { type: string }) => {
      acted.push(a.type);
      return {};
    },
    read: async () => "screen",
    screenshot: async () => "",
  };
  const app = createRunToolRoutes(vms);
  let n = 0;
  const rpc = async (token: string, method: string, params: unknown) => {
    const r = await app.handle(
      new Request("http://localhost/api/run-tools/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }),
      }),
    );
    const t = await r.text();
    const line = t.split("\n").find((l) => l.startsWith("data: "));
    return JSON.parse(line ? line.slice(6) : t);
  };
  const navigate = async (effect: LoadedRule["effect"], url: string) => {
    const { db, rows } = fakeDb();
    const { token, revoke } = mintRunToken({
      userId: "u1",
      botId: "b1",
      check: computerCheck(db, gateOf(effect, bank), {
        botId: "b1",
        personId: "u1",
        scope: undefined,
      }),
    });
    await rpc(token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    acted.length = 0;
    const out = await rpc(token, "tools/call", {
      name: "computer_act",
      arguments: { action: { type: "navigate", url } },
    });
    revoke();
    return { out: out.result, rows };
  };

  test("a forbid refuses before the computer acts, and the audit row names the rule", async () => {
    const { out, rows } = await navigate("forbid", "https://www.bank.example/login");
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toContain("Stay off the bank");
    expect(acted).toEqual([]);
    expect(rows).toEqual([
      expect.objectContaining({
        kind: "workspace_rule",
        outcome: "denied",
        ruleId: RULE_ID,
        ruleDescription: "Stay off the bank",
      }),
    ]);
  });

  test("an ask refuses too (a run cannot show the card) and says so", async () => {
    const { out } = await navigate("ask", "https://bank.example/");
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toContain("asks a person to approve");
    expect(acted).toEqual([]);
  });

  test("another host runs", async () => {
    const { out, rows } = await navigate("forbid", "https://news.example/");
    expect(out.isError).toBeUndefined();
    expect(acted).toEqual(["navigate"]);
    expect(rows).toEqual([]);
  });
});

describe("a workflow's tool step", () => {
  const step = {
    kind: "plugin",
    target: "mail",
    tool: "send_email",
    args: { to: "a@example.invalid", subject: "s", body: "b" },
    botId: "b1",
  };
  const routinesNoSend: RuleCondition = {
    all: [
      { fact: "started_by", op: "equals", value: "workflow" },
      { fact: "action_kind", op: "equals", value: "send" },
    ],
  };

  test("forbid and ask refuse; the audit row names the rule", async () => {
    for (const effect of ["forbid", "ask"] as const) {
      const { db, rows } = fakeDb();
      expect(await workflowStepAllowed(db, gateOf(effect, routinesNoSend), step, "u1")).toBe(false);
      expect(rows[0]).toMatchObject({ kind: "workspace_rule", outcome: "denied", ruleId: RULE_ID });
    }
  });

  test("a read step runs", async () => {
    const { db } = fakeDb();
    expect(
      await workflowStepAllowed(
        db,
        gateOf("forbid", routinesNoSend),
        { ...step, tool: "search_email", args: {} },
        "u1",
      ),
    ).toBe(true);
  });
});

describe("a connection through the egress gateway", () => {
  test("a forbidden host is refused and audited; others pass", async () => {
    const { db, rows } = fakeDb();
    const gate = gateOf("forbid", bank);
    expect(
      await egressHostAllowed(db, gate, { userId: "u1", botId: "b1" }, "api.bank.example"),
    ).toBe(false);
    expect(await egressHostAllowed(db, gate, { userId: "u1", botId: "b1" }, "news.example")).toBe(
      true,
    );
    expect(rows).toEqual([
      expect.objectContaining({ outcome: "denied", detail: "web:connect", ruleId: RULE_ID }),
    ]);
  });

  test("what started the run is unknown there: a rule that needs it refuses", async () => {
    const { db } = fakeDb();
    const gate = gateOf("ask", { fact: "started_by", op: "equals", value: "routine" });
    expect(await egressHostAllowed(db, gate, { userId: "u1", botId: "b1" }, "news.example")).toBe(
      false,
    );
  });
});
