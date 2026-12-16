// The Chief's `zetta:account_use` and `zetta:workspace_rule` blocks against a real database, through the chat service and the proposal
// routes: reads answer at once, every change is a card that changes nothing until approved, approving applies it, "Always allow" never
// covers either card (not even a saved rule), only the bot's owner sets the account and only an administrator touches the rules.
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { inArray } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { approvalRule } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { workspaceRule } from "@zetta/db/schema/workspace-rules";

import { createApp } from "../../../app";
import { cleanupTestUsers } from "../../../test-support/db-cleanup";
import { createIdentityAccess, issueBackgroundActor } from "../../identity/access";
import { createMcp } from "../../integrations/mcp";
import { registerPlugin, unregisterPlugin } from "../../integrations/plugins/registry";
import { createWorkspaceRules } from "../../workspace-rules/store";
import { createChatService } from "../service";
import { conditionLine } from "./workspace-rule";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const ids = [`cau-a-${tag}`, `cau-b-${tag}`, `cau-adm-${tag}`];
const [A, B, ADMIN] = ids as [string, string, string];
const PLUGIN = `chief-acct-${tag}`;
/** A program no machine runs, so the rules this test saves never touch anything else. */
const PROGRAM = `zz-chief-${tag}`;

const fence = (kind: string, args: object) =>
  `\`\`\`zetta:${kind}\n${JSON.stringify(args)}\n\`\`\``;

test("a condition reads as one line", () => {
  expect(
    conditionLine({
      all: [
        { fact: "tool", op: "in", value: ["machine", "desktop"] },
        { not: { any: [{ fact: "command", op: "equals", value: "ls" }] } },
      ],
    }),
  ).toBe('tool in ["machine", "desktop"] and not (command equals "ls")');
  expect(conditionLine(null)).toContain("unreadable");
});

