import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, describe, expect, test } from "bun:test";
import { createDb, databaseRole } from "@zetta/db";
import { eq, sql } from "@zetta/db/query";
import { serverInstance, serverMetricSample } from "@zetta/db/schema/runtime";
import { poolOf, readDatabaseStats } from "./db-stats";
import { createHttpStats } from "./http-stats";
import { createLogBuffer } from "./log-buffer";
import { createSampler } from "./sampler";
import { createServerMonitor } from "./service";
import { createWorkStats, RANGE_SPEC } from "./work-stats";

/** Needs Postgres: `ZETTA_TEST_DB=embedded bun test` starts a throwaway one. Without it the suite is skipped. */
const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("server monitor against Postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const mine = uuidv7();
  const live = uuidv7();
  const dead = uuidv7();
  const stopped = uuidv7();

  afterAll(async () => {
    await db.delete(serverMetricSample).where(eq(serverMetricSample.instanceId, mine));
    for (const id of [live, dead, stopped])
      await db.delete(serverInstance).where(eq(serverInstance.id, id));
    await db.$client.end();
  });

  const monitor = () => {
    const http = createHttpStats();
    const sampler = createSampler({
      db,
      instanceId: () => mine,
      http,
      diskPaths: ["/"],
      lag: () => 0,
      log: () => {},
    });
    return {
      sampler,
      monitor: createServerMonitor({
        db,
        sampler,
        http,
        logs: createLogBuffer(),
        work: createWorkStats(db),
        instanceId: () => mine,
      }),
    };
  };

  test("a minute of readings is saved as one row and read back as the 24 hour chart", async () => {
    const { monitor: m } = monitor();
    // A sampler that reads for a minute of its own clock: twelve readings five seconds apart.
    let clock = Date.now() - 60 * 60_000;
    const driven = createSampler({
      db,
      instanceId: () => mine,
      http: createHttpStats(),
      diskPaths: ["/"],
      now: () => clock,
      lag: () => 2,
      log: (line) => {
        throw new Error(line);
      },
    });
    for (let i = 0; i < 13; i++) {
      await driven.tick();
      clock += 5000;
    }
    const rows = await db
      .select()
      .from(serverMetricSample)
      .where(eq(serverMetricSample.instanceId, mine));
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0]!.memTotal).toBeGreaterThan(0);

    const series = await m.series("24h", mine);
    expect(series.stepMs).toBe(5 * 60_000);
    expect(series.at.length).toBe(series.memTotal.length);
    expect(series.memTotal.some((v) => v !== null && v > 0)).toBe(true);
    // The hour of this process shows the minute saved before its own memory began (it has not read anything here).
    const hour = await m.series("1h");
    expect(hour.stepMs).toBe(60_000);
    expect(hour.memTotal.some((v) => v !== null && v > 0)).toBe(true);
    // Everything outside the minutes we wrote is a gap, not a zero.
    expect(series.memTotal.filter((v) => v === null).length).toBeGreaterThan(series.at.length / 2);
  });

  test("another instance's chart is its own: this instance's rows are not in it", async () => {
    const { monitor: m } = monitor();
    const other = await m.series("7d", uuidv7());
    expect(other.memTotal.every((v) => v === null)).toBe(true);
  });

  test("rows older than seven days are pruned with the hourly write", async () => {
    const old = uuidv7();
    await db.insert(serverMetricSample).values({
      instanceId: old,
      at: new Date(Date.now() - 8 * 24 * 3600_000),
      memUsed: 1,
      memTotal: 2,
      swapUsed: 0,
      rss: 1,
      heap: 1,
      loopLagMs: 0,
      requests: 0,
      errors4xx: 0,
      errors5xx: 0,
    });
    let clock = Date.now();
    const sampler = createSampler({
      db,
      instanceId: () => mine,
      http: createHttpStats(),
      diskPaths: ["/"],
      now: () => clock,
      lag: () => 0,
      log: (line) => {
        throw new Error(line);
      },
    });
    for (let i = 0; i < 13; i++) {
      await sampler.tick();
      clock += 5000;
    }
    const left = await db
      .select()
      .from(serverMetricSample)
      .where(eq(serverMetricSample.instanceId, old));
    expect(left).toHaveLength(0);
  });

  test("the database statistics are read with the app's own role, with its connection pool", async () => {
    await db.execute(sql`select 1`);
    const stats = await readDatabaseStats(db, poolOf(db));
    expect(stats.version).toStartWith("PostgreSQL");
    expect(stats.sizeBytes).toBeGreaterThan(0);
    expect(stats.maxConnections).toBeGreaterThan(0);
    expect(stats.backends).toBeGreaterThan(0);
    expect(stats.pool).not.toBeNull();
    expect(stats.pool!.max).toBeGreaterThan(0);
    expect(stats.pool!.total).toBeGreaterThan(0);
    expect(stats.pool!.total).toBeLessThanOrEqual(stats.pool!.max);
    expect(stats.cacheHit === null || (stats.cacheHit >= 0 && stats.cacheHit <= 100)).toBe(true);
    expect(stats.tables.length).toBeLessThanOrEqual(10);
  });

  test("the role the app runs as is not a superuser and skips no row rules, and the page borrows no other", async () => {
    const role = await databaseRole(db);
    expect(role.role).toBe("zetta_app");
    expect(role.superuser).toBe(false);
    expect(role.bypass).toBe(false);
  });

  test("server processes are live, dead or stopped by their heartbeat", async () => {
    const base = { role: "all" as const, version: "test" };
    await db.insert(serverInstance).values([
      { id: live, name: "live", ...base },
      { id: dead, name: "dead", ...base, heartbeatAt: new Date(Date.now() - 10 * 60_000) },
      { id: stopped, name: "stopped", ...base, stoppedAt: new Date(Date.now() - 60_000) },
    ]);
    const list = await createWorkStats(db).instances();
    const state = (id: string) => list.find((i) => i.id === id)?.state;
    expect(state(live)).toBe("live");
    expect(state(dead)).toBe("dead");
    expect(state(stopped)).toBe("stopped");
  });

  test("the queue and the bot series cover every bucket of the range, with zeros where nothing ran", async () => {
    const work = createWorkStats(db);
    const queue = await work.queue();
    expect(Object.keys(queue).toSorted()).toEqual([
      "failed",
      "held",
      "merged",
      "pending",
      "running",
      "sent",
    ]);
    for (const range of ["1h", "24h", "7d"] as const) {
      const s = await work.series(range);
      const spec = RANGE_SPEC[range];
      expect(s.stepMs).toBe(spec.stepMs);
      expect(s.buckets.length).toBeGreaterThanOrEqual(spec.ms / spec.stepMs);
      for (const column of [
        s.turnsOk,
        s.turnsFailed,
        s.turnsOther,
        s.tokensInput,
        s.tokensOutput,
        s.tokensCache,
      ])
        expect(column).toHaveLength(s.buckets.length);
    }
  });

  test("the table exists in the zetta schema, not public", async () => {
    const r = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from information_schema.tables where table_name = 'server_metric_sample' and table_schema = 'zetta'`,
    );
    expect(r.rows[0]?.n).toBe(1);
  });
});
