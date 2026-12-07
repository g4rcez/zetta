import { describe, expect, test } from "bun:test";
import type { Database } from "@zetta/db";
import type { HostReading } from "./host";
import { createHttpStats } from "./http-stats";
import { MEMORY_POINTS, createSampler, minuteRow, type Point } from "./sampler";
import { overlay, seriesFromPoints } from "./service";

const point = (over: Partial<Point> = {}): Point => ({
  at: 0,
  windowMs: 5000,
  cpu: 10,
  load1: 1,
  memUsed: 100,
  memTotal: 1000,
  swapUsed: 0,
  diskUsed: 50,
  diskTotal: 500,
  netRx: 100,
  netTx: 50,
  rss: 10,
  heap: 5,
  loopLagMs: 1,
  requests: 0,
  errors4xx: 0,
  errors5xx: 0,
  p50: null,
  p95: null,
  p99: null,
  ...over,
});

describe("a minute of readings", () => {
  test("levels are averaged, the lag is the worst, and counts are scaled to a full minute", () => {
    // Twelve windows of five seconds, 5 requests each: a minute of 60.
    const points = Array.from({ length: 12 }, (_, i) =>
      point({
        at: i * 5000,
        cpu: i % 2 ? 20 : 40,
        loopLagMs: i === 3 ? 90 : 2,
        requests: 5,
        errors5xx: i === 0 ? 1 : 0,
      }),
    );
    const row = minuteRow(points);
    expect(row.cpu).toBe(30);
    expect(row.loopLagMs).toBe(90);
    expect(row.requests).toBe(60);
    expect(row.errors5xx).toBe(1);
    expect(row.windowMs).toBe(60_000);
  });

  test("a minute that was read in thirty seconds counts twice as many requests", () => {
    const row = minuteRow(Array.from({ length: 6 }, () => point({ requests: 5 })));
    expect(row.requests).toBe(60);
  });

  test("a percentile weighs each window by its requests, and a quiet window does not count", () => {
    const row = minuteRow([
      point({ requests: 90, p95: 10 }),
      point({ requests: 10, p95: 110 }),
      point({ requests: 0, p95: null }),
    ]);
    expect(row.p95).toBe(20);
  });
});

function host(at: number, over: Partial<HostReading> = {}): HostReading {
  return {
    at,
    cpu: { idle: at / 2, total: at },
    loadavg: [0.5, 0.4, 0.3],
    memUsed: 400,
    memTotal: 1000,
    swapUsed: 0,
    swapTotal: 0,
    net: { rx: at, tx: at / 2 },
    disks: [{ path: "/", used: 10, total: 100 }],
    ...over,
  };
}

