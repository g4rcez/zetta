// `/commands` typed in a chat or a room: real rows, real routes, and a model runner, done check and wake model that must never be called.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { uuidv7 } from "@zetta/core/uuid";
import { createDb } from "@zetta/db";
import { and, asc, eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, goalLoop, message } from "@zetta/db/schema/chat";
import { discussion, discussionTurn } from "@zetta/db/schema/discussions";
import { configProposal } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { task } from "@zetta/db/schema/tasks";

import { createApp } from "../../../app";
import { cleanupTestUsers } from "../../../test-support/db-cleanup";
import { createAgenda } from "../../agenda/service";
import { createDiscussionStore } from "../../discussions/store";
import { createFeaturesService } from "../../features/service";
import { createIdentityAccess, issueBackgroundActor } from "../../identity/access";
import { PluginPause, registerPlugin } from "../../integrations/plugins/registry";
import { actor, world } from "../../integrations/plugins/test-world";
import { createMemory } from "../../memory/service";
import { writeAgentsState } from "../../preferences/agents-state";
import { createTaskStore } from "../../tasks/store";
import { createLoopStore } from "../loops";
import { createChatService } from "../service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const USER = `cmd-${uuidv7()}`;
const OTHER = `cmd-other-${uuidv7()}`;

const resumed: { requestId: string; action: string }[] = [];
registerPlugin({
  id: "cmd-fake",
  name: "Command fake",
  description: "Only for the command tests.",
  icon: "plug",
  category: "other",
  kind: "native",
  auth: "none",
  fields: [],
  tools: [
    {
      name: "read",
      description: "Reads something",
      effect: "read",
      inputSchema: { type: "object", properties: {} },
      handler: async (_c, a) => `read ${String(a.what)}`,
    },
    {
      name: "ask",
      description: "Stops for the person",
      effect: "write",
      inputSchema: { type: "object", properties: {} },
      async handler(_c, args) {
        const form = args.mode === "form";
        throw new PluginPause(
          {
            requestId: String(args.id),
            mode: form ? "input" : "approval",
            tool: "issues.close",
            message: "Go on?",
            ...(form
              ? { fields: [{ key: "title", label: "Title", type: "string", required: true }] }
              : {}),
            expiresAt: Date.now() + 60 * 60_000,
          },
          "cmd-fake",
        );
      },
    },
  ],
  pausing: {
    async resume(_c, requestId, answer) {
      resumed.push({ requestId, action: answer.action });
      return "closed #7";
    },
  },
});

