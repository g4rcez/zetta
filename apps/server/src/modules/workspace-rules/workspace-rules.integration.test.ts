// Workspace rules against a real database: who may manage them, what a saved rule must be, the cache, What if, and the chat's tool loop
// refusing on a forbid and holding on an ask (a plugin with the fake plugin world, an MCP server, the browser), with the rule named in
// the audit row and an "always allow" that cannot outlive the rule.
import { uuidv7 } from "@zetta/core/uuid";
import { waitFor } from "@zetta/core/wait-for";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";

import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess } from "../identity/access";
import { registerPlugin } from "../integrations/plugins/registry";
import { actor, world } from "../integrations/plugins/test-world";
import { createChatService } from "../chat/service";
import { createWorkspaceRules } from "./store";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite =
  url && (url.endsWith("/zetta_test") || process.env.ZETTA_TEST_DB === "embedded")
    ? describe
    : describe.skip;
const tag = uuidv7().slice(-8);
const ADMIN = `rules-admin-${tag}`;
const USER = `rules-member-${tag}`;

const sent: unknown[] = [];
registerPlugin({
  id: "rules-fake",
  name: "Rules fake",
  description: "Only for the workspace rules test.",
  icon: "plug",
  category: "other",
  kind: "native",
  auth: "api-key",
  fields: [],
  guide: () => ["Nothing to set up."],
  async status() {
    return { state: "connected" };
  },
  tools: [
    {
      name: "send_email",
      description: "Sends an e-mail",
      inputSchema: { type: "object", properties: {} },
      async handler(_ctx, args) {
        sent.push(args);
        return { ok: true };
      },
    },
  ],
});

const sendFence = (to = "someone@example.invalid") =>
  `\`\`\`zetta:plugin\n${JSON.stringify({ plugin: "rules-fake", tool: "send_email", args: { to, subject: "Hi", body: "Hello" } })}\n\`\`\``;

