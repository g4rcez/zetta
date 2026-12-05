import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import {
  attentionItem,
  auditEvent,
  routine,
  routineRun,
  snapshot,
  workflow,
  workflowRun,
} from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { createChatService } from "../chat/service";
import { createMemory } from "../memory/service";
import { createIdentityAccess } from "../identity/access";
import { agentsPaused, writeAgentsState } from "../preferences/agents-state";
import { createFeaturesService } from "./service";
import { nextDailyRun } from "./schedule";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`feat-a-${uuidv7()}`, `feat-b-${uuidv7()}`];
const [A, B] = ids as [string, string];

describe("schedule", () => {
  test("daily run honours timezone and DST", () => {
    // 2026-03-08 US spring-forward: 09:00 New York is 13:00Z after the change, 14:00Z before.
    expect(
      nextDailyRun(new Date("2026-03-07T12:00:00Z"), "America/New_York", "09:00").toISOString(),
    ).toBe("2026-03-07T14:00:00.000Z");
    expect(
      nextDailyRun(new Date("2026-03-07T15:00:00Z"), "America/New_York", "09:00").toISOString(),
    ).toBe("2026-03-08T13:00:00.000Z");
  });
});

suite("features against compose postgres", () => {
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
  const features = createFeaturesService(db);
  const memory = createMemory(db);
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: {
      access,
      chat: createChatService(
        db,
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
        undefined,
        { memory },
      ),
    },
    features: { access, features },
    memory: { access, memory },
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
  beforeAll(async () => {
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
  const newBot = async (as: string, name = "Helper", ready = true) => {
    const b = (await call(as, "POST", "/api/bots", { name })).json.bot as {
      id: string;
      version: number;
    };
    if (ready) await db.$client.query("update bot set onboarded = true where id = $1", [b.id]);
    return b;
  };
  const chat = async (as: string, botId: string, content: string) => {
    const c = (await call(as, "POST", "/api/conversations", { botId })).json.conversation
      .id as string;
    const r = await call(as, "POST", `/api/conversations/${c}/messages`, { content });
    return { c, reply: r.json.assistant?.content as string, status: r.status, r };
  };

  test("memory persists per user and never leaks through a shared bot", async () => {
    const bot = await newBot(A);
    await chat(A, bot.id, "remember that my favourite colour is teal");
    expect((await chat(A, bot.id, "what colour?")).reply).toContain("favourite colour is teal");
    expect((await chat(B, bot.id, "what colour?")).reply).not.toContain("teal");
    expect((await call(B, "GET", "/api/memory")).json.items).toHaveLength(0);
  });

  test("hooks add context, redact, and stop; only the bot owner configures them", async () => {
    const bot = await newBot(A);
    const add = (b: object) => call(A, "POST", `/api/bots/${bot.id}/hooks`, b);
    await add({ kind: "add_context", value: "CTX-MARK" });
    await add({ kind: "redact", pattern: "\\d{4}-\\d{4}", value: "[card]" });
    const r = await chat(A, bot.id, "my card 1234-5678 ok");
    expect(r.reply).toContain("CTX-MARK");
    expect(r.reply).toContain("[card]");
    expect(r.reply).not.toContain("1234-5678");
    await add({ kind: "stop", pattern: "forbidden", value: "Stopped by policy." });
    expect((await chat(A, bot.id, "this is forbidden")).reply).toBe("Stopped by policy.");
    expect(
      (await call(B, "POST", `/api/bots/${bot.id}/hooks`, { kind: "stop", pattern: "x" })).status,
    ).toBe(404);
  });

  test("hooks read one at a time and reordered as a whole keep every hook", async () => {
    const bot = await newBot(A);
    const path = `/api/bots/${bot.id}/hooks`;
    for (const value of ["one", "two", "three"])
      await call(A, "POST", path, { kind: "add_context", value });
    const get = (p: string) =>
      app.handle(new Request(`http://localhost${p}`, { headers: { "x-test-user": A } }));
    const read = () => expectPage<{ id: string; value: string; position: number }>(get, path);
    // `expectPage` walks the list one hook at a time and compares it with the whole.
    const before = await read();
    expect(before).toHaveLength(3);
    expect(before[0]).not.toHaveProperty("cursorKey");
    // What the screen does on "move down": every position written again, in the new order.
    const order = [before[1]!, before[0]!, before[2]!];
    for (const [position, h] of order.entries())
      await call(A, "PATCH", `/api/hooks/${h.id}`, { position });
    expect((await read()).map((h) => h.value)).toEqual(order.map((h) => h.value));
  });

  test("the card list can keep decisions or updates, only the live ones, and page backwards", async () => {
    const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);
    const mk = async (
      title: string,
      kind: (typeof attentionItem.$inferInsert)["kind"],
      minutesAgo: number,
      status: "open" | "resolved" = "open",
    ) =>
      db.insert(attentionItem).values({
        ownerUserId: A,
        title,
        kind,
        status,
        updatedAt: at(minutesAgo),
      });
    await mk("Idle room 1", "room_idle", 1);
    await mk("Idle room 2", "room_idle", 2);
    await mk("Idle room 3", "room_idle", 3, "resolved");
    await mk("Loop paused", "loop_paused", 4);
    const titles = async (query: string) =>
      ((await call(A, "GET", `/api/attention${query}`)).json.items as { title: string }[]).map(
        (i) => i.title,
      );
    expect(await titles("?category=fyi&state=live")).toEqual(["Idle room 1", "Idle room 2"]);
    expect(await titles("?category=decision&state=live")).toEqual(["Loop paused"]);
    expect(await titles("?category=fyi")).toContain("Idle room 3");
    // Paging: one card, then what is older than it.
    const first = (await call(A, "GET", "/api/attention?category=fyi&state=live&limit=1")).json;
    expect(first.items.map((i: { title: string }) => i.title)).toEqual(["Idle room 1"]);
    expect(await titles(`?category=fyi&state=live&cursor=${first.nextCursor}`)).toEqual([
      "Idle room 2",
    ]);
    expect((await call(A, "GET", "/api/attention?category=nope")).status).toBe(400);
  });

  test("activity, cards, routines, runs, workflows and snapshots are paged, equal instants included", async () => {
    const bot = await newBot(A, "Pager");
    const get = (p: string) =>
      app.handle(new Request(`http://localhost${p}`, { headers: { "x-test-user": A } }));
    // Five rows of each kind share one instant, so only the id can separate them.
    const at = new Date("2026-01-01T00:00:00Z");
    const five = Array.from({ length: 5 }, (_, i) => i);
    await db.insert(auditEvent).values(
      five.map(() => ({
        ownerUserId: A,
        kind: "decision" as const,
        outcome: "ok" as const,
        createdAt: at,
      })),
    );
    await db.insert(attentionItem).values(
      five.map((i) => ({
        ownerUserId: A,
        title: `same instant ${i}`,
        kind: "manual" as const,
        updatedAt: at,
        createdAt: at,
      })),
    );
    const routines = await db
      .insert(routine)
      .values(
        five.map((i) => ({
          ownerUserId: A,
          botId: bot.id,
          title: `Paged ${i}`,
          prompt: "x",
          timezone: "UTC",
          everyMinutes: 60,
          createdAt: at,
          status: i === 0 ? ("failed" as const) : ("paused" as const),
          lastRunAt: i === 4 ? at : null,
        })),
      )
      .returning({ id: routine.id });
    const rid = routines[0]!.id;
    await db.insert(routineRun).values(
      five.map((i) => ({
        ownerUserId: A,
        routineId: rid,
        occurrenceKey: `paged-${i}`,
        status: "succeeded" as const,
        trigger: "manual" as const,
        output: "",
        startedAt: at,
      })),
    );
    const [flow] = await db
      .insert(workflow)
      .values(
        five.map((i) => ({
          ownerUserId: A,
          name: `Paged ${i}`,
          graph: { start: "e", nodes: { e: { type: "end" } } },
          createdAt: at,
        })),
      )
      .returning({ id: workflow.id });
    await db.insert(workflowRun).values(
      five.map(() => ({
        ownerUserId: A,
        workflowId: flow!.id,
        workflowVersion: 1,
        status: "succeeded" as const,
        trace: [],
        createdAt: at,
      })),
    );
    await db.insert(snapshot).values(
      five.map((i) => ({
        ownerUserId: A,
        title: `Paged ${i}`,
        botName: "Pager",
        content: [],
        contentHash: "0".repeat(64),
        createdAt: at,
      })),
    );
    const ids = async (path: string) => {
      const items = await expectPage<{ id: string }>(get, path);
      const found = items.map((x) => x.id);
      expect(new Set(found).size).toBe(found.length);
      return items;
    };
    expect((await ids("/api/activity?kind=decision")).length).toBe(5);
    expect(await ids("/api/activity?kind=decision")).not.toContainEqual(
      expect.objectContaining({ ownerUserId: A }),
    );
    expect((await ids("/api/attention")).length).toBeGreaterThanOrEqual(5);
    expect((await ids("/api/routines")).length).toBeGreaterThanOrEqual(5);
    expect(await ids(`/api/routines?botId=${bot.id}`)).toHaveLength(5);
    expect(await ids(`/api/routines?botId=${bot.id}&state=attention`)).toHaveLength(1);
    // The latest run first; the ones that never ran last.
    const recent = await ids(`/api/routines?botId=${bot.id}&sort=recent`);
    expect(recent[0]!.id).toBe(routines[4]!.id);
    expect(await ids(`/api/routines/${rid}/runs`)).toHaveLength(5);
    expect((await ids("/api/workflows")).length).toBeGreaterThanOrEqual(5);
    expect(await ids(`/api/workflows/${flow!.id}/runs`)).toHaveLength(5);
    expect((await ids("/api/snapshots")).length).toBeGreaterThanOrEqual(5);

    const one = (await call(A, "GET", `/api/routines/${rid}`)).json.routine;
    expect(one).toMatchObject({ id: rid, title: "Paged 0", conversationId: null });
    expect((await call(B, "GET", `/api/routines/${rid}`)).status).toBe(404);
    expect((await call(A, "GET", "/api/routines/not-a-uuid")).status).toBe(400);
    const total = async (path: string) => (await call(A, "GET", path)).json.summary;
    const counts = await total("/api/routines/summary");
    expect(counts.total).toBe((await ids("/api/routines")).length);
    expect(counts.needsAttention).toBe((await ids("/api/routines?state=attention")).length);
    expect(await total("/api/workflows/summary")).toEqual({
      total: (await ids("/api/workflows")).length,
    });
    expect(await total("/api/snapshots/summary")).toEqual({
      total: (await ids("/api/snapshots")).length,
    });
    // A deleted routine is gone from the list and from the by-id read.
    await call(A, "DELETE", `/api/routines/${rid}`);
    expect((await call(A, "GET", `/api/routines/${rid}`)).status).toBe(404);
  });

  test("routines need a ready bot, run when due, and failures reach attention", async () => {
    const bot = await newBot(A, "Briefer", false);
    const created = await call(A, "POST", "/api/routines", {
      botId: bot.id,
      title: "Morning brief",
      prompt: "brief me",
      timezone: "America/Sao_Paulo",
      everyMinutes: 5,
    });
    expect(created.status).toBe(201);
    const rid = created.json.routine.id as string;
    await db.$client.query("update bot set onboarded = false where id = $1", [bot.id]); // no API path leaves a bot unready; the guard stays
    expect((await call(A, "POST", `/api/routines/${rid}/paused`, { paused: false })).status).toBe(
      409,
    ); // not onboarded
    const c = await chat(A, bot.id, "hello");
    expect(
      (await call(A, "POST", `/api/bots/${bot.id}/onboarding/question`, { conversationId: c.c }))
        .status,
    ).toBe(409); // fixture is not onboarding evidence
    await db.$client.query("update bot set onboarded = true where id = $1", [bot.id]); // stands in for a real harness onboarding
    const on = await call(A, "POST", `/api/routines/${rid}/paused`, { paused: false });
    expect(on.status).toBe(200);
    expect(on.json.routine.nextRunAt).toBeTruthy();
    expect(await features.runDue(new Date())).toBe(0);
    expect(await features.runDue(new Date(Date.now() + 6 * 60_000))).toBe(1);
    const runs = (await call(A, "GET", `/api/routines/${rid}/runs`)).json.items;
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("succeeded");
    expect((await call(B, "GET", `/api/routines/${rid}/runs`)).json.items).toHaveLength(0);
    // An unready bot: the next due occurrence pauses and raises attention instead of running.
    await db.$client.query("update bot set onboarded = false where id = $1", [bot.id]);
    expect(await features.runDue(new Date(Date.now() + 20 * 60_000))).toBe(1);
    const runsAfter = (await call(A, "GET", `/api/routines/${rid}/runs`)).json.items as {
      status: string;
      reasonCode: string;
    }[];
    expect(runsAfter).toHaveLength(2);
    expect(runsAfter[0]).toMatchObject({ status: "blocked", reasonCode: "not_ready" }); // the unready occurrence is recorded, not silently skipped
    const items = (await call(A, "GET", "/api/attention")).json.items as {
      title: string;
      status: string;
      id: string;
    }[];
    const paused = items.find((i) => i.title.includes("paused"))!;
    expect(paused).toBeTruthy();
    expect(
      (await call(B, "POST", `/api/attention/${paused.id}/status`, { status: "resolved" })).status,
    ).toBe(404);
    expect(
      (await call(A, "POST", `/api/attention/${paused.id}/status`, { status: "acknowledged" })).json
        .item.status,
    ).toBe("acknowledged");
  });

  test("paused agents: a due routine waits unmoved, manual and workflow runs answer 409, and it runs once after resume", async () => {
    const bot = await newBot(A, "Sleeper", false);
    const created = await call(A, "POST", "/api/routines", {
      botId: bot.id,
      title: "Pause test",
      prompt: "brief me",
      timezone: "America/Sao_Paulo",
      everyMinutes: 5,
    });
    const rid = created.json.routine.id as string;
    await db.$client.query("update bot set onboarded = true where id = $1", [bot.id]);
    await call(A, "POST", `/api/routines/${rid}/paused`, { paused: false });
    const nextRun = async () =>
      (await db.$client.query("select next_run_at from routine where id = $1", [rid])).rows[0]
        .next_run_at as Date;
    const before = await nextRun();
    const due = new Date(Date.now() + 6 * 60_000);
    await writeAgentsState(db, A, "paused");
    try {
      // Nothing is claimed and nothing moves: the occurrence is still there when the agents come back.
      expect(await features.runDue(due)).toBe(0);
      expect((await call(A, "GET", `/api/routines/${rid}/runs`)).json.items).toHaveLength(0);
      expect((await nextRun()).getTime()).toBe(before.getTime());
      const manual = await call(A, "POST", `/api/routines/${rid}/run`, {
        requestKey: "pause-test-1",
      });
      expect(manual.status).toBe(409);
      expect(manual.json.error?.code ?? manual.json.code).toBe("AGENTS_PAUSED");
      // Another person's agents are not affected.
      expect(await agentsPaused(db, B)).toBe(false);
    } finally {
      await writeAgentsState(db, A, "running");
    }
    expect(await features.runDue(due)).toBe(1);
    const runs = (await call(A, "GET", `/api/routines/${rid}/runs`)).json.items as {
      status: string;
    }[];
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe("succeeded");
  });

  test("workflows branch on conditions, record a trace and reject invalid graphs", async () => {
    const bot = await newBot(A, "Flow");
    const graph = {
      start: "a",
      nodes: {
        a: { type: "prompt", botId: bot.id, template: "step one {{input}}", next: "c" },
        // oxlint-disable-next-line unicorn/no-thenable
        c: { type: "condition", contains: "step one", then: "b", else: "z" },
        b: { type: "prompt", botId: bot.id, template: "second {{prev}}", next: "z" },
        z: { type: "end" },
      },
    };
    const wf = await call(A, "POST", "/api/workflows", { name: "demo", graph });
    expect(wf.status).toBe(201);
    const run = await call(A, "POST", `/api/workflows/${wf.json.workflow.id}/run`, { input: "go" });
    expect(run.json.run.status).toBe("succeeded");
    expect(run.json.run.trace.map((t: { node: string }) => t.node)).toEqual(["a", "c", "b", "z"]);
    expect(
      (
        await call(A, "POST", "/api/workflows", {
          name: "bad",
          graph: {
            start: "a",
            nodes: { a: { type: "prompt", botId: bot.id, template: "x", next: "nope" } },
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (await call(B, "POST", `/api/workflows/${wf.json.workflow.id}/run`, { input: "go" })).status,
    ).toBe(404);
    const loop = await call(A, "POST", "/api/workflows", {
      name: "loop",
      graph: {
        start: "a",
        nodes: {
          a: { type: "prompt", botId: bot.id, template: "x", next: "a" },
          e: { type: "end" },
        },
      },
    });
    expect(loop.status).toBe(400);
    expect(loop.json.error.message).toContain("loops"); // cycles and unreachable steps are rejected at save time
  });

  test("snapshots are immutable team copies; threads and reactions are owner-scoped", async () => {
    const bot = await newBot(A);
    const c = await chat(A, bot.id, "first");
    const pv = (await call(A, "POST", "/api/snapshots/preview", { conversationId: c.c })).json
      .preview;
    const snap = await call(A, "POST", "/api/snapshots", {
      conversationId: c.c,
      previewHash: pv.previewHash,
    });
    expect(snap.status).toBe(201);
    await call(A, "POST", `/api/conversations/${c.c}/messages`, {
      content: "later private message",
    });
    const read = await call(B, "GET", `/api/snapshots/${snap.json.snapshot.id}`);
    expect(read.json.snapshot.content).toHaveLength(2);
    expect(JSON.stringify(read.json)).not.toContain("later private");
    expect(
      (
        await call(B, "POST", "/api/snapshots", {
          conversationId: c.c,
          previewHash: pv.previewHash,
        })
      ).status,
    ).toBe(404);
    const msgs = (await call(A, "GET", `/api/conversations/${c.c}/messages`)).json.items as {
      id: string;
    }[];
    const thread = await call(A, "POST", `/api/conversations/${c.c}/messages`, {
      content: "in thread",
      parentMessageId: msgs[0]!.id,
    });
    expect(thread.json.user.parentMessageId).toBe(msgs[0]!.id);
    expect(
      (
        await call(A, "POST", `/api/conversations/${c.c}/messages`, {
          content: "x",
          parentMessageId: uuidv7(),
        })
      ).status,
    ).toBe(404);
    expect(
      (await call(A, "POST", `/api/messages/${msgs[0]!.id}/reactions`, { emoji: "👍" })).json
        .reactions,
    ).toHaveLength(1);
    expect(
      (await call(B, "POST", `/api/messages/${msgs[0]!.id}/reactions`, { emoji: "👍" })).status,
    ).toBe(404);
  });
});