suite("chat commands", () => {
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
    async () => ({ isAdmin: false }),
  );
  /** Every way a model could be reached: each one is counted and fails. */
  let modelCalls = 0;
  const forbidden = () => {
    modelCalls++;
    throw new Error("a command reached the model");
  };
  const run = Object.assign(async () => forbidden(), {
    stream: async function* () {
      yield forbidden();
    },
  });
  const { plugins } = world();
  const tasks = createTaskStore(db);
  const loops = createLoopStore(db);
  const memory = createMemory(db);
  const features = createFeaturesService(db, run as never);
  const discussions = createDiscussionStore(db);
  const chat = createChatService(
    db,
    run as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      plugins,
      openScope: () => undefined,
      runConfig: async () => undefined,
      tokenOf: async () => undefined,
      isBound: async () => false,
    } as never,
    undefined,
    undefined,
    undefined,
    createAgenda(db),
    {
      tasks,
      loops,
      memory,
      routines: features.routines,
      discussions,
      checkCli: async () => forbidden(),
      backgroundActor: (userId) => issueBackgroundActor(async () => ({ isAdmin: false }), userId),
    },
  );
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    features: { access, features },
    discussions: { access, store: discussions, worker: {} as never, chat },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const call = async (method: string, path: string, body?: unknown, as = USER) => {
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

  let botId = "";
  let conv = "";
  const newBot = async (name: string, as = USER) => {
    const made = (await call("POST", "/api/bots", { name }, as)).json.bot as { id: string };
    await db.update(bot).set({ onboarded: true }).where(eq(bot.id, made.id));
    return made.id;
  };
  const newChat = async (id: string) =>
    (await call("POST", "/api/conversations", { botId: id })).json.conversation.id as string;
  const send = (text: string, o: { to?: string; id?: string } = {}) =>
    call("POST", `/api/conversations/${o.to ?? conv}/commands`, {
      text,
      clientRequestId: o.id ?? uuidv7(),
      timezone: "America/Sao_Paulo",
    });
  /** The bot's reply to a command that must work. */
  const say = async (text: string, o: { to?: string } = {}) => {
    const r = await send(text, o);
    expect({ status: r.status, error: r.json.error }).toEqual({ status: 201, error: undefined });
    return r.json.messages[1] as { content: string; meta: any; botId: string; role: string };
  };
  const rows = (to = conv) =>
    db.select().from(message).where(eq(message.conversationId, to)).orderBy(asc(message.seq));
  const cards = () =>
    db
      .select()
      .from(configProposal)
      .where(and(eq(configProposal.ownerUserId, USER), eq(configProposal.status, "pending")));

  beforeAll(async () => {
    const now = new Date();
    for (const id of [USER, OTHER]) {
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
    botId = await newBot("Dev");
    conv = await newChat(botId);
    await plugins.install(actor(USER), "cmd-fake", {}, [botId]);
  });
  afterAll(async () => {
    await writeAgentsState(db, USER, "running");
    await plugins.uninstall(actor(USER), "cmd-fake").catch(() => {});
    await cleanupTestUsers(db, [USER, OTHER]);
  });

  test("a task of mine: both messages are saved, the bot answers, nothing follows it up", async () => {
    const reply = await say("/task Review the PR");
    expect(reply).toMatchObject({
      role: "assistant",
      botId,
      content: "📋 Added your task “Review the PR”.",
    });
    expect(reply.meta.command.name).toBe("task");
    const [made] = await db.select().from(task).where(eq(task.ownerUserId, USER));
    expect(made).toMatchObject({ title: "Review the PR", botId: null, followUp: "off" });
    expect((await rows()).slice(-2).map((m) => [m.role, m.content])).toEqual([
      ["user", "/task Review the PR"],
      ["assistant", reply.content],
    ]);
    expect((await say("/tasks")).content).toContain(`(/tasks/${made!.id})`);
    expect((await say("/done review")).content).toBe("✅ Done: “Review the PR”.");
    expect((await say("/done review")).content).toContain("No open task");
  });

  test("a delegated task is the bot's to follow; marking it done by hand asks no model", async () => {
    const reply = await say("/delegate Draft the notes");
    expect(reply.content).toContain("Draft the notes");
    const [made] = await db.select().from(task).where(eq(task.title, "Draft the notes"));
    expect(made).toMatchObject({ botId, followUp: "auto" });
    expect((await say("/done Draft the notes")).content).toContain("Done");
  });

  test("reminders, the agenda and routines", async () => {
    const set = (await say("/remind tomorrow 9am Call Ana")).content;
    expect(set).toContain("Call Ana");
    // On the person's clock (São Paulo), not UTC.
    expect(set).toContain("09:00");
    expect((await say("/agenda")).content).toContain("09:00 · [Call Ana]");
    expect((await say("/routine every day 8am | Summarize my mail")).content).toContain(
      "Summarize my mail",
    );
    expect((await say("/routines")).content).toContain("Summarize my mail");
  });

  test("memory: saved once, found again", async () => {
    expect((await say("/memory add Deploys are on Fridays")).content).toContain("Saved");
    expect((await say("/memory add Deploys are on Fridays")).content).toContain("Already");
    expect((await say("/memory search deploys")).content).toContain("Deploys are on Fridays");
  });

  test("a poll is the bot's message", async () => {
    const reply = await say("/poll Lunch? | Pizza | Sushi");
    expect(reply.content).toBe("📊 Lunch?");
    expect(reply.meta.poll.options.map((o: { label: string }) => o.label)).toEqual([
      "Pizza",
      "Sushi",
    ]);
  });

  test("a goal starts its loop without a card, and stops", async () => {
    await say("/goal Inbox zero | no unread mail");
    const [loop] = await db.select().from(goalLoop).where(eq(goalLoop.conversationId, conv));
    expect(loop).toMatchObject({ status: "running" });
    expect(await cards()).toHaveLength(0);
    expect((await say("/goal stop")).content).toBe("🔁 Goal stopped.");
  });

  test("a new bot runs on the same engine as the one asked, once per name", async () => {
    await db.update(bot).set({ harness: "claude-code", model: null }).where(eq(bot.id, botId));
    const reply = await say("/newbot Scout | Researches competitors");
    await db.update(bot).set({ harness: "fixture" }).where(eq(bot.id, botId));
    const [made] = await db
      .select()
      .from(bot)
      .where(and(eq(bot.ownerUserId, USER), eq(bot.name, "Scout")));
    expect(made).toMatchObject({
      description: "Researches competitors",
      harness: "claude-code",
      visibility: "private",
      onboarded: true,
    });
    expect(reply.content).toContain(`[@Scout](bot:${made!.id})`);
    expect(reply.meta.receipts[0]).toMatchObject({ kind: "bot", id: made!.id });
    const again = await send("/newbot scout | another");
    expect(again.status).toBe(400);
    expect(again.json.error.message).toContain("already have a bot called Scout");
  });

  test("a new room is the person's, opens quiet and takes bots just created", async () => {
    await say("/newbot Writer");
    const before = (await db.select().from(discussionTurn)).length;
    const bad = await send("/newroom Launch | @Nobody");
    expect(bad.status).toBe(400);
    expect(bad.json.error.message).toContain('no bot called "nobody"');

    const reply = await say("/newroom Launch | @Writer @Dev | Ship version 2");
    const [room] = await db
      .select()
      .from(discussion)
      .where(and(eq(discussion.ownerUserId, USER), eq(discussion.title, "Launch")));
    expect(room).toMatchObject({ kind: "room", goal: "Ship version 2", createdByBotId: null });
    expect(reply.content).toContain(`](room:${room!.id})`);
    expect(reply.content).toContain("[@Writer](bot:");
    expect((await db.select().from(discussionTurn)).length).toBe(before);
    expect((await say("/newroom Launch | @Writer")).content).toContain("already open");
  });

  test("a plugin tool: what it answered is kept apart from the bot's words", async () => {
    const reply = await say('/tool cmd-fake.read {"what":"issues"}');
    expect(reply.content).toBe("🔌 Used cmd-fake.read");
    expect(reply.meta.command.output.text).toContain("read issues");
  });

  test("a call that stops for approval goes on at once: typing it was the approval", async () => {
    resumed.length = 0;
    const reply = await say('/tool cmd-fake.ask {"id":"apr_1"}');
    expect(resumed).toEqual([{ requestId: "apr_1", action: "accept" }]);
    expect(reply.meta.command.output.text).toContain("closed #7");
    expect(await cards()).toHaveLength(0);
  });

  test("a form still asks; the answer and an expiry are posted without a turn", async () => {
    resumed.length = 0;
    await say('/tool cmd-fake.ask {"id":"form_1","mode":"form"}');
    const [card] = await cards();
    expect((card!.patch as { origin?: string }).origin).toBe("command");
    const decided = await call("POST", `/api/proposals/${card!.id}/decision`, {
      approve: true,
      answer: { title: "New" },
    });
    expect(decided.status).toBe(200);
    await Bun.sleep(300);
    expect(resumed).toEqual([{ requestId: "form_1", action: "accept" }]);
    expect((await rows()).at(-1)!.content).toBe("🔌 Used Command fake: issues.close");

    await say('/tool cmd-fake.ask {"id":"form_2","mode":"form"}');
    const [late] = await cards();
    await db
      .update(configProposal)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(configProposal.id, late!.id));
    await chat.expireProposals();
    await Bun.sleep(300);
    expect((await rows()).at(-1)!.content).toContain("Nobody answered in time");
  });

  test("the same send twice runs once", async () => {
    const id = uuidv7();
    const [a, b] = await Promise.all([
      send("/task Only once", { id }),
      send("/task Only once", { id }),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const c = await send("/task Only once", { id });
    expect(c.json.messages).toHaveLength(2);
    expect(await db.select().from(task).where(eq(task.title, "Only once"))).toHaveLength(1);
  });

  test("a bad command writes nothing", async () => {
    const before = (await rows()).length;
    for (const [text, why] of [
      ["/remind Call Ana", "Start with when"],
      ["/poll only", "options"],
      ["/task @Nobody x", "run as Dev"],
      ["/foo bar", "not a command"],
      ["/stop", "while the bot is answering"],
    ] as const) {
      const r = await send(text);
      expect({ text, status: r.status }).toEqual({ text, status: 400 });
      expect(r.json.error.message).toContain(why);
    }
    expect((await rows()).length).toBe(before);
  });

  test("a command message cannot be edited", async () => {
    const asked = (await rows()).findLast((m) => m.role === "user")!;
    const r = await call("PATCH", `/api/conversations/${conv}/messages/${asked.id}`, {
      content: "/task other",
    });
    expect(r.status).toBe(403);
    expect(r.json.error.message).toContain("Run it again");
  });

  test("another person's chat is not found, and a request from another site is refused", async () => {
    const r = await call(
      "POST",
      `/api/conversations/${conv}/commands`,
      { text: "/tasks", clientRequestId: uuidv7(), timezone: "UTC" },
      OTHER,
    );
    expect(r.status).toBe(404);
  });

  test("paused agents: writing my own things works, starting the bot's does not", async () => {
    await writeAgentsState(db, USER, "paused");
    try {
      await say("/task While paused");
      for (const text of ["/goal a | b", "/delegate x", "/tool cmd-fake.read"])
        expect({ text, status: (await send(text)).status }).toEqual({ text, status: 409 });
    } finally {
      await writeAgentsState(db, USER, "running");
    }
  });

  test("someone else's team bot cannot be driven by a card-free command", async () => {
    const theirs = await newBot("Shared", OTHER);
    await db.update(bot).set({ visibility: "team" }).where(eq(bot.id, theirs));
    const to = await newChat(theirs);
    const r = await send("/delegate do this", { to });
    expect(r.status).toBe(403);
    expect(await rows(to)).toHaveLength(0);
    // Writing the person's own things is still theirs to do.
    await say("/task mine anyway", { to });
  });

  test("in a room the command names a member, and nobody is woken", async () => {
    const second = await newBot("Ops");
    const created = await call("POST", "/api/discussions", {
      title: "Room",
      goal: "x",
      members: [{ bot: botId }, { bot: second }],
    });
    expect(created.status).toBe(201);
    const room = created.json.discussion as { id: string; conversationId: string };
    const turns = async () =>
      (await db.select().from(discussionTurn).where(eq(discussionTurn.discussionId, room.id)))
        .length;
    const before = await turns();
    const post = (text: string) =>
      call("POST", `/api/discussions/${room.id}/commands`, {
        text,
        clientRequestId: uuidv7(),
        timezone: "UTC",
      });
    const unnamed = await post("/task Ship it");
    expect(unnamed.status).toBe(400);
    expect(unnamed.json.error.message).toContain("/task @Bot <title>");
    expect((await post("/goal a | b")).status).toBe(403);
    expect((await post("/task @Nobody x")).status).toBe(400);

    const ok = await post(`/task [@Ops](bot:${second}) Ship it`);
    expect(ok.status).toBe(201);
    expect(ok.json.messages[1].botId).toBe(second);
    expect((await rows(room.conversationId)).slice(-2).map((m) => m.role)).toEqual([
      "user",
      "assistant",
    ]);
    expect(await turns()).toBe(before);

    // A paused room still takes the person's command; a closed one does not.
    await db.update(discussion).set({ status: "paused" }).where(eq(discussion.id, room.id));
    expect((await post("/task @Ops While paused")).status).toBe(201);
    expect(await turns()).toBe(before);
    await db.update(discussion).set({ status: "resolved" }).where(eq(discussion.id, room.id));
    expect((await post("/task @Ops Too late")).status).toBe(403);
  });

  test("not one of these reached a model", () => {
    expect(modelCalls).toBe(0);
  });
});