suite("the Chief sets whose account a bot uses and the workspace rules, one card at a time", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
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
  const mcp = createMcp(db, undefined, { callMs: 2000, allowPrivate: true });
  const rules = createWorkspaceRules(db, { ttlMs: 0 });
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
  const chat = createChatService(db, {
    run: fakeRun as never,
    mcp,
    workspaceRuleAdmin: rules,
    backgroundActor: (userId) =>
      issueBackgroundActor(async () => ({ isAdmin: userId === ADMIN }), userId),
  });
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    integrations: { access, mcp, sources: {} as never },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const call = async (as: string, method: string, path: string, body?: unknown) => {
    const r = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "x-test-user": as,
          origin: "http://web.test",
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  const actor = async (id: string) =>
    (await issueBackgroundActor(async () => ({ isAdmin: id === ADMIN }) as never, id))!;
  const rows = async (sql: string, params: unknown[]) =>
    (await db.$client.query(sql, params)).rows as any[];

  beforeAll(async () => {
    registerPlugin({
      id: PLUGIN,
      name: "Chief account fake",
      description: "Only for the Chief account use tests.",
      icon: "plug",
      category: "other",
      kind: "native",
      auth: "none",
      fields: [],
      tools: [],
    } as never);
    const now = new Date();
    await db.insert(user).values(
      ids.map((id) => ({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await db
      .insert(membership)
      .values(
        ids.map((userId) => ({ userId, status: "active" as const, joinedAt: now, updatedAt: now })),
      );
    await mcp.plugins.install(await actor(A), PLUGIN, {}, []);
  });
  afterAll(async () => {
    await mcp.plugins.uninstall(await actor(A), PLUGIN).catch(() => undefined);
    unregisterPlugin(PLUGIN);
    await rows("delete from workspace_rule where description like $1", [`%${tag}%`]);
    await cleanupTestUsers(db, ids);
  });

  /** The person's Chief, on an engine that runs the scripted replies, with one open chat. */
  const chiefOf = async (as: string) => {
    const found = (
      (await call(as, "GET", "/api/bots?kind=chief")).json.items as {
        id: string;
        kind: string;
        version: number;
      }[]
    ).find((b) => b.kind === "chief")!;
    const chief = (
      await call(as, "PATCH", `/api/bots/${found.id}`, {
        expectedVersion: found.version,
        patch: { harness: "codex" },
      })
    ).json.bot as { id: string };
    const c = (await call(as, "POST", "/api/conversations", { botId: chief.id })).json.conversation
      .id as string;
    return {
      chief,
      say: async (reply: string[], content: string) => {
        script = reply;
        prompts.length = 0;
        await call(as, "POST", `/api/conversations/${c}/messages`, { content });
        return prompts.join("\n");
      },
    };
  };
  const pending = async (as: string) =>
    (await call(as, "GET", "/api/proposals")).json.items as {
      id: string;
      kind: string;
      diff: { field: string; from: unknown; to: unknown }[];
      patch: Record<string, unknown>;
    }[];
  const approveAlways = (as: string, id: string) =>
    call(as, "POST", `/api/proposals/${id}/decision`, { approve: true, remember: "bot" });
  const savedRules = async (as: string, botId: string) =>
    (await call(as, "GET", `/api/bots/${botId}/approval-rules`)).json.items as unknown[];
  /** A saved "Always allow" for one Chief tool, written straight to the table as an older version of the server might have. */
  const forgeAlways = (owner: string, botId: string, tool: string) =>
    db.insert(approvalRule).values({
      ownerUserId: owner,
      botId,
      kind: "chief_action",
      actionKey: tool,
      label: "Setup action",
    });

  describe("zetta:account_use", () => {
    let botId = "";
    const botName = `Lender ${tag}`;
    const useOf = async () =>
      (
        await rows(
          "select account_use from bot_integration where bot_id = $1 and owner_user_id = $2",
          [botId, A],
        )
      )[0]?.account_use;

    beforeAll(async () => {
      botId = (await call(A, "POST", "/api/bots", { name: botName })).json.bot.id;
      await rows("update bot set onboarded = true, visibility = 'team' where id = $1", [botId]);
      await mcp.plugins.setBinding(await actor(A), botId, PLUGIN, true);
    });

    test("list answers at once with the current choice and the choices that exist", async () => {
      const { say } = await chiefOf(A);
      const seen = await say([fence("account_use", { action: "list", bot: botName })], "list");
      expect(seen).toContain("account_use.list");
      expect(seen).toContain(`"app":"${PLUGIN}"`);
      expect(seen).toContain('"use":"each_person"');
      expect(seen).toContain('"choices":["each_person","owner"]');
      expect(await pending(A)).toEqual([]);
    });

    test("set is a card with before and after; nothing changes until approved, and Always allow saves no rule", async () => {
      const { say, chief } = await chiefOf(A);
      await say(
        [fence("account_use", { action: "set", bot: botName, app: PLUGIN, use: "owner" })],
        "lend my account",
      );
      const [card] = await pending(A);
      expect(card).toMatchObject({
        kind: "chief_action",
        patch: { tool: "account_use", op: "set", botId, app: PLUGIN, use: "owner" },
      });
      expect(card!.diff.find((d) => d.field.endsWith("account"))).toMatchObject({
        from: "each person's own account",
        to: "your own account, lent to everyone who uses the bot",
      });
      expect(await useOf()).toBe("each_person");
      expect((await approveAlways(A, card!.id)).json.status).toBe("approved");
      expect(await useOf()).toBe("owner");
      expect(await savedRules(A, chief.id)).toEqual([]);
    });

    test("a saved Always allow for the Chief's account_use does not cover the next card", async () => {
      const { say, chief } = await chiefOf(A);
      await forgeAlways(A, chief.id, "account_use");
      await say(
        [fence("account_use", { action: "set", bot: botName, app: PLUGIN, use: "each_person" })],
        "back to each person",
      );
      const [card] = await pending(A);
      expect(card?.patch).toMatchObject({ tool: "account_use", use: "each_person" });
      expect(await useOf()).toBe("owner");
      await call(A, "POST", `/api/proposals/${card!.id}/decision`, { approve: true });
      expect(await useOf()).toBe("each_person");
    });

    test("a choice that does not exist is refused before any card", async () => {
      const { say } = await chiefOf(A);
      const seen = await say(
        [fence("account_use", { action: "set", bot: botName, app: PLUGIN, use: "team" })],
        "use the team account",
      );
      expect(seen).toContain("The workspace has no shared account of that plugin.");
      expect(await pending(A)).toEqual([]);
    });

    test("someone who is not the owner reads it but is refused a change, as on the page", async () => {
      const { say } = await chiefOf(B);
      expect(await say([fence("account_use", { action: "list", bot: botId })], "list")).toContain(
        '"canChange":false',
      );
      const seen = await say(
        [fence("account_use", { action: "set", bot: botId, app: PLUGIN, use: "owner" })],
        "lend me A's account",
      );
      expect(seen).toContain("only its owner chooses whose account it uses");
      expect(await pending(B)).toEqual([]);
      // The route refuses the same person.
      expect(
        (await call(B, "PUT", `/api/bots/${botId}/account-use/${PLUGIN}`, { use: "owner" })).status,
      ).toBe(403);
      expect(await useOf()).toBe("each_person");
    });
  });

  describe("zetta:workspace_rule", () => {
    const description = `Ask before ${PROGRAM} (${tag})`;
    const condition = { fact: "command", op: "equals", value: PROGRAM };
    const stored = async () =>
      db
        .select()
        .from(workspaceRule)
        .where(inArray(workspaceRule.description, [description]));

    test("an invalid condition is refused with the validator's message, before any card", async () => {
      const { say } = await chiefOf(ADMIN);
      const seen = await say(
        [
          fence("workspace_rule", {
            action: "propose",
            effect: "forbid",
            description,
            condition: { fact: "nope", op: "equals", value: "x" },
          }),
        ],
        "add a rule",
      );
      expect(seen).toContain("this rule cannot be saved");
      expect(seen).toContain("unknown fact");
      expect(await pending(ADMIN)).toEqual([]);
      expect(await stored()).toEqual([]);
    });

    test("propose is a card; the rule exists only once approved, and Always allow saves no rule", async () => {
      const { say, chief } = await chiefOf(ADMIN);
      await say(
        [fence("workspace_rule", { action: "propose", effect: "ask", description, condition })],
        "add a rule",
      );
      const [card] = await pending(ADMIN);
      expect(card).toMatchObject({
        kind: "chief_action",
        patch: { tool: "workspace_rule", op: "create" },
      });
      expect(card!.diff.find((d) => d.field === "when")?.to).toBe(`command equals "${PROGRAM}"`);
      expect(await stored()).toEqual([]);
      expect((await approveAlways(ADMIN, card!.id)).json.status).toBe("approved");
      expect((await stored()).map((r) => [r.effect, r.state])).toEqual([["ask", "enabled"]]);
      expect(await savedRules(ADMIN, chief.id)).toEqual([]);
    });

    test("list answers at once with effect, description, state and a readable condition", async () => {
      const { say } = await chiefOf(ADMIN);
      const seen = await say([fence("workspace_rule", { action: "list" })], "list");
      expect(seen).toContain("workspace_rule.list");
      expect(seen).toContain(JSON.stringify(description).slice(1, -1));
      expect(seen).toContain(JSON.stringify(`command equals "${PROGRAM}"`));
      expect(await pending(ADMIN)).toEqual([]);
    });

    test("disable and delete are cards that a saved Always allow does not cover", async () => {
      const { say, chief } = await chiefOf(ADMIN);
      await forgeAlways(ADMIN, chief.id, "workspace_rule");
      await say([fence("workspace_rule", { action: "disable", rule: description })], "off");
      const [off] = await pending(ADMIN);
      expect(off?.patch).toMatchObject({ tool: "workspace_rule", op: "state", state: "disabled" });
      expect((await stored())[0]!.state).toBe("enabled");
      await call(ADMIN, "POST", `/api/proposals/${off!.id}/decision`, { approve: true });
      expect((await stored())[0]!.state).toBe("disabled");

      const again = await say(
        [fence("workspace_rule", { action: "disable", rule: description })],
        "off again",
      );
      expect(again).toContain("already disabled");

      await say([fence("workspace_rule", { action: "delete", rule: description })], "delete");
      const [gone] = await pending(ADMIN);
      expect(gone?.patch).toMatchObject({ tool: "workspace_rule", op: "delete" });
      expect(await stored()).toHaveLength(1);
      await call(ADMIN, "POST", `/api/proposals/${gone!.id}/decision`, { approve: true });
      expect(await stored()).toEqual([]);
    });

    test("a member's Chief is refused, to read as much as to propose", async () => {
      const { say } = await chiefOf(A);
      for (const block of [
        { action: "list" },
        { action: "propose", effect: "forbid", description, condition },
      ])
        expect(await say([fence("workspace_rule", block)], "rules")).toContain(
          "only an administrator manages workspace rules",
        );
      expect(await pending(A)).toEqual([]);
      expect(await stored()).toEqual([]);
    });
  });
});
