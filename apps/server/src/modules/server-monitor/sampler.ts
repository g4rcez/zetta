/**
 * Takes a reading of the machine, this process and its traffic every few seconds. The last hour stays in memory (the Server page's
 * live charts); each minute is averaged into one `server_metric_sample` row, so the 24-hour and 7-day charts survive a restart.
 *
 * A monitor must never be the thing that breaks the server: a failed reading or write is logged once a minute at most and skipped.
 */
import type { Database } from "@zetta/db";
import { lt, sql } from "@zetta/db/query";
import { serverMetricSample } from "@zetta/db/schema/runtime";

import {
  cpuPercent,
  createLagMonitor,
  rate,
  readHost,
  readProcess,
  type HostReading,
  type ProcessReading,
} from "./host";
import type { HttpStats, HttpWindow } from "./http-stats";

/** One reading. `requests` and the error counts are for the `windowMs` that ended at `at`. */
export type Point = {
  at: number;
  windowMs: number;
  cpu: number | null;
  load1: number;
  memUsed: number;
  memTotal: number;
  swapUsed: number;
  diskUsed: number | null;
  diskTotal: number | null;
  netRx: number | null;
  netTx: number | null;
  rss: number;
  heap: number;
  loopLagMs: number;
  requests: number;
  errors4xx: number;
  errors5xx: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
};

export const SAMPLE_MS = 5000;
export const MEMORY_POINTS = 720;
const MINUTE = 60_000;
export const RETENTION_DAYS = 7;

const mean = (values: (number | null)[]) => {
  const have = values.filter((v): v is number => v !== null);
  return have.length ? have.reduce((a, b) => a + b, 0) / have.length : null;
};
const last = <T>(items: T[]) => items[items.length - 1]!;

/** Several readings of one minute as the one row the database keeps: levels averaged, counts summed and scaled to a full minute. */
export function minuteRow(points: Point[]): Point {
  const windowMs = points.reduce((a, p) => a + p.windowMs, 0);
  const scale = windowMs > 0 ? MINUTE / windowMs : 1;
  const sum = (key: "requests" | "errors4xx" | "errors5xx") =>
    Math.round(points.reduce((a, p) => a + p[key], 0) * scale);
  // A percentile of a minute is the average of its windows' percentiles, each counting as many times as it had requests.
  const weighted = (key: "p50" | "p95" | "p99") => {
    let weight = 0;
    let total = 0;
    for (const p of points) {
      const v = p[key];
      if (v === null || p.requests === 0) continue;
      weight += p.requests;
      total += v * p.requests;
    }
    return weight > 0 ? total / weight : null;
  };
  const tail = last(points);
  return {
    at: tail.at,
    windowMs: MINUTE,
    cpu: mean(points.map((p) => p.cpu)),
    load1: mean(points.map((p) => p.load1)) ?? 0,
    memUsed: tail.memUsed,
    memTotal: tail.memTotal,
    swapUsed: tail.swapUsed,
    diskUsed: tail.diskUsed,
    diskTotal: tail.diskTotal,
    netRx: mean(points.map((p) => p.netRx)),
    netTx: mean(points.map((p) => p.netTx)),
    rss: tail.rss,
    heap: tail.heap,
    loopLagMs: Math.max(...points.map((p) => p.loopLagMs)),
    requests: sum("requests"),
    errors4xx: sum("errors4xx"),
    errors5xx: sum("errors5xx"),
    p50: weighted("p50"),
    p95: weighted("p95"),
    p99: weighted("p99"),
  };
}

type Deps = {
  db: Pick<Database, "insert" | "delete">;
  /** The id this process has in `server_instance`; no row is written without one (unit tests, scripts). */
  instanceId: () => string | undefined;
  http: HttpStats;
  /** The file systems to measure; the first one feeds the disk chart. */
  diskPaths: readonly string[];
  now?: () => number;
  read?: (paths: readonly string[], now: number) => Promise<HostReading>;
  process?: () => ProcessReading;
  lag?: () => number;
  log?: (line: string) => void;
};