describe("the sampler", () => {
  function fixture(options: { id?: string | undefined; failInsert?: boolean } = {}) {
    let clock = 1_000_000;
    const inserted: Record<string, unknown>[] = [];
    const logged: string[] = [];
    const db = {
      insert: () => ({
        values: async (row: Record<string, unknown>) => {
          if (options.failInsert) throw new Error("db down");
          inserted.push(row);
        },
      }),
      delete: () => ({ where: async () => undefined }),
    } as unknown as Pick<Database, "insert" | "delete">;
    const http = createHttpStats();
    const sampler = createSampler({
      db,
      instanceId: () => ("id" in options ? options.id : "00000000-0000-7000-8000-000000000001"),
      http,
      diskPaths: ["/"],
      now: () => clock,
      read: async (_paths, at) => host(at),
      process: () => ({ rss: 7, heapUsed: 3, heapTotal: 5, external: 1, uptimeSeconds: 10 }),
      lag: () => 4,
      log: (line) => logged.push(line),
    });
    return { sampler, http, inserted, logged, advance: (ms: number) => (clock += ms) };
  }

  test("the first reading has no CPU or network rate, the second has both", async () => {
    const { sampler, advance } = fixture();
    const first = await sampler.tick();
    expect(first).toMatchObject({ cpu: null, netRx: null, rss: 7, heap: 3, loopLagMs: 4 });
    advance(5000);
    const second = await sampler.tick();
    expect(second?.cpu).toBe(50);
    expect(second?.netRx).toBe(1000);
    expect(second?.netTx).toBe(500);
    expect(second?.windowMs).toBe(5000);
  });

  test("the traffic since the last reading goes into the reading", async () => {
    const { sampler, http, advance } = fixture();
    await sampler.tick();
    http.record({ route: "/a", status: 200, ms: 10 });
    http.record({ route: "/a", status: 500, ms: 10 });
    advance(5000);
    expect(await sampler.tick()).toMatchObject({ requests: 2, errors5xx: 1 });
    advance(5000);
    expect(await sampler.tick()).toMatchObject({ requests: 0 });
  });

  test("a minute becomes one row, and memory keeps no more than the hour", async () => {
    const { sampler, inserted, advance } = fixture();
    for (let i = 0; i < 12; i++) {
      await sampler.tick();
      advance(5000);
    }
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      instanceId: "00000000-0000-7000-8000-000000000001",
      memTotal: 1000,
    });
    for (let i = 0; i < MEMORY_POINTS + 20; i++) {
      await sampler.tick();
      advance(5000);
    }
    expect(sampler.points()).toHaveLength(MEMORY_POINTS);
  });

  test("no row is written without an instance, and a failed write is logged once and skipped", async () => {
    const none = fixture({ id: undefined });
    for (let i = 0; i < 13; i++) {
      await none.sampler.tick();
      none.advance(5000);
    }
    expect(none.inserted).toHaveLength(0);

    const broken = fixture({ failInsert: true });
    for (let i = 0; i < 40; i++) {
      await broken.sampler.tick();
      broken.advance(5000);
    }
    expect(broken.logged.length).toBeGreaterThanOrEqual(1);
    expect(broken.logged.length).toBeLessThan(5);
    expect(broken.sampler.points().length).toBe(40);
  });

  test("a host that cannot be read is skipped, not thrown", async () => {
    const sampler = createSampler({
      db: {} as Pick<Database, "insert" | "delete">,
      instanceId: () => undefined,
      http: createHttpStats(),
      diskPaths: [],
      read: async () => {
        throw new Error("no /proc");
      },
      lag: () => 0,
      log: () => {},
    });
    expect(await sampler.tick()).toBeUndefined();
  });
});

describe("the hour in memory as a chart", () => {
  test("readings fall in minute buckets, and a bucket with none is a gap", () => {
    const now = 10 * 60 * 60_000;
    const points = [
      point({ at: now - 5000, cpu: 20, requests: 6 }),
      point({ at: now - 10_000, cpu: 40, requests: 6 }),
      point({ at: now - 20 * 60_000, cpu: 5 }),
    ];
    const s = seriesFromPoints(points, "1h", now);
    expect(s.stepMs).toBe(60_000);
    expect(s.at.length).toBe(61);
    expect(s.cpu.filter((v) => v !== null)).toEqual([5, 30]);
    // Two readings of five seconds with 6 requests each, scaled to a minute.
    expect(s.rpm.filter((v) => v !== null && v > 0)).toEqual([72]);
  });
});

describe("the hour of a process that has just started", () => {
  test("what it has read lays over the minutes saved before, and the saved ones fill the rest", () => {
    const now = 10 * 60 * 60_000;
    const saved = seriesFromPoints(
      [point({ at: now - 30 * 60_000, cpu: 11 }), point({ at: now - 5000, cpu: 99 })],
      "1h",
      now,
    );
    const live = seriesFromPoints([point({ at: now - 5000, cpu: 20 })], "1h", now);
    const merged = overlay(saved, live);
    expect(merged.cpu.filter((v) => v !== null)).toEqual([11, 20]);
    expect(merged.at).toEqual(saved.at);
  });
});
