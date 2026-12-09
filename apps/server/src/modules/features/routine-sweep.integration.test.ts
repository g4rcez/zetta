import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createChatService } from "../chat/service";
import { createIdentityAccess } from "../identity/access";
import { createFeaturesService } from "./service";

// Real app, database and services. The sweep (`runDue`) walks the due routines one after another: one that throws must not stop the rest.
const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`rsweep-a-${uuidv7()}`];
const [A] = ids as [string];

// Far in the past, so the routines of other tests sharing the database are never due at these instants.
const FIRST = new Date("2000-01-01T00:00:00Z");
const SECOND = new Date("2001-01-01T00:00:00Z");
const THIRD = new Date("2002-01-01T00:00:00Z");
const TITLE_OF_THE_BROKEN_ONE = "Quarterly numbers for Alice";

suite("the routine sweep isolates a routine that cannot run", () => {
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
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat: createChatService(db) },
    features: { access, features },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "x-test-user": A,
          origin: "http://web.test",
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  const sql = (q: string, p: unknown[] = []) => db.$client.query(q, p);
  let botId: string;

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values({
      id: A,
      name: A,
      email: `${A}@t.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db
      .insert(membership)
      .values({ userId: A, status: "active" as const, joinedAt: now, updatedAt: now });
    features.routines.useChat(async () => ({ ok: true, text: "done", status: "complete" }));
    features.routines.useAccounts(async () => []);
    botId = (await call("POST", "/api/bots", { name: "Sweep bot" })).json.bot.id;
    await sql("update bot set onboarded = true where id = $1", [botId]);
  });
  afterAll(async () => {
    features.routines.useChat(undefined as never);
    features.routines.useAccounts(undefined as never);
    await cleanupTestUsers(db, ids);
  });

  const newRoutine = async (title: string) =>
    (
      await call("POST", "/api/routines", {
        botId,
        title,
        prompt: "Summarize",
        timezone: "UTC",
        everyMinutes: 60,
        activate: "on",
      })
    ).json.routine.id as string;
  const dueAt = (id: string, at: Date) =>
    sql("update routine set next_run_at = $2, paused = false where id = $1", [id, at]);
  /** Errors the sweep wrote to the log, with everything else the code under test may log left out. */
  const sweepLines = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((c) => c.map(String).join(" ")).filter((l) => l.startsWith("routine sweep"));
  const runsOf = async (id: string) =>
    (await sql("select status from routine_run where routine_id = $1", [id])).rows as {
      status: string;
    }[];

  let broken: string;
  let healthy: string;

  test("a routine that throws is skipped, the next one still runs, and the failure is logged without its title", async () => {
    // Due first, so the sweep (oldest due first) reaches it first: the healthy one is the one that could have been blocked.
    broken = await newRoutine(TITLE_OF_THE_BROKEN_ONE);
    healthy = await newRoutine("Healthy digest");
    // An unknown time zone makes the next occurrence impossible to compute, so `occur` throws for this routine only.
    await sql("update routine set timezone = 'Not/AZone', daily_at = '09:00' where id = $1", [
      broken,
    ]);
    await dueAt(broken, FIRST);
    await dueAt(healthy, new Date(FIRST.getTime() + 30_000));
    const order = (
      await sql(
        "select id from routine where paused = false and archived = false and next_run_at <= $1 order by next_run_at, id",
        [new Date(FIRST.getTime() + 60_000)],
      )
    ).rows.map((r) => r.id);
    expect(order).toEqual([broken, healthy]);

    const spy = spyOn(console, "error").mockImplementation(() => {});
    try {
      const ran = await features.routines.runDue(new Date(FIRST.getTime() + 60_000));
      expect(ran).toBe(1);
      expect((await runsOf(healthy)).map((r) => r.status)).toEqual(["succeeded"]);
      const lines = sweepLines(spy);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(broken);
      expect(lines.join("\n")).not.toContain(TITLE_OF_THE_BROKEN_ONE);
    } finally {
      spy.mockRestore();
    }
  });

  test("the owner gets one card for it, however many sweeps fail", async () => {
    const spy = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await features.routines.runDue(new Date(FIRST.getTime() + 60_000))).toBe(0);
      expect(sweepLines(spy).filter((l) => l.includes(broken))).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
    const { rows } = await sql(
      "select kind, status, occurrences, subject_id, bot_id from attention_item where source_key = $1",
      [`routine:${broken}:sweep-failed`],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "routine_failed",
      status: "open",
      occurrences: 2,
      subject_id: broken,
      bot_id: botId,
    });
  });

  test("with nothing broken, every due routine runs and nothing is logged", async () => {
    // Leave the earlier two out of the way (the first test's routine is due again by SECOND); two healthy routines come due together.
    await sql("update routine set paused = true, next_run_at = null where id = any($1)", [
      [broken, healthy],
    ]);
    const one = await newRoutine("One");
    const two = await newRoutine("Two");
    await dueAt(one, SECOND);
    await dueAt(two, SECOND);
    const spy = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await features.routines.runDue(new Date(SECOND.getTime() + 1000))).toBe(2);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    expect((await runsOf(one)).map((r) => r.status)).toEqual(["succeeded"]);
    expect((await runsOf(two)).map((r) => r.status)).toEqual(["succeeded"]);
  });

  test("the failure is isolated in the other order too: the healthy routine is due first, the broken one after it", async () => {
    // Everything the earlier tests left due is put away, so only the two routines below are due at THIRD.
    await sql("update routine set paused = true, next_run_at = null where bot_id = $1", [botId]);
    const brokenLast = await newRoutine(TITLE_OF_THE_BROKEN_ONE);
    const healthyFirst = await newRoutine("Healthy digest, due first");
    await sql("update routine set timezone = 'Not/AZone', daily_at = '09:00' where id = $1", [
      brokenLast,
    ]);
    await dueAt(healthyFirst, THIRD);
    await dueAt(brokenLast, new Date(THIRD.getTime() + 30_000));
    const now = new Date(THIRD.getTime() + 60_000);
    const order = (
      await sql(
        "select id from routine where paused = false and archived = false and next_run_at <= $1 order by next_run_at, id",
        [now],
      )
    ).rows.map((r) => r.id);
    expect(order).toEqual([healthyFirst, brokenLast]);

    const spy = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await features.routines.runDue(now)).toBe(1);
      expect((await runsOf(healthyFirst)).map((r) => r.status)).toEqual(["succeeded"]);
      const lines = sweepLines(spy);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(brokenLast);
      expect(lines.join("\n")).not.toContain(TITLE_OF_THE_BROKEN_ONE);
    } finally {
      spy.mockRestore();
    }
  });
});
