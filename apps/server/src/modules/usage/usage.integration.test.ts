import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { auditEvent } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess } from "../identity/access";
import { createUsage, type UsageRow } from "./service";

/** Needs Postgres: `ZETTA_TEST_DB=embedded bun test` starts a throwaway one. Without it the suite is skipped. */
const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`usage-a-${uuidv7()}`, `usage-b-${uuidv7()}`, `usage-admin-${uuidv7()}`];
const [A, B, ADMIN] = ids as [string, string, string];
const DAY = 86_400_000;
/** Noon UTC of today: every "today" row below is on the same UTC day as the real clock the routes read. */
const NOW = Math.floor(Date.now() / DAY) * DAY + 12 * 3_600_000;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

suite("usage: tokens per person, bot and model", () => {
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
    async (userId) => ({ isAdmin: userId === ADMIN }),
  );
  const usage = createUsage(db);
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    usage: { access, usage },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const call = async (as: string | null, path: string) => {
    const r = await app.handle(
      new Request(`http://localhost${path}`, { headers: as ? { "x-test-user": as } : {} }),
    );
    const text = await r.text();
    let json: any = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* a CSV answer */
    }
    return { status: r.status, headers: r.headers, text, json };
  };
  const actor = (userId: string) => ({ userId, isAdmin: userId === ADMIN });
  const botA1 = uuidv7();
  const botA2 = uuidv7();
  const botB = uuidv7();

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values(
      ids.map((id) => ({
        id,
        name: id === A ? "Ana, A" : id,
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
    const aBot = (id: string, ownerUserId: string, over: Partial<typeof bot.$inferInsert>) => ({
      id,
      ownerUserId,
      kind: "specialist" as const,
      visibility: "private" as const,
      name: `Bot ${id.slice(-6)}`,
      slug: `usage-${id}`,
      ...over,
    });
    await db.insert(bot).values([
      aBot(botA1, A, {
        harness: "claude-code",
        model: "model-main",
        fallbackHarness: "codex",
        fallbackModel: "model-spare",
      }),
      aBot(botA2, A, { harness: "codex" }),
      aBot(botB, B, { harness: "claude-code", model: "model-other" }),
    ]);
    const run = (
      ownerUserId: string,
      botId: string | null,
      at: number,
      detail: string,
      t: [number, number, number, number] | null,
      kind: "harness_run" | "learning_run" | "tool_call" = "harness_run",
      cost: number | null = null,
    ) => ({
      ownerUserId,
      botId,
      kind,
      outcome: "ok" as const,
      detail,
      createdAt: new Date(at),
      inputTokens: t?.[0] ?? null,
      outputTokens: t?.[1] ?? null,
      cacheReadTokens: t?.[2] ?? null,
      cacheWriteTokens: t?.[3] ?? null,
      costMicroUsd: cost,
      costSource: cost === null ? ("unknown" as const) : ("reported" as const),
    });
    await db.insert(auditEvent).values([
      run(A, botA1, NOW - 3_600_000, "claude-code", [100, 50, 1000, 200], "harness_run", 250_000),
      // The fallback engine answered this one.
      run(A, botA1, NOW - 2 * DAY, "codex", [10, 5, 0, 0]),
      // An engine that reports no tokens.
      run(A, botA2, NOW - 2 * DAY, "codex", null),
      // Outside 30 days, inside 90.
      run(A, botA1, NOW - 40 * DAY, "claude-code", [1000, 1000, 0, 0]),
      run(A, botA1, NOW - 3_600_000, "batch", [7, 3, 0, 0], "learning_run"),
      // Not a run: never counted, even with numbers on it.
      run(A, botA1, NOW - 3_600_000, "search", [999, 999, 999, 999], "tool_call"),
      run(B, botB, NOW - 3_600_000, "claude-code", [500, 500, 0, 0]),
    ]);
  });
  afterAll(async () => {
    await cleanupTestUsers(db, ids);
    await db.$client.end();
  });

  test("a person's totals are their own runs of the period, with every kind of token", async () => {
    const r = await usage.report(actor(A), { period: "30d", now: NOW });
    expect(r.totals).toEqual({
      runs: 4,
      reportedRuns: 3,
      input: 117,
      output: 58,
      cacheRead: 1000,
      cacheWrite: 200,
      total: 1375,
      // Only the run that reported a cost adds one; the others are runs with no cost, never a guess.
      costUsd: 0.25,
      costedRuns: 1,
    });
    expect(r.scope).toBe("mine");
    expect(r.listed).toBe("all");
  });

  test("the bars are one per UTC day, zero where nothing ran", async () => {
    const r = await usage.report(actor(A), { period: "30d", now: NOW });
    expect(r.bucket).toBe("day");
    expect(r.series.buckets).toHaveLength(30);
    expect(r.series.buckets[29]).toBe(dayOf(NOW));
    expect(r.series.input[29]).toBe(107);
    expect(r.series.cacheRead[29]).toBe(1000);
    expect(r.series.cacheWrite[29]).toBe(200);
    expect(r.series.output[27]).toBe(5);
    expect(r.series.input.reduce((a, b) => a + b, 0)).toBe(117);
    expect(r.series.input.filter((v) => v > 0)).toHaveLength(2);
  });

  test("the period decides what is counted: 7 and 30 days leave out the run of 40 days ago, 90 days and 12 months take it", async () => {
    const totalOf = async (period: "7d" | "30d" | "90d" | "12m") =>
      (await usage.report(actor(A), { period, now: NOW })).totals.total;
    expect(await totalOf("7d")).toBe(1375);
    expect(await totalOf("30d")).toBe(1375);
    expect(await totalOf("90d")).toBe(3375);
    expect(await totalOf("12m")).toBe(3375);
    // The first day counted is midnight UTC: with the clock four days on, the run of two days ago is on the first day and counts;
    // one day more and it is out, while today's runs stay.
    const edge = await usage.report(actor(A), { period: "7d", now: NOW + 4 * DAY });
    expect(edge.from).toBe(`${dayOf(NOW - 2 * DAY)}T00:00:00.000Z`);
    expect(edge.totals.total).toBe(1375);
    const past = await usage.report(actor(A), { period: "7d", now: NOW + 5 * DAY });
    expect(past.totals.total).toBe(1360);
    const afterIt = await usage.report(actor(A), { period: "7d", now: NOW + 7 * DAY });
    expect(afterIt.totals.total).toBe(0);
    expect(afterIt.rows).toEqual([]);
  });

  test("weeks and months add the same runs into fewer bars", async () => {
    const weeks = await usage.report(actor(A), { period: "90d", now: NOW });
    expect(weeks.bucket).toBe("week");
    expect(weeks.series.buckets.length).toBeLessThanOrEqual(14);
    expect(weeks.series.input.reduce((a, b) => a + b, 0)).toBe(1117);
    expect(new Date(`${weeks.series.buckets[0]}T00:00:00Z`).getUTCDay()).toBe(1);
    const months = await usage.report(actor(A), { period: "12m", now: NOW });
    expect(months.bucket).toBe("month");
    expect(months.series.buckets).toHaveLength(12);
    expect(months.series.output.reduce((a, b) => a + b, 0)).toBe(1058);
    const days = await usage.report(actor(A), { period: "90d", bucket: "day", now: NOW });
    expect(days.series.buckets).toHaveLength(90);
    expect(days.series.input[89 - 40]).toBe(1000);
  });

  test("by bot: one row per bot, biggest first, a bot with no reported tokens still listed", async () => {
    const r = await usage.report(actor(A), { period: "30d", group: "bot", now: NOW });
    expect(r.rows.map((x) => x.id)).toEqual([botA1, botA2]);
    expect(r.rows[0]).toMatchObject({
      name: `Bot ${botA1.slice(-6)}`,
      runs: 3,
      reportedRuns: 3,
      total: 1375,
      costUsd: 0.25,
      costedRuns: 1,
    });
    expect(r.rows[1]).toMatchObject({
      runs: 1,
      reportedRuns: 0,
      total: 0,
      costUsd: 0,
      costedRuns: 0,
    });
  });

  test("by model: the engine of each run, with the model the bot is set to for it", async () => {
    const r = await usage.report(actor(A), { period: "30d", group: "model", now: NOW });
    const find = (engine: string, model: string | null) =>
      r.rows.find((x) => x.engine === engine && x.model === model);
    expect(r.rows).toHaveLength(4);
    expect(find("claude-code", "model-main")).toMatchObject({ runs: 1, total: 1350 });
    // The fallback engine's run takes the fallback model.
    expect(find("codex", "model-spare")).toMatchObject({ runs: 1, total: 15 });
    expect(find("codex", null)).toMatchObject({ runs: 1, reportedRuns: 0, total: 0 });
    expect(find("learning", null)).toMatchObject({ runs: 1, total: 10 });
    expect(r.rows[0]!.engine).toBe("claude-code");
  });

  test("a person never sees another person's rows, whatever the grouping", async () => {
    for (const group of ["bot", "model", "person"] as const) {
      const r = (await call(B, `/api/usage?period=90d&group=${group}`)).json.usage;
      expect(r.totals.total).toBe(1000);
      expect(r.totals.runs).toBe(1);
      expect(r.rows).toHaveLength(1);
    }
    const bots = (await call(B, "/api/usage?group=bot")).json.usage.rows as UsageRow[];
    expect(bots.map((x) => x.id)).toEqual([botB]);
    const people = (await call(B, "/api/usage?group=person")).json.usage.rows as UsageRow[];
    expect(people.map((x) => x.id)).toEqual([B]);
    const mine = (await call(ADMIN, "/api/usage?period=12m")).json.usage;
    expect(mine.totals.total).toBe(0);
    expect(mine.rows).toEqual([]);
  });

  test("an admin sees everyone, grouped by person, bot or model", async () => {
    const people = (await call(ADMIN, "/api/usage?scope=all&group=person")).json.usage;
    expect(people.scope).toBe("all");
    const rowOf = (id: string) => (people.rows as UsageRow[]).find((x) => x.id === id);
    expect(rowOf(A)).toMatchObject({ name: "Ana, A", runs: 4, total: 1375 });
    expect(rowOf(B)).toMatchObject({ runs: 1, total: 1000 });
    expect(people.totals.total).toBeGreaterThanOrEqual(2375);
    const bots = (await call(ADMIN, "/api/usage?scope=all&group=bot")).json.usage
      .rows as UsageRow[];
    expect(bots.find((x) => x.id === botA1)?.total).toBe(1375);
    expect(bots.find((x) => x.id === botB)?.total).toBe(1000);
    const models = (await call(ADMIN, "/api/usage?scope=all&group=model")).json.usage
      .rows as UsageRow[];
    expect(models.find((x) => x.model === "model-other")?.total).toBe(1000);
    expect(models.find((x) => x.model === "model-main")?.total).toBe(1350);
  });

  test("everyone's usage is refused to a person who is not an admin, as data and as a file", async () => {
    const r = await call(A, "/api/usage?scope=all");
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("FORBIDDEN");
    expect(r.json.usage).toBeUndefined();
    const file = await call(A, "/api/usage/export.csv?scope=all&group=person");
    expect(file.status).toBe(403);
    expect(file.text).not.toContain(B);
    await expect(usage.report(actor(B), { scope: "all" })).rejects.toThrow("FORBIDDEN");
  });

  test("signed out is 401, and a filter that is not understood is 400", async () => {
    expect((await call(null, "/api/usage")).status).toBe(401);
    expect((await call(null, "/api/usage/export.csv")).status).toBe(401);
    expect((await call(A, "/api/usage?period=1y")).status).toBe(400);
    expect((await call(A, "/api/usage?group=team")).status).toBe(400);
    expect((await call(A, "/api/usage?who=me")).status).toBe(400);
  });

  test("the export is a CSV file with the rows of the page", async () => {
    const page = (await call(A, "/api/usage?period=30d&group=bot")).json.usage;
    const file = await call(A, "/api/usage/export.csv?period=30d&group=bot");
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(file.headers.get("content-disposition")).toBe(
      'attachment; filename="usage-30d-mine-bot.csv"',
    );
    const lines = file.text.trimEnd().split("\r\n");
    expect(lines[0]).toBe(
      "bot_id,bot,runs,runs_with_tokens,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,total_tokens,runs_with_cost,cost_usd",
    );
    expect(lines).toHaveLength(1 + page.rows.length);
    expect(lines[1]).toBe(`${botA1},Bot ${botA1.slice(-6)},3,3,117,58,1000,200,1375,1,0.25`);
    expect(lines[2]).toBe(`${botA2},Bot ${botA2.slice(-6)},1,0,0,0,0,0,0,0,0`);

    const people = await call(ADMIN, "/api/usage/export.csv?scope=all&group=person");
    expect(people.headers.get("content-disposition")).toContain("usage-30d-all-person.csv");
    // A name with a comma is quoted.
    expect(people.text).toContain(`${A},"Ana, A",4,3,117,58,1000,200,1375`);
    const models = await call(A, "/api/usage/export.csv?group=model");
    expect(models.text).toContain("claude-code,model-main,1,1,100,50,1000,200,1350");
  });
});
