// Whose account at an app a shared bot uses (docs/decisions/bot-account-use.md). A owns the bot; B and C are teammates it is shared with.
// Real rows, the real plugin service and the real chat service; the plugin is a stand-in that records whose account each call ran on.
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { ownAccountToAsk } from "../chat/account-consent";
import { createChatService } from "../chat/service";
import { createWorkflows } from "../features/workflows";
import { createIdentityAccess, issueBackgroundActor } from "../identity/access";
import { createMcp } from "./mcp";
import { registerPlugin, unregisterPlugin } from "./plugins/registry";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`acu-a-${uuidv7()}`, `acu-b-${uuidv7()}`, `acu-c-${uuidv7()}`, `acu-adm-${uuidv7()}`];
const [A, B, C, ADMIN] = ids as [string, string, string, string];
const PLUGIN = "acct-fake";

/** Every run of the stand-in: the account it ran on (`userId`: a person, or `team:<id>`) and the person who asked. */
const used: { tool: string; account: string; asker: string | undefined }[] = [];
const tool = (name: string, effect: "read" | "write") => ({
  name,
  description: `Stand-in ${effect}`,
  effect,
  inputSchema: { type: "object", properties: {} },
  async handler(ctx: { userId: string; actorUserId?: string }) {
    used.push({ tool: name, account: ctx.userId, asker: ctx.actorUserId });
    return `ran on ${ctx.userId}`;
  },
});

const fence = (toolName = "peek") =>
  `\`\`\`zetta:plugin\n${JSON.stringify({ plugin: PLUGIN, tool: toolName, args: {} })}\n\`\`\``;

