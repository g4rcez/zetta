import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, conversation, message } from "@zetta/db/schema/chat";
import { auditEvent, messageFeedback, routine, routineRun } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { skillReview } from "@zetta/db/schema/skills";
import { task } from "@zetta/db/schema/tasks";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { createLoopStore } from "../chat/loops";
import { createChatService } from "../chat/service";
import { createDiscussionStore } from "../discussions/store";
import { createIdentityAccess } from "../identity/access";
import { createSkillReview } from "../memory/skill-review";
import { createSkills } from "../skills/service";
import { createTaskStore } from "../tasks/store";
import { activityZone, createBotQuality, lastDays } from "./service";
import { events } from "../events/bus";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`bq-a-${uuidv7()}`, `bq-b-${uuidv7()}`];
const [A, B] = ids as [string, string];

suite("bot quality: ratings, numbers, saved tests and version history", () => {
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
  let reply = "Here is the answer.";
  const asked: string[] = [];
  const fakeRun = Object.assign(
    async (t: { prompt: string }) => {
      asked.push(t.prompt);
      return { text: reply, stopped: false };
    },
    {
      stream: async function* (t: { prompt: string }) {
        asked.push(t.prompt);
        yield reply;
      },
    },
  );
  const tasks = createTaskStore(db);
  const discussions = createDiscussionStore(db, undefined, createLoopStore(db));
  const reviewCli: string[] = [];
  const skills = createSkills(db);
  const review = createSkillReview(db, skills, {
    cli: async (i) => {
      reviewCli.push(i.prompt);
      return '{"action":"none"}';
    },
  });
  let app: ReturnType<typeof createApp>;
  let svc: ReturnType<typeof createChatService>;
  let quality: ReturnType<typeof createBotQuality>;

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

  beforeAll(async () => {
    svc = createChatService(
      db,
      fakeRun as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { tasks, discussions },
    );
    quality = createBotQuality(db, { chat: svc, skillReview: review });
    app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      chat: { access, chat: svc },
      botQuality: { access, quality },
      webOrigin: "http://web.test",
      desktopOrigins: [],
      drain: () => {},
    });
    const now = new Date();
    await db.insert(user).values(
      ids.map((id) => ({
        id,
        name: id,
        email: `${id}@t.test`,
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
  });
  afterAll(async () => {
    await cleanupTestUsers(db, ids);
  });

  /** A bot (through the API, so it has a first revision) on the scripted engine, with a chat that holds one answer. */
  async function botWithAnswer(owner: string, over: Record<string, unknown> = {}) {
    const made = (await call(owner, "POST", "/api/bots", { name: `Q ${uuidv7().slice(-6)}` })).json
      .bot as { id: string; version: number };
    const done = (
      await call(owner, "PATCH", `/api/bots/${made.id}`, {
        expectedVersion: made.version,
        patch: { harness: "codex", instructions: "Be brief.", ...over },
      })
    ).json.bot as { id: string; version: number };
    const [conv] = await db
      .insert(conversation)
      .values({ ownerUserId: owner, botId: done.id, title: "t" } as never)
      .returning();
    const [user1] = await db
      .insert(message)
      .values({
        conversationId: conv!.id,
        ownerUserId: owner,
        seq: 1,
        role: "user",
        content: "Summarise the report",
        status: "complete",
      } as never)
      .returning();
    const [answer] = await db
      .insert(message)
      .values({
        conversationId: conv!.id,
        ownerUserId: owner,
        seq: 2,
        role: "assistant",
        content: "Done: three points.",
        status: "complete",
        botId: done.id,
        botVersion: done.version,
      } as never)
      .returning();
    return { bot: done, conv: conv!, userMsg: user1!, answer: answer! };
  }

  test("a person rates an answer; a new rating replaces the old one and only a thumb down keeps its reason", async () => {
    const { answer, conv } = await botWithAnswer(A);
    const heard: string[] = [];
    const off = events.subscribe(A, (topic) => heard.push(topic));
    const up = await call(A, "PUT", `/api/messages/${answer.id}/feedback`, {
      rating: "up",
      reason: "ignored for a thumb up",
    });
    await Bun.sleep(200);
    off();
    expect(heard).toContain(`feedback:${conv.id}`);
    expect(up.json.feedback).toEqual({ messageId: answer.id, rating: "up", reason: "" });
    const down = await call(A, "PUT", `/api/messages/${answer.id}/feedback`, {
      rating: "down",
      reason: "Too long",
    });
    expect(down.json.feedback).toMatchObject({ rating: "down", reason: "Too long" });
    expect(
      await db.select().from(messageFeedback).where(eq(messageFeedback.messageId, answer.id)),
    ).toHaveLength(1);
    expect(
      (await call(A, "GET", `/api/conversations/${conv.id}/feedback`)).json.feedback[answer.id],
    ).toEqual({ rating: "down", reason: "Too long" });
    expect((await call(A, "DELETE", `/api/messages/${answer.id}/feedback`)).json).toEqual({
      cleared: true,
    });
    expect((await call(A, "GET", `/api/conversations/${conv.id}/feedback`)).json.feedback).toEqual(
      {},
    );
  });

  test("only the owner's answer of a bot can be rated: not a question, not somebody else's, not a reason that is too long", async () => {
    const { answer, userMsg } = await botWithAnswer(A);
    expect(
      (await call(A, "PUT", `/api/messages/${userMsg.id}/feedback`, { rating: "up" })).status,
    ).toBe(404);
    expect(
      (await call(B, "PUT", `/api/messages/${answer.id}/feedback`, { rating: "up" })).status,
    ).toBe(404);
    expect(
      (
        await call(A, "PUT", `/api/messages/${answer.id}/feedback`, {
          rating: "down",
          reason: "x".repeat(501),
        })
      ).status,
    ).toBe(400);
    expect(
      (await call(A, "PUT", `/api/messages/${answer.id}/feedback`, { rating: "meh" })).status,
    ).toBe(400);
  });

  test("a thumb down on a skill-learning bot queues a review that carries what the person wrote", async () => {
    const { answer, bot: b } = await botWithAnswer(A, {
      harness: "claude-code",
      autoLearn: "auto",
    });
    await call(A, "PUT", `/api/messages/${answer.id}/feedback`, {
      rating: "down",
      reason: "Never answer in bullets",
    });
    await Bun.sleep(150);
    const [row] = await db.select().from(skillReview).where(eq(skillReview.replyId, answer.id));
    expect(row).toMatchObject({
      reason: "downvoted",
      botId: b.id,
      status: "pending",
      detail: "Never answer in bullets",
    });
    expect(await review.tick()).toBeGreaterThanOrEqual(1);
    expect(reviewCli.at(-1)).toContain(
      "MARKED THE LAST ASSISTANT REPLY AS BAD AND WROTE: Never answer in bullets",
    );
    // A thumb up, or a bot with autolearn off, queues nothing.
    const off = await botWithAnswer(A, { harness: "claude-code", autoLearn: "off" });
    await call(A, "PUT", `/api/messages/${off.answer.id}/feedback`, { rating: "down" });
    await Bun.sleep(100);
    expect(
      await db.select().from(skillReview).where(eq(skillReview.replyId, off.answer.id)),
    ).toEqual([]);
  });

  test("the numbers count runs, failures, how long they took and how often the person stepped in", async () => {
    const { bot: b, answer } = await botWithAnswer(A);
    const run = (outcome: "ok" | "failed" | "cancelled", durationMs: number | null) =>
      db
        .insert(auditEvent)
        .values({ ownerUserId: A, kind: "harness_run", outcome, botId: b.id, durationMs } as never);
    for (const d of [1000, 2000, 3000, 4000, 10_000]) await run("ok", d);
    await run("failed", 500);
    await run("cancelled", null);
    await db.insert(message).values({
      conversationId: answer.conversationId,
      ownerUserId: A,
      seq: 9,
      role: "assistant",
      content: "x",
      status: "cancelled",
      botId: b.id,
    } as never);
    await call(A, "PUT", `/api/messages/${answer.id}/feedback`, { rating: "up" });
    const s = (await call(A, "GET", `/api/bots/${b.id}/stats?days=7`)).json.stats;
    expect(s.runs).toEqual({ total: 7, ok: 5, cancelled: 1, failed: 1 });
    expect(s.duration).toMatchObject({ medianMs: 2500, samples: 6 });
    expect(s.duration.p90Ms).toBeGreaterThan(4000);
    expect(s.stepIn.cancelledReplies).toBe(1);
    expect(s.feedback).toEqual({ up: 1, down: 0 });
    expect((await call(A, "GET", `/api/bots/${b.id}/stats?days=30`)).status).toBe(200);
    expect((await call(A, "GET", `/api/bots/${b.id}/stats?days=3`)).status).toBe(400);
    // Another person cannot read them.
    expect((await call(B, "GET", `/api/bots/${b.id}/stats`)).status).toBe(404);
  });

  test("saved tests: add, edit, limit and remove; running them uses the bot as it is now, in chats the person never sees", async () => {
    const { bot: b } = await botWithAnswer(A);
    const add = (title: string) =>
      call(A, "POST", `/api/bots/${b.id}/drive/prompts`, { title, prompt: `Question ${title}` });
    const first = (await add("Greeting")).json.prompt as { id: string };
    expect(
      (
        await call(A, "PATCH", `/api/bots/${b.id}/drive/prompts/${first.id}`, {
          title: "Hello",
          prompt: "Say hello in one line",
        })
      ).json.prompt.title,
    ).toBe("Hello");
    for (let i = 1; i < 10; i++) expect((await add(`T${i}`)).status).toBe(201);
    expect((await add("one too many")).status).toBe(409);
    expect(
      (await call(B, "POST", `/api/bots/${b.id}/drive/prompts`, { title: "x", prompt: "y" }))
        .status,
    ).toBe(404);
    // Remove all but the first so the run is quick.
    const list = (await call(A, "GET", `/api/bots/${b.id}/drive`)).json;
    expect(list.promptLimit).toBe(10);
    const paged = await expectPage<{ id: string }>(
      (path) =>
        app.handle(new Request(`http://localhost${path}`, { headers: { "x-test-user": A } })),
      `/api/bots/${b.id}/drive`,
    );
    expect(paged.map((p) => p.id)).toEqual(list.items.map((p: { id: string }) => p.id));
    expect(paged).toHaveLength(10);
    for (const p of list.items.slice(1))
      await call(A, "DELETE", `/api/bots/${b.id}/drive/prompts/${p.id}`);

    reply = "Hello there!";
    asked.length = 0;
    const started = await call(A, "POST", `/api/bots/${b.id}/drive/run`, {});
    expect(started.status).toBe(202);
    expect(started.json).toMatchObject({ started: 1, botVersion: b.version });
    // While it runs, a second run is refused.
    expect((await call(A, "POST", `/api/bots/${b.id}/drive/run`, {})).status).toBe(409);
    let done: any;
    for (let i = 0; i < 100; i++) {
      done = (await call(A, "GET", `/api/bots/${b.id}/drive`)).json.items[0].runs[0];
      if (done && done.status !== "running") break;
      await Bun.sleep(50);
    }
    expect(done).toMatchObject({ status: "done", botVersion: b.version, answer: "Hello there!" });
    expect(asked.join("\n")).toContain("Say hello in one line");
    // The chat of a test is in no list and in no search.
    const chats = (await call(A, "GET", `/api/conversations?botId=${b.id}`)).json.items as {
      id: string;
    }[];
    expect(chats.some((c) => c.id === done.conversationId)).toBe(false);

    // After a change to the bot, running again records the new version next to the old one.
    const bumped = (
      await call(A, "PATCH", `/api/bots/${b.id}`, {
        expectedVersion: b.version,
        patch: { instructions: "Be warm." },
      })
    ).json.bot;
    reply = "Hello, friend!";
    expect(
      (await call(A, "POST", `/api/bots/${b.id}/drive/run`, { promptId: first.id })).json
        .botVersion,
    ).toBe(bumped.version);
    let runs: any[] = [];
    for (let i = 0; i < 100; i++) {
      runs = (await call(A, "GET", `/api/bots/${b.id}/drive`)).json.items[0].runs;
      if (runs.length === 2 && runs[0].status !== "running") break;
      await Bun.sleep(50);
    }
    expect(runs.map((r) => [r.botVersion, r.answer])).toEqual([
      [bumped.version, "Hello, friend!"],
      [b.version, "Hello there!"],
    ]);
  });

  test("a bot with no engine that writes answers has nothing to compare", async () => {
    const { bot: b } = await botWithAnswer(A, { harness: "fixture" });
    await call(A, "POST", `/api/bots/${b.id}/drive/prompts`, { title: "x", prompt: "y" });
    expect((await call(A, "POST", `/api/bots/${b.id}/drive/run`, {})).status).toBe(400);
  });

  test("the chat memory settings are part of a version: History lists them and a restore brings them back", async () => {
    const made = (await call(A, "POST", "/api/bots", { name: `Memory ${Date.now().toString(36)}` }))
      .json.bot as { id: string; version: number };
    const tuned = (
      await call(A, "PATCH", `/api/bots/${made.id}`, {
        expectedVersion: made.version,
        patch: {
          contextBytes: 50_000,
          summaryMode: "bot",
          summaryMaxChars: 4000,
          summaryGapBytes: 9000,
          chatSearchLimit: 3,
        },
      })
    ).json.bot;
    const reset = (
      await call(A, "PATCH", `/api/bots/${made.id}`, {
        expectedVersion: tuned.version,
        patch: {
          contextBytes: null,
          summaryMode: "off",
          summaryMaxChars: null,
          summaryGapBytes: null,
          chatSearchLimit: null,
        },
      })
    ).json.bot;
    const hist = (await call(A, "GET", `/api/bots/${made.id}/revisions`)).json;
    expect(hist.items[0].changed).toEqual(
      expect.arrayContaining([
        "contextBytes",
        "summaryMode",
        "summaryMaxChars",
        "summaryGapBytes",
        "chatSearchLimit",
      ]),
    );
    const back = await call(A, "POST", `/api/bots/${made.id}/revisions/${tuned.version}/restore`, {
      expectedVersion: reset.version,
    });
    expect(back.status).toBe(200);
    const after = (
      (await call(A, "GET", `/api/bots?ids=${made.id}`)).json.items as Record<string, unknown>[]
    ).find((x) => x.id === made.id)!;
    expect(after).toMatchObject({
      contextBytes: 50_000,
      summaryMode: "bot",
      summaryMaxChars: 4000,
      summaryGapBytes: 9000,
      chatSearchLimit: 3,
    });
  });

  test("version history lists what changed, restores an old version as a new one, and refuses what it cannot", async () => {
    const { bot: b } = await botWithAnswer(A, { instructions: "Version one text." });
    const v2 = (
      await call(A, "PATCH", `/api/bots/${b.id}`, {
        expectedVersion: b.version,
        patch: { instructions: "Version two text.", autoLearn: "suggest" },
      })
    ).json.bot;
    const hist = (await call(A, "GET", `/api/bots/${b.id}/revisions`)).json;
    expect(hist.items[0]).toMatchObject({ version: v2.version, current: true });
    expect(hist.items[0].changed).toEqual(expect.arrayContaining(["instructions", "autoLearn"]));
    expect(hist.items[0].config.autoLearn).toBe("suggest");
    // A page at a time, and a version at the end of a page is still compared with the one before it.
    const paged = await expectPage<{ version: number }>(
      (path) =>
        app.handle(new Request(`http://localhost${path}`, { headers: { "x-test-user": A } })),
      `/api/bots/${b.id}/revisions`,
    );
    expect(paged).toEqual(hist.items);
    expect(paged.length).toBeGreaterThanOrEqual(2);

    const back = await call(A, "POST", `/api/bots/${b.id}/revisions/${b.version}/restore`, {
      expectedVersion: v2.version,
    });
    expect(back.status).toBe(200);
    expect(back.json.version).toBe(v2.version + 1);
    const after = (
      (await call(A, "GET", `/api/bots?ids=${b.id}`)).json.items as {
        id: string;
        instructions: string;
        version: number;
      }[]
    ).find((x) => x.id === b.id)!;
    expect(after.instructions).toBe("Version one text.");
    expect(after.version).toBe(v2.version + 1);
    // History is never rewound: the restore is a version of its own.
    const hist2 = (await call(A, "GET", `/api/bots/${b.id}/revisions`)).json;
    expect(hist2.items.map((r: { version: number }) => r.version)).toContain(v2.version);
    expect(hist2.items[0].version).toBe(v2.version + 1);

    expect(
      (
        await call(A, "POST", `/api/bots/${b.id}/revisions/${v2.version + 1}/restore`, {
          expectedVersion: v2.version + 1,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(A, "POST", `/api/bots/${b.id}/revisions/99/restore`, {
          expectedVersion: v2.version + 1,
        })
      ).status,
    ).toBe(404);
    expect((await call(B, "GET", `/api/bots/${b.id}/revisions`)).status).toBe(404);
    expect(
      (
        await call(B, "POST", `/api/bots/${b.id}/revisions/${b.version}/restore`, {
          expectedVersion: 1,
        })
      ).status,
    ).toBe(404);
  });

  test("the activity of a bot counts routines, calls, messages and top-level tasks, with a zero-filled series of 30 days", async () => {
    const { bot: b } = await botWithAnswer(A);
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
    const audit = (kind: "harness_run" | "tool_call", at: Date, tokens = {}) =>
      db.insert(auditEvent).values({
        ownerUserId: A,
        kind,
        outcome: "ok",
        botId: b.id,
        createdAt: at,
        ...tokens,
      } as never);
    await audit("harness_run", new Date(), {
      inputTokens: 100,
      cacheReadTokens: 50,
      cacheWriteTokens: 7,
      outputTokens: 25,
    });
    await audit("harness_run", new Date(), { inputTokens: 10, outputTokens: 5 });
    await audit("harness_run", daysAgo(3));
    await audit("harness_run", daysAgo(40)); // outside the window: only in the all-time count
    await audit("tool_call", new Date());
    await audit("tool_call", daysAgo(2));
    await audit("tool_call", daysAgo(45));
    const mkRoutine = async (over: Record<string, unknown>) =>
      (
        await db
          .insert(routine)
          .values({ ownerUserId: A, botId: b.id, title: "r", prompt: "p", ...over } as never)
          .returning()
      )[0]!;
    const active = await mkRoutine({ paused: false });
    await mkRoutine({ paused: true });
    await mkRoutine({ paused: false, archived: true });
    const run = (status: string, at: Date) =>
      db.insert(routineRun).values({
        routineId: active.id,
        ownerUserId: A,
        status,
        output: "",
        startedAt: at,
      } as never);
    await run("succeeded", new Date());
    await run("failed", daysAgo(1));
    await run("succeeded", daysAgo(40));
    const mkTask = async (over: Record<string, unknown>) =>
      (
        await db
          .insert(task)
          .values({ ownerUserId: A, botId: b.id, title: "t", ...over } as never)
          .returning()
      )[0]!;
    const open = await mkTask({ status: "backlog" });
    await mkTask({ status: "blocked" });
    await mkTask({ status: "done" });
    await mkTask({ status: "in_progress", parentTaskId: open.id }); // a subtask is not counted

    const a = (await call(A, "GET", `/api/bots/${b.id}/activity?tz=UTC`)).json.activity;
    expect(a.timezone).toBe("UTC");
    expect(a.days).toEqual(lastDays("UTC", 30));
    expect(a.routines).toEqual({ active: 1, paused: 1, runs: 2, failed: 1 });
    expect(a.calls).toEqual({
      last30: 3,
      allTime: 4,
      toolCalls: 2,
    });
    // Tokens of the last 30 days, over the two calls that reported them (the third, an engine without usage, is left out).
    expect(a.tokens).toEqual({
      input: 110,
      cacheRead: 50,
      cacheWrite: 7,
      output: 30,
      total: 197,
      reportedCalls: 2,
    });
    // botWithAnswer holds one user message and one answer.
    expect(a.messages).toEqual({ sent: 1, received: 1 });
    expect(a.tasks).toEqual({ open: 2, blocked: 1, done: 1, total: 3 });
    for (const s of Object.values(a.series) as number[][]) expect(s).toHaveLength(30);
    expect(a.series.calls.reduce((x: number, y: number) => x + y, 0)).toBe(a.calls.last30);
    expect(a.series.calls.at(-1)).toBe(2);
    expect(a.series.messages.reduce((x: number, y: number) => x + y, 0)).toBe(a.messages.sent);
    expect(a.series.routineRuns.reduce((x: number, y: number) => x + y, 0)).toBe(2);
    expect(a.series.routineRuns.at(-1)).toBe(1);
    expect(a.series.routineRuns.at(-2)).toBe(1);
    // Days with nothing are zeros, not gaps.
    expect(a.series.calls.filter((n: number) => n === 0).length).toBeGreaterThan(20);
  });

  test("the activity falls back to UTC for a time zone it does not know, and keeps a real one", async () => {
    const { bot: b } = await botWithAnswer(A);
    const bad = (
      await call(
        A,
        "GET",
        `/api/bots/${b.id}/activity?tz=${encodeURIComponent("x'; drop table bot;--")}`,
      )
    ).json;
    expect(bad.activity.timezone).toBe("UTC");
    const sp = (await call(A, "GET", `/api/bots/${b.id}/activity?tz=America%2FSao_Paulo`)).json;
    expect(sp.activity.timezone).toBe("America/Sao_Paulo");
    expect(sp.activity.days).toHaveLength(30);
    const none = (await call(A, "GET", `/api/bots/${b.id}/activity`)).json;
    expect(none.activity.timezone).toBe("UTC");
    expect(await db.select().from(bot).where(eq(bot.id, b.id))).toHaveLength(1);
  });

  test("the numbers and history of a bot that is not yours are not found", async () => {
    const { bot: b } = await botWithAnswer(A);
    for (const path of [
      `/api/bots/${b.id}/drive`,
      `/api/bots/${b.id}/stats`,
      `/api/bots/${b.id}/activity`,
      `/api/bots/${b.id}/revisions`,
    ])
      expect((await call(B, "GET", path)).status).toBe(404);
    expect(await db.select().from(bot).where(eq(bot.id, b.id))).toHaveLength(1);
  });
});

test("the activity days are calendar days in the person's zone, with no repeat or skip at a DST change", () => {
  expect(lastDays("America/New_York", 3, new Date("2026-11-02T12:00:00Z"))).toEqual([
    "2026-10-31",
    "2026-11-01",
    "2026-11-02",
  ]);
  // 01:00 UTC is still the evening before in São Paulo (UTC-3).
  expect(lastDays("America/Sao_Paulo", 2, new Date("2026-11-02T01:00:00Z"))).toEqual([
    "2026-10-31",
    "2026-11-01",
  ]);
  expect(lastDays("UTC", 30)).toHaveLength(30);
  expect(activityZone(undefined)).toBe("UTC");
  expect(activityZone("Not/AZone")).toBe("UTC");
  expect(activityZone("Europe/Lisbon")).toBe("Europe/Lisbon");
});