suite("workspace rules against a real database", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  let clock = 1_000_000;
  // A long cache, so a test sees the cache being dropped on a change, not simply expiring.
  const rules = createWorkspaceRules(db, { ttlMs: 60_000, now: () => clock });
  const access = createIdentityAccess(
    {
      api: {
        async getSession({ headers }) {
          const id = headers.get("x-test-user");
          return id ? { user: { id } } : null;
        },
      },
    },
    async (id) => ({ isAdmin: id === ADMIN }),
  );
  let script: string[] = [];
  const prompts: string[] = [];
  const fakeRun = Object.assign(
    async (t: { prompt: string }) => {
      prompts.push(t.prompt);
      return { text: script.shift() ?? "done", stopped: false };
    },
    {
      stream: async function* (t: { prompt: string }) {
        prompts.push(t.prompt);
        yield script.shift() ?? "done";
      },
    },
  );
  const mcpCalls: string[] = [];
  const { plugins } = world();
  const chat = createChatService(db, {
    run: fakeRun as never,
    workspaceRules: rules.gate,
    mcp: {
      plugins,
      openScope: () => undefined,
      runConfig: async () => undefined,
      tokenOf: async () => undefined,
      isBound: async () => false,
      callTool: async (_a: unknown, _b: string, server: string, tool: string) => {
        mcpCalls.push(`${server}.${tool}`);
        return "ok";
      },
    } as never,
  });
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    workspaceRules: { access, rules },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const call = async (who: string, method: string, path: string, body?: unknown) => {
    const r = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "x-test-user": who,
          origin: "http://web.test",
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  const admin = () => access.requireActive(new Headers({ "x-test-user": ADMIN }));
  const person = () => access.requireActive(new Headers({ "x-test-user": USER }));
  const clear = () => db.$client.query("delete from workspace_rule").then(() => rules.invalidate());
  const ruleAudit = () =>
    db.$client
      .query(
        "select outcome, rule_id, rule_description, detail from audit_event where kind = 'workspace_rule' and owner_user_id = $1 order by created_at",
        [USER],
      )
      .then(
        (r) =>
          r.rows as {
            outcome: string;
            rule_id: string;
            rule_description: string;
            detail: string;
          }[],
      );

  beforeAll(async () => {
    const now = new Date();
    for (const id of [ADMIN, USER]) {
      await db.insert(user).values({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      });
      await db
        .insert(membership)
        .values({ userId: id, status: "active" as const, joinedAt: now, updatedAt: now });
    }
    await clear();
  });
  afterAll(async () => {
    await clear();
    await db.$client.query("delete from audit_event where owner_user_id = any($1)", [
      [ADMIN, USER],
    ]);
    await cleanupTestUsers(db, [ADMIN, USER]);
  });

  let installed = false;
  const newBot = async (name: string) => {
    const bot = (await call(USER, "POST", "/api/bots", { name })).json.bot as { id: string };
    await db.$client.query("update bot set onboarded = true where id = $1", [bot.id]);
    const conv = (await call(USER, "POST", "/api/conversations", { botId: bot.id })).json
      .conversation.id as string;
    if (installed) await plugins.setBinding(actor(USER), bot.id, "rules-fake", true);
    else await plugins.install(actor(USER), "rules-fake", {}, [bot.id]);
    installed = true;
    return { bot, conv };
  };
  const turn = async (conv: string, content: string, extra: Record<string, unknown> = {}) => {
    // An approved card wakes the bot with the result: wait for that turn to end first.
    await waitFor(
      async () => {
        try {
          const { follow } = await chat.startTurn(await person(), conv, {
            content,
            ...extra,
          } as never);
          for await (const _ of follow()) {
            /* drain */
          }
          return true;
        } catch (e) {
          if ((e as Error).message !== "TURN_BUSY") throw e;
          return false;
        }
      },
      { timeoutMs: 5000, intervalMs: 25, message: "TURN_BUSY" },
    );
  };

  describe("managing rules", () => {
    test("only administrators list, add, change or delete rules", async () => {
      await clear();
      const rule = {
        effect: "forbid",
        description: "No sends",
        condition: { fact: "action_kind", op: "equals", value: "send" },
      };
      expect((await call(USER, "GET", "/api/workspace-rules")).status).toBe(403);
      expect((await call(USER, "GET", "/api/workspace-rules/reach")).status).toBe(403);
      expect((await call(USER, "POST", "/api/workspace-rules", rule)).status).toBe(403);
      expect(
        (await call(USER, "POST", "/api/workspace-rules/what-if", { facts: { tool: "plugin" } }))
          .status,
      ).toBe(403);
      const made = await call(ADMIN, "POST", "/api/workspace-rules", rule);
      expect(made.status).toBe(200);
      expect((await call(USER, "PUT", `/api/workspace-rules/${made.json.id}`, rule)).status).toBe(
        403,
      );
      expect((await call(USER, "DELETE", `/api/workspace-rules/${made.json.id}`)).status).toBe(403);
      const listed = await call(ADMIN, "GET", "/api/workspace-rules");
      expect(listed.json).toMatchObject({
        items: [{ id: made.json.id, effect: "forbid", state: "enabled" }],
        nextCursor: null,
      });
      // Switched off, then deleted.
      expect(
        (
          await call(ADMIN, "POST", `/api/workspace-rules/${made.json.id}/state`, {
            state: "disabled",
          })
        ).json.state,
      ).toBe("disabled");
      expect((await call(ADMIN, "DELETE", `/api/workspace-rules/${made.json.id}`)).status).toBe(
        200,
      );
      expect((await call(ADMIN, "GET", "/api/workspace-rules")).json.items).toEqual([]);
    });

    test("an invalid rule cannot be saved: an unknown fact, a wrong operator, no description", async () => {
      await clear();
      for (const bad of [
        {
          effect: "forbid",
          description: "x",
          condition: { fact: "secret", op: "equals", value: "x" },
        },
        {
          effect: "forbid",
          description: "x",
          condition: { fact: "tool", op: "matches_glob", value: "p*" },
        },
        {
          effect: "forbid",
          description: "",
          condition: { fact: "tool", op: "equals", value: "plugin" },
        },
        {
          effect: "maybe",
          description: "x",
          condition: { fact: "tool", op: "equals", value: "plugin" },
        },
      ]) {
        const r = await call(ADMIN, "POST", "/api/workspace-rules", bad);
        expect(r.status).toBe(400);
        expect(r.json.error.code).toBe("INVALID_RULE");
      }
      expect((await call(ADMIN, "GET", "/api/workspace-rules")).json.items).toEqual([]);
    });

    test("the cache is dropped on a change here, and another process sees it within its time to live", async () => {
      await clear();
      const facts = { tool: "plugin", action_kind: "send", started_by: "person" } as const;
      const other = createWorkspaceRules(db, { ttlMs: 60_000, now: () => clock });
      expect((await rules.gate.check(facts)).outcome).toBe("continue");
      expect((await other.gate.check(facts)).outcome).toBe("continue");
      await rules.create(await admin(), {
        effect: "forbid",
        description: "No sends",
        condition: { fact: "action_kind", op: "equals", value: "send" },
      });
      expect((await rules.gate.check(facts)).outcome).toBe("forbid");
      // The other process still answers from its cache, until its time to live passes.
      expect((await other.gate.check(facts)).outcome).toBe("continue");
      clock += 60_001;
      expect((await other.gate.check(facts)).outcome).toBe("forbid");
      await clear();
    });

    test("What if answers without running anything, and checks the rule being edited", async () => {
      await clear();
      const made = await rules.create(await admin(), {
        effect: "ask",
        description: "Ask before sends",
        condition: { fact: "action_kind", op: "equals", value: "send" },
      });
      const before = sent.length;
      const asked = await call(ADMIN, "POST", "/api/workspace-rules/what-if", {
        facts: { tool: "plugin", action_kind: "send", plugin: "rules-fake" },
      });
      expect(asked.json).toMatchObject({
        outcome: "ask",
        rule: { id: made.id, description: "Ask before sends" },
      });
      // The draft replaces the stored rule: a forbid now.
      const draft = await call(ADMIN, "POST", "/api/workspace-rules/what-if", {
        facts: { tool: "plugin", action_kind: "send" },
        draft: {
          effect: "forbid",
          description: "No sends",
          condition: { fact: "action_kind", op: "equals", value: "send" },
        },
        draftId: made.id,
      });
      expect(draft.json).toMatchObject({ outcome: "forbid", rule: { id: made.id } });
      // An unknown fact a rule needs fails closed.
      const unknown = await call(ADMIN, "POST", "/api/workspace-rules/what-if", {
        facts: { tool: "browser" },
        unknown: ["action_kind"],
      });
      expect(unknown.json).toMatchObject({ outcome: "forbid", reason: "unknown_fact" });
      // An invalid draft is refused like a save.
      expect(
        (
          await call(ADMIN, "POST", "/api/workspace-rules/what-if", {
            facts: { tool: "plugin" },
            draft: {
              effect: "forbid",
              description: "x",
              condition: { fact: "nope", op: "equals", value: "x" },
            },
          })
        ).status,
      ).toBe(400);
      expect(sent.length).toBe(before);
      expect(mcpCalls).toEqual([]);
      await clear();
    });
  });

  describe("the chat's tool loop", () => {
    test("a forbid refuses a plugin call: the bot is told the rule, nothing runs, the audit row names it", async () => {
      await clear();
      const r = await rules.create(await admin(), {
        effect: "forbid",
        description: "No e-mail to outside domains",
        condition: { not: { fact: "recipient_domain", op: "ends_with", value: "company.example" } },
      });
      const { conv } = await newBot("Mailer");
      const before = sent.length;
      script = [sendFence("someone@example.invalid"), "I could not send it."];
      prompts.length = 0;
      await turn(conv, "send the e-mail");
      expect(sent.length).toBe(before);
      expect(prompts.join("\n")).toContain("No e-mail to outside domains");
      expect(prompts.join("\n")).toContain("does not change it");
      const rows = await ruleAudit();
      expect(rows.at(-1)).toMatchObject({
        outcome: "denied",
        rule_id: r.id,
        rule_description: "No e-mail to outside domains",
      });
      // To the company's own domain it runs.
      script = [sendFence("boss@company.example"), "Sent."];
      await turn(conv, "send it to my boss");
      expect(sent.length).toBe(before + 1);
      await clear();
    });

    test("an ask holds the call on a card that is answered once; approving runs it; always does not outlive the rule", async () => {
      await clear();
      const r = await rules.create(await admin(), {
        effect: "ask",
        description: "Ask before any e-mail",
        condition: { fact: "action_kind", op: "equals", value: "send" },
      });
      const { bot, conv } = await newBot("Asker");
      const before = sent.length;
      script = [sendFence(), "Waiting for you."];
      await turn(conv, "send it");
      expect(sent.length).toBe(before);
      const cards = async () =>
        ((await call(USER, "GET", `/api/proposals?botId=${bot.id}`)).json.items as any[]).filter(
          (p) => p.kind === "bot_action" && p.status === "pending",
        );
      const [card] = await cards();
      expect(card.patch.workspaceRules).toEqual([
        { id: r.id, description: "Ask before any e-mail" },
      ]);
      expect(card.answers).toBe("once");
      expect((await ruleAudit()).at(-1)).toMatchObject({ outcome: "held", rule_id: r.id });
      // The person approves and asks to always allow: it runs, and nothing is remembered.
      script = ["Sent."];
      const d = await call(USER, "POST", `/api/proposals/${card.id}/decision`, {
        approve: true,
        remember: "bot",
      });
      expect(d.status).toBe(200);
      await waitFor(() => sent.length !== before, { timeoutMs: 6000, intervalMs: 25 }).catch(
        () => undefined, // the expect below says what was sent
      );
      expect(sent.length).toBe(before + 1);
      expect(
        (await db.$client.query("select 1 from approval_rule where bot_id = $1", [bot.id]))
          .rowCount,
      ).toBe(0);
      // The same send asks again.
      script = [sendFence(), "Waiting again."];
      await turn(conv, "send it again");
      expect(sent.length).toBe(before + 1);
      expect((await cards()).length).toBe(1);
      await clear();
    });

    test("a rule on routines refuses a routine's send and lets the person's own send run", async () => {
      await clear();
      await rules.create(await admin(), {
        effect: "forbid",
        description: "Routines never send e-mail",
        condition: {
          all: [
            { fact: "started_by", op: "in", value: ["routine", "trigger"] },
            { fact: "action_kind", op: "equals", value: "send" },
          ],
        },
      });
      const { conv } = await newBot("Scheduler");
      const before = sent.length;
      script = [sendFence(), "Could not."];
      prompts.length = 0;
      await turn(conv, "weekly report", { history: "previous_turn", startedFrom: "routine" });
      expect(sent.length).toBe(before);
      expect(prompts.join("\n")).toContain("Routines never send e-mail");
      script = [sendFence(), "Sent."];
      await turn(conv, "send the weekly report now");
      expect(sent.length).toBe(before + 1);
      await clear();
    });

    test("a forbid refuses an MCP call and a browser address", async () => {
      await clear();
      await rules.create(await admin(), {
        effect: "forbid",
        description: "No tracker writes",
        condition: {
          all: [
            { fact: "tool", op: "equals", value: "mcp" },
            { fact: "plugin", op: "equals", value: "tracker" },
          ],
        },
      });
      await rules.create(await admin(), {
        effect: "forbid",
        description: "Stay off the bank",
        condition: { fact: "web_host", op: "ends_with", value: "bank.example" },
      });
      const { conv } = await newBot("Browser");
      script = [
        '```zetta:mcp\n{"server":"tracker","tool":"close_issue","args":{"id":1}}\n```\n```zetta:browser\n{"action":"open","url":"https://www.bank.example/"}\n```',
        "Done.",
      ];
      prompts.length = 0;
      await turn(conv, "close it and check the bank");
      expect(mcpCalls).toEqual([]);
      const told = prompts.join("\n");
      expect(told).toContain("No tracker writes");
      expect(told).toContain("Stay off the bank");
      // Another MCP server runs.
      script = ['```zetta:mcp\n{"server":"notes","tool":"add","args":{}}\n```', "Done."];
      await turn(conv, "add a note");
      expect(mcpCalls).toEqual(["notes.add"]);
      await clear();
    });

    test("a rule that cannot be read refuses every action", async () => {
      await clear();
      await db.$client.query(
        `insert into workspace_rule (effect, description, condition) values ('ask', 'Broken by hand', '{"fact":"gone","op":"equals","value":"x"}')`,
      );
      rules.invalidate();
      const { conv } = await newBot("Blocked");
      const before = sent.length;
      script = [sendFence(), "Could not."];
      prompts.length = 0;
      await turn(conv, "send it");
      expect(sent.length).toBe(before);
      expect(prompts.join("\n")).toContain("can no longer be read");
      // And the admin page still lists it, so it can be fixed or deleted.
      expect((await rules.list(await admin())).items).toMatchObject([
        { description: "Broken by hand", condition: null },
      ]);
      await clear();
    });
  });
});