suite("whose account a shared bot uses", () => {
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
  const { plugins, accountUse } = mcp;
  const scripts = new Map<string, string[]>();
  const prompts: string[] = [];
  const next = (t: { bot: { id: string }; prompt: string }) => {
    prompts.push(t.prompt);
    return scripts.get(t.bot.id)?.shift() ?? "done";
  };
  const fakeRun = Object.assign(
    async (t: { bot: { id: string }; prompt: string }) => ({ text: next(t), stopped: false }),
    {
      stream: async function* (t: { bot: { id: string }; prompt: string }) {
        yield next(t);
      },
    },
  );
  const chat = createChatService(db, {
    run: fakeRun as never,
    mcp,
    backgroundActor: (userId) => issueBackgroundActor(async () => ({ isAdmin: false }), userId),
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
  /** The newest audit rows of a person's plugin calls on a bot. */
  const trail = (who: string, botId: string) =>
    rows(
      "select outcome, detail, account_owner from audit_event where owner_user_id = $1 and bot_id = $2 and kind = 'tool_call' order by id",
      [who, botId],
    );

  beforeAll(async () => {
    registerPlugin({
      id: PLUGIN,
      name: "Account fake",
      description: "Only for the account use tests.",
      icon: "plug",
      category: "other",
      kind: "native",
      auth: "none",
      fields: [],
      tools: [tool("peek", "read"), tool("post", "write")],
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
    // Each person connects their own account once; the bots are bound per test.
    for (const id of [A, B, C]) await plugins.install(await actor(id), PLUGIN, {}, []);
  });
  afterAll(async () => {
    // Uninstalling takes each person's bindings with it, also a teammate's binding on the owner's bot.
    for (const id of [A, B, C])
      await plugins.uninstall(await actor(id), PLUGIN).catch(() => undefined);
    unregisterPlugin(PLUGIN);
    await cleanupTestUsers(db, ids);
  });
  /** An approved card wakes its bot in the background, and a message sent meanwhile waits its turn: outcomes are polled. */
  const until = async (ok: () => boolean | Promise<boolean>, ms = 8000) => {
    const end = Date.now() + ms;
    while (!(await ok())) {
      if (Date.now() > end) throw new Error("timed out waiting");
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  /** A's team bot with A's own account bound; `bind` lists the teammates who also connected theirs to it. */
  const makeBot = async (name: string, bind: string[] = []) => {
    const bot = (await call(A, "POST", "/api/bots", { name })).json.bot as { id: string };
    await rows("update bot set onboarded = true, visibility = 'team' where id = $1", [bot.id]);
    for (const id of [A, ...bind]) await plugins.setBinding(await actor(id), bot.id, PLUGIN, true);
    return bot.id;
  };
  const run = async (who: string, botId: string, name = "peek") =>
    plugins.callTool(await actor(who), botId, PLUGIN, name, {});
  const codeOf = async (work: Promise<unknown>) =>
    work.then(
      () => "ok",
      (e: { code?: string }) => e.code ?? "error",
    );

  describe("the account each choice resolves to", () => {
    test("each_person is the default, and it is what a bot did before the setting existed", async () => {
      const bot = await makeBot("Default", [B]);
      const [row] = await rows(
        "select account_use from bot_integration where bot_id = $1 and owner_user_id = $2",
        [bot, A],
      );
      expect(row.account_use).toBe("each_person");
      used.length = 0;
      await run(A, bot);
      await run(B, bot);
      expect(used.map((u) => [u.account, u.asker])).toEqual([
        [A, A],
        [B, B],
      ]);
      // The audit names whose account each call used.
      expect((await trail(A, bot)).map((r) => [r.outcome, r.account_owner])).toEqual([["ok", A]]);
      expect((await trail(B, bot)).map((r) => [r.outcome, r.account_owner])).toEqual([["ok", B]]);
    });

    test("each_person with no connection: refused, the owner's account is never used, and the audit says denied", async () => {
      const bot = await makeBot("NoConnection");
      used.length = 0;
      expect(await codeOf(run(B, bot))).toBe("ACCOUNT_NOT_CONNECTED");
      expect(await codeOf(run(B, bot, "post"))).toBe("ACCOUNT_NOT_CONNECTED");
      expect(used).toEqual([]);
      expect((await trail(B, bot)).map((r) => [r.outcome, r.account_owner])).toEqual([
        ["denied", null],
        ["denied", null],
      ]);
      // The bot is told the app is not connected for this person, and that the owner's account does not stand in.
      const prompt = await plugins.promptFor(await actor(B), bot);
      expect(prompt).toContain("is not connected for the user you are talking to");
      expect(prompt).toContain("never its owner's");
      expect(await plugins.accountFor(await actor(B), bot, PLUGIN)).toBeUndefined();
    });

    test("owner: everyone uses the owner's account, the audit names the owner, and the person who asked stays on record", async () => {
      const bot = await makeBot("Lent", [B]);
      await accountUse.set(await actor(A), bot, PLUGIN, "owner");
      used.length = 0;
      await run(A, bot);
      await run(B, bot);
      await run(C, bot); // C never bound anything to this bot
      expect(used.map((u) => [u.account, u.asker])).toEqual([
        [A, A],
        [A, B],
        [A, C],
      ]);
      expect((await trail(B, bot)).map((r) => [r.outcome, r.account_owner])).toEqual([["ok", A]]);
      expect((await trail(C, bot)).map((r) => [r.outcome, r.account_owner])).toEqual([["ok", A]]);
      expect(await plugins.accountFor(await actor(B), bot, PLUGIN)).toMatchObject({
        of: "owner",
        owner: A,
      });
      // The bot is told the account is not the person's.
      expect(await plugins.promptFor(await actor(B), bot)).toContain(
        "the account of this bot's owner",
      );
    });

    test("owner on one bot lends nothing on another bot of the same owner", async () => {
      const lent = await makeBot("LentOne");
      const other = await makeBot("NotLent");
      await accountUse.set(await actor(A), lent, PLUGIN, "owner");
      used.length = 0;
      expect(await codeOf(run(B, other))).toBe("ACCOUNT_NOT_CONNECTED");
      expect(used).toEqual([]);
    });

    test("a person who may not see the bot gets nothing of the owner's, whatever the choice", async () => {
      const bot = await makeBot("Hidden");
      await accountUse.set(await actor(A), bot, PLUGIN, "owner");
      await rows("update bot set visibility = 'private' where id = $1", [bot]);
      used.length = 0;
      expect(await codeOf(run(B, bot))).not.toBe("ok");
      expect(used).toEqual([]);
    });

    test("team: the workspace's shared account for teammates, and it cannot be chosen while there is none", async () => {
      const bot = await makeBot("Shared", [B]);
      expect(await codeOf(accountUse.set(await actor(A), bot, PLUGIN, "team"))).toBe(
        "NO_TEAM_ACCOUNT",
      );
      const team = await plugins.install(await actor(ADMIN), PLUGIN, {}, [], "team");
      try {
        const [shared] = await rows(
          "select id from mcp_server where name = $1 and sharing = 'team' and owner_user_id = $2",
          [PLUGIN, ADMIN],
        );
        expect(team).toBeTruthy();
        await accountUse.set(await actor(A), bot, PLUGIN, "team");
        used.length = 0;
        await run(B, bot);
        await run(C, bot);
        await run(A, bot); // the owner keeps what they bound themselves
        expect(used.map((u) => [u.account, u.asker])).toEqual([
          [`team:${shared.id}`, B],
          [`team:${shared.id}`, C],
          [A, A],
        ]);
        expect((await trail(B, bot)).map((r) => r.account_owner)).toEqual([`team:${shared.id}`]);
        // The shared account goes away: the bot refuses, and falls back on nobody's account.
        await plugins.uninstall(await actor(ADMIN), PLUGIN, "team");
        used.length = 0;
        expect(await codeOf(run(B, bot))).toBe("TEAM_ACCOUNT_MISSING");
        expect(used).toEqual([]);
      } finally {
        await plugins.uninstall(await actor(ADMIN), PLUGIN, "team").catch(() => undefined);
      }
    });

    test("an unattended run acts as the person who owns the routine: each_person is that person's account", async () => {
      const bot = await makeBot("Unattended", [B]);
      used.length = 0;
      // A routine of B on A's bot runs with B as a background actor (no session, no click).
      const b = (await issueBackgroundActor(async () => ({ isAdmin: false }), B))!;
      await plugins.callTool(b, bot, PLUGIN, "peek", {});
      expect(used.map((u) => [u.account, u.asker])).toEqual([[B, B]]);
      // C has a routine too, and never connected the app: C's run uses nobody's account.
      const c = (await issueBackgroundActor(async () => ({ isAdmin: false }), C))!;
      expect(await codeOf(plugins.callTool(c, bot, PLUGIN, "peek", {}))).toBe(
        "ACCOUNT_NOT_CONNECTED",
      );
      expect(used).toHaveLength(1);
    });
  });

  describe("who sets it", () => {
    test("the owner reads the choices and sets one; a teammate reads it and cannot set it", async () => {
      const bot = await makeBot("Setting");
      const read = await call(A, "GET", `/api/bots/${bot}/account-use`);
      expect(read.status).toBe(200);
      expect(read.json.items).toEqual([
        {
          id: PLUGIN,
          name: "Account fake",
          use: "each_person",
          choices: ["each_person", "owner"],
          personal: false,
          editable: true,
        },
      ]);
      const theirs = await call(B, "GET", `/api/bots/${bot}/account-use`);
      expect(theirs.json.items[0]).toMatchObject({ use: "each_person", editable: false });
      const denied = await call(B, "PUT", `/api/bots/${bot}/account-use/${PLUGIN}`, {
        use: "owner",
      });
      expect(denied.status).toBe(403);
      // An administrator manages who a bot is shared with, never whose account it lends.
      const admin = await call(ADMIN, "PUT", `/api/bots/${bot}/account-use/${PLUGIN}`, {
        use: "owner",
      });
      expect(admin.status).toBe(403);
      const bad = await call(A, "PUT", `/api/bots/${bot}/account-use/${PLUGIN}`, { use: "anyone" });
      expect(bad.status).toBe(400);
      const set = await call(A, "PUT", `/api/bots/${bot}/account-use/${PLUGIN}`, { use: "owner" });
      expect(set.status).toBe(200);
      expect((await call(B, "GET", `/api/bots/${bot}/account-use`)).json.items[0].use).toBe(
        "owner",
      );
      const [log] = await rows(
        "select detail, subject_id from audit_event where owner_user_id = $1 and bot_id = $2 and kind = 'connection'",
        [A, bot],
      );
      expect(log).toEqual({ detail: "account-use:owner", subject_id: PLUGIN });
    });

    test("a plugin the bot does not use has nothing to set", async () => {
      const bot = (await call(A, "POST", "/api/bots", { name: "Bare" })).json.bot as { id: string };
      expect((await call(A, "GET", `/api/bots/${bot.id}/account-use`)).json.items).toEqual([]);
      expect(
        (await call(A, "PUT", `/api/bots/${bot.id}/account-use/${PLUGIN}`, { use: "owner" }))
          .status,
      ).toBe(400);
    });
  });

  describe("in a chat", () => {
    const converse = async (who: string, botId: string) =>
      (await call(who, "POST", "/api/conversations", { botId })).json.conversation.id as string;
    const say = async (who: string, conv: string, botId: string, script: string[]) => {
      scripts.set(botId, script);
      const r = await call(who, "POST", `/api/conversations/${conv}/messages`, { content: "go" });
      return (r.json.assistant?.content ?? "") as string;
    };
    const pending = async (who: string, botId: string) =>
      (
        (await call(who, "GET", `/api/proposals?botId=${botId}`)).json.items as {
          id: string;
          kind: string;
          status: string;
          patch: { ownAccount?: { plugins: string[] } };
        }[]
      ).filter((p) => p.status === "pending" && p.patch?.ownAccount);
    const decide = (who: string, id: string, body: object) =>
      call(who, "POST", `/api/proposals/${id}/decision`, body);
    const consents = async (who: string) =>
      (await call(who, "GET", "/api/account-consents")).json.items as {
        id: string;
        reach: string;
        botId: string | null;
      }[];
    const forgetAll = async (who: string) => {
      for (const c of await consents(who))
        await call(who, "DELETE", `/api/account-consents/${c.id}`);
    };

    test("no connection: the person gets the card to connect it, the bot is told, and nothing runs", async () => {
      const bot = await makeBot("ChatNoConnection");
      const conv = await converse(B, bot);
      used.length = 0;
      prompts.length = 0;
      const reply = await say(B, conv, bot, [fence(), "You need to connect it."]);
      expect(used).toEqual([]);
      expect(reply).toContain("zetta:setup-card");
      expect(reply).toContain(`"plugin":"${PLUGIN}"`);
      expect(reply).toContain(`"botId":"${bot}"`);
      expect(prompts.join("\n")).toContain("is not connected for this person");
      expect(await pending(B, bot)).toEqual([]);
    });

    test("first use asks; allow once runs this call on the person's account and the next one asks again", async () => {
      const bot = await makeBot("Once", [B]);
      const conv = await converse(B, bot);
      await forgetAll(B);
      used.length = 0;
      prompts.length = 0;
      await say(B, conv, bot, [fence(), "I asked."]);
      expect(used).toEqual([]);
      expect(prompts.join("\n")).toContain("they have not said this bot may");
      const [card] = await pending(B, bot);
      expect(card!.kind).toBe("bot_action");
      expect(card!.patch.ownAccount).toEqual({ plugins: ["Account fake"] });
      // Nobody else answers it: the owner of the bot does not see or decide the person's card.
      expect((await decide(A, card!.id, { approve: true })).status).toBe(404);
      expect(used).toEqual([]);
      expect((await decide(B, card!.id, { approve: true })).status).toBe(200);
      expect(used.map((u) => [u.account, u.asker])).toEqual([[B, B]]);
      expect(await consents(B)).toEqual([]);
      await say(B, conv, bot, [fence(), "I asked again."]);
      await until(async () => (await pending(B, bot)).length === 1);
      expect(used).toHaveLength(1);
    });

    test("skip: nothing runs and nothing is remembered", async () => {
      const bot = await makeBot("Skip", [B]);
      const conv = await converse(B, bot);
      await forgetAll(B);
      used.length = 0;
      await say(B, conv, bot, [fence(), "I asked."]);
      const [card] = await pending(B, bot);
      expect((await decide(B, card!.id, { approve: false, remember: "all" })).status).toBe(200);
      expect(used).toEqual([]);
      expect(await consents(B)).toEqual([]);
      await say(B, conv, bot, [fence(), "I asked again."]);
      await until(async () => (await pending(B, bot)).length === 1);
      expect(used).toEqual([]);
    });

    test("always for this bot: this bot stops asking this person; another bot and another person are still asked", async () => {
      const bot = await makeBot("AlwaysBot", [B, C]);
      const other = await makeBot("AlwaysBotOther", [B]);
      const conv = await converse(B, bot);
      await forgetAll(B);
      await forgetAll(C);
      used.length = 0;
      await say(B, conv, bot, [fence(), "I asked."]);
      const [card] = await pending(B, bot);
      await decide(B, card!.id, { approve: true, remember: "bot" });
      expect(used.map((u) => [u.account, u.asker])).toEqual([[B, B]]);
      expect((await consents(B)).map((c) => [c.reach, c.botId])).toEqual([["bot", bot]]);
      // The same bot, the same person: no card.
      await say(B, conv, bot, [fence(), "Read it."]);
      await until(() => used.length === 2);
      expect(await pending(B, bot)).toEqual([]);
      // Another bot of the same owner still asks B.
      await say(B, await converse(B, other), other, [fence(), "I asked."]);
      expect(used).toHaveLength(2);
      expect(await pending(B, other)).toHaveLength(1);
      // The answer is B's alone: C is asked by the same bot.
      await say(C, await converse(C, bot), bot, [fence(), "I asked."]);
      expect(used).toHaveLength(2);
      expect(await pending(C, bot)).toHaveLength(1);
      expect(await consents(C)).toEqual([]);
    });

    test("always for all shared bots: no bot someone else owns asks this person again, until they forget the answer", async () => {
      const bot = await makeBot("AlwaysAll", [B]);
      const other = await makeBot("AlwaysAllOther", [B]);
      const conv = await converse(B, bot);
      await forgetAll(B);
      used.length = 0;
      await say(B, conv, bot, [fence(), "I asked."]);
      const [card] = await pending(B, bot);
      await decide(B, card!.id, { approve: true, remember: "all" });
      expect((await consents(B)).map((c) => [c.reach, c.botId])).toEqual([["all", null]]);
      await say(B, await converse(B, other), other, [fence(), "Read it."]);
      expect(used.map((u) => [u.account, u.asker])).toEqual([
        [B, B],
        [B, B],
      ]);
      expect(await pending(B, other)).toEqual([]);
      // Nobody forgets another person's answer.
      const [kept] = await consents(B);
      expect((await call(C, "DELETE", `/api/account-consents/${kept!.id}`)).status).toBe(404);
      expect(await consents(B)).toHaveLength(1);
      // Forgotten from the preferences: the next use asks again.
      expect((await call(B, "DELETE", `/api/account-consents/${kept!.id}`)).status).toBe(200);
      expect(await consents(B)).toEqual([]);
      await say(B, conv, bot, [fence(), "I asked."]);
      await until(async () => (await pending(B, bot)).length === 1);
      expect(used).toHaveLength(2);
    });

    test('"all" on a card that is not about the person\'s account keeps nothing', async () => {
      const bot = await makeBot("WriteCard", [B]);
      const conv = await converse(B, bot);
      await forgetAll(B);
      used.length = 0;
      // A write by a bot someone else owns waits on its own card, as before.
      await say(B, conv, bot, [fence("post"), "I asked."]);
      const open = (
        (await call(B, "GET", `/api/proposals?botId=${bot}`)).json.items as any[]
      ).filter((p) => p.status === "pending" && p.kind === "bot_action");
      expect(open).toHaveLength(1);
      expect(open[0].patch.ownAccount).toBeUndefined();
      await decide(B, open[0].id, { approve: true, remember: "all" });
      expect(used.map((u) => u.tool)).toEqual(["post"]);
      expect(await consents(B)).toEqual([]);
      expect(
        await rows("select 1 from approval_rule where owner_user_id = $1 and status = 'active'", [
          B,
        ]),
      ).toEqual([]);
    });

    test("the owner's own chat, the owner's account for everyone and the team's account never ask", async () => {
      const bot = await makeBot("NoCard", [B]);
      await forgetAll(B);
      used.length = 0;
      await say(A, await converse(A, bot), bot, [fence(), "Read it."]);
      expect(used.map((u) => [u.account, u.asker])).toEqual([[A, A]]);
      await accountUse.set(await actor(A), bot, PLUGIN, "owner");
      await say(B, await converse(B, bot), bot, [fence(), "Read it."]);
      expect(used.map((u) => [u.account, u.asker])).toEqual([
        [A, A],
        [A, B],
      ]);
      expect(await pending(B, bot)).toEqual([]);
    });

    /** As services.ts wires a workflow's `tool` step for plugins. */
    const workflows = () => {
      const wf = createWorkflows(db, async () => ({ text: "" }));
      wf.useTools({
        call: async (userId, c) =>
          plugins.callTool(await actor(userId), c.botId, c.target, c.tool, c.args),
        effect: async () => "read",
        ownAccount: async (userId, c) =>
          ownAccountToAsk(db, plugins, await actor(userId), c.botId, c.target),
      });
      return wf;
    };
    const step = (botId: string, next: string) => ({
      type: "tool",
      botId,
      kind: "plugin",
      target: PLUGIN,
      tool: "peek",
      next,
    });
    const stateOf = async (runId: string) =>
      (await rows("select status, trace from workflow_run where id = $1", [runId]))[0] as {
        status: string;
        trace: { output?: string; error?: string }[];
      };

    test("a workflow step raises the same card and calls nothing; the answer lets the run go on, or ends it", async () => {
      const bot = await makeBot("FlowStep", [B]);
      await forgetAll(B);
      const wf = workflows();
      const b = await actor(B);
      const flow = await wf.save(b, {
        name: "Peek",
        graph: { start: "read", nodes: { read: step(bot, "end"), end: { type: "end" } } },
      });
      const start = async () => (await wf.run(b, flow.id, "")).run.id;
      used.length = 0;

      const first = await start();
      expect((await stateOf(first)).status).toBe("waiting");
      expect((await stateOf(first)).trace.at(-1)!.output).toContain("you have not allowed that");
      expect(used).toEqual([]);
      const [card] = await pending(B, bot);
      expect(card!.patch.ownAccount).toEqual({ plugins: ["Account fake"] });
      // Once: this run uses the account, nothing is kept, and the next run asks again.
      expect((await decide(B, card!.id, { approve: true })).status).toBe(200);
      await wf.tick();
      expect((await stateOf(first)).status).toBe("succeeded");
      expect(used.map((u) => [u.account, u.asker])).toEqual([[B, B]]);
      expect(await consents(B)).toEqual([]);

      const skipped = await start();
      expect((await stateOf(skipped)).status).toBe("waiting");
      await decide(B, (await pending(B, bot))[0]!.id, { approve: false });
      await wf.tick();
      expect((await stateOf(skipped)).status).toBe("cancelled");
      expect(used).toHaveLength(1);

      const always = await start();
      await decide(B, (await pending(B, bot))[0]!.id, { approve: true, remember: "bot" });
      await wf.tick();
      expect((await stateOf(always)).status).toBe("succeeded");
      // Allowed: the step calls the plugin with no card.
      expect((await stateOf(await start())).status).toBe("succeeded");
      expect(used).toHaveLength(3);
      expect(await pending(B, bot)).toEqual([]);
    });

    test("inside a loop the run cannot wait: it fails with the reason and the card, without using the account", async () => {
      const bot = await makeBot("FlowLoop", [B]);
      await forgetAll(B);
      const wf = workflows();
      const b = await actor(B);
      const flow = await wf.save(b, {
        name: "Peek each",
        graph: {
          start: "each",
          nodes: {
            each: { type: "for_each", items: "lines", body: "read", next: "end" },
            read: step(bot, "back"),
            back: { type: "item_end" },
            end: { type: "end" },
          },
        },
      });
      used.length = 0;
      const id = (await wf.run(b, flow.id, "one")).run.id;
      const state = await stateOf(id);
      expect(state.status).toBe("failed");
      expect(state.trace.find((t) => t.error)).toMatchObject({ error: "account_consent_needed" });
      expect(used).toEqual([]);
      expect(await pending(B, bot)).toHaveLength(1);
    });
  });
});