export function createSampler(deps: Deps) {
  const now = deps.now ?? Date.now;
  const read = deps.read ?? readHost;
  const readProc = deps.process ?? readProcess;
  const monitor = deps.lag ? undefined : createLagMonitor();
  const readLag = deps.lag ?? (() => monitor!.read());
  const log = deps.log ?? ((line: string) => console.error(line));

  const ring: Point[] = [];
  let minute: Point[] = [];
  let before: HostReading | undefined;
  let lastWarn = 0;
  let lastPrune = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let latestHost: HostReading | undefined;

  const warn = (what: string, e: unknown, at: number) => {
    if (at - lastWarn < MINUTE) return;
    lastWarn = at;
    log(`[server-monitor] ${what}: ${e instanceof Error ? e.name : typeof e}`);
  };

  async function flush(points: Point[], at: number) {
    const id = deps.instanceId();
    if (!id || points.length === 0) return;
    const row = minuteRow(points);
    try {
      await deps.db.insert(serverMetricSample).values({
        instanceId: id,
        at: new Date(row.at),
        cpu: row.cpu,
        load1: row.load1,
        memUsed: Math.round(row.memUsed),
        memTotal: Math.round(row.memTotal),
        swapUsed: Math.round(row.swapUsed),
        diskUsed: row.diskUsed === null ? null : Math.round(row.diskUsed),
        diskTotal: row.diskTotal === null ? null : Math.round(row.diskTotal),
        netRx: row.netRx,
        netTx: row.netTx,
        rss: Math.round(row.rss),
        heap: Math.round(row.heap),
        loopLagMs: row.loopLagMs,
        requests: row.requests,
        errors4xx: row.errors4xx,
        errors5xx: row.errors5xx,
        p50Ms: row.p50,
        p95Ms: row.p95,
        p99Ms: row.p99,
      });
      if (at - lastPrune >= 60 * MINUTE) {
        lastPrune = at;
        await deps.db
          .delete(serverMetricSample)
          .where(lt(serverMetricSample.at, sql`now() - make_interval(days => ${RETENTION_DAYS})`));
      }
    } catch (e) {
      warn("could not save the minute", e, at);
    }
  }

  /** One reading now. Public so a test can drive the clock. */
  async function tick(): Promise<Point | undefined> {
    const at = now();
    let host: HostReading;
    try {
      host = await read(deps.diskPaths, at);
    } catch (e) {
      warn("could not read the host", e, at);
      return undefined;
    }
    const proc = readProc();
    const window: HttpWindow = deps.http.drainWindow();
    const seconds = before ? (host.at - before.at) / 1000 : 0;
    const disk = host.disks[0];
    const point: Point = {
      at,
      windowMs: before ? host.at - before.at : SAMPLE_MS,
      cpu: before ? cpuPercent(before.cpu, host.cpu) : null,
      load1: host.loadavg[0],
      memUsed: host.memUsed,
      memTotal: host.memTotal,
      swapUsed: host.swapUsed,
      diskUsed: disk?.used ?? null,
      diskTotal: disk?.total ?? null,
      netRx: rate(before?.net?.rx, host.net?.rx, seconds),
      netTx: rate(before?.net?.tx, host.net?.tx, seconds),
      rss: proc.rss,
      heap: proc.heapUsed,
      loopLagMs: readLag(),
      requests: window.requests,
      errors4xx: window.errors4xx,
      errors5xx: window.errors5xx,
      p50: window.p50,
      p95: window.p95,
      p99: window.p99,
    };
    before = host;
    latestHost = host;
    ring.push(point);
    if (ring.length > MEMORY_POINTS) ring.shift();
    minute.push(point);
    if (minute.reduce((a, p) => a + p.windowMs, 0) >= MINUTE) {
      const done = minute;
      minute = [];
      await flush(done, at);
    }
    return point;
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(() => {
      void tick().finally(schedule);
    }, SAMPLE_MS);
    timer.unref();
  }

  return {
    tick,
    start() {
      stopped = false;
      // The first reading has no earlier one to compare with, so CPU and network show from the second.
      void tick().finally(schedule);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      monitor?.stop();
    },
    /** The readings of the last hour, oldest first. */
    points: (): readonly Point[] => ring,
    latest: () => ring[ring.length - 1],
    host: () => latestHost,
  };
}

export type Sampler = ReturnType<typeof createSampler>;
