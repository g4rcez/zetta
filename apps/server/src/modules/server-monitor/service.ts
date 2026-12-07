/**
 * What `GET /api/server/*` answers. The live panels (this process, its traffic, its logs, its containers, the machine) are those of the
 * instance that answers; with several instances behind a load balancer the page says which one that is, and the history charts take
 * an `instance` so they stay on one. The database and the bots are the same for every instance.
 */
import type { Database } from "@zetta/db";
import { sql } from "@zetta/db/query";

import { unitStatuses } from "../../ticker/status";
import { listContainers, type ContainerReport } from "./containers";
import { poolOf, readDatabaseStats, type DatabaseStats } from "./db-stats";
import { hostFacts, readProcess } from "./host";
import type { HttpStats } from "./http-stats";
import type { LogBuffer } from "./log-buffer";
import { minuteRow, type Point, type Sampler } from "./sampler";
import { RANGE_SPEC, type InstanceRow, type Range, type WorkStats } from "./work-stats";

/** A reading kept for a few seconds, so a page that polls does not make the database or the engine work for each poll. */
function memo<T>(ttlMs: number, read: () => Promise<T>) {
  let kept: { at: number; value: T } | undefined;
  let pending: Promise<T> | undefined;
  return async () => {
    if (kept && Date.now() - kept.at < ttlMs) return kept.value;
    pending ??= read()
      .then((value) => {
        kept = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}

/** The fields of a chart, one array each, aligned to `at`. `null` is a moment with no reading (the server was off). */
export type MetricSeries = {
  stepMs: number;
  at: number[];
  cpu: (number | null)[];
  load1: (number | null)[];
  memUsed: (number | null)[];
  memTotal: (number | null)[];
  swapUsed: (number | null)[];
  diskUsed: (number | null)[];
  diskTotal: (number | null)[];
  netRx: (number | null)[];
  netTx: (number | null)[];
  rss: (number | null)[];
  heap: (number | null)[];
  loopLagMs: (number | null)[];
  /** Requests, 4xx and 5xx answers a minute. */
  rpm: (number | null)[];
  errors4xx: (number | null)[];
  errors5xx: (number | null)[];
  p50: (number | null)[];
  p95: (number | null)[];
  p99: (number | null)[];
};

type Fields = Exclude<keyof MetricSeries, "stepMs" | "at">;
const FIELDS: readonly Fields[] = [
  "cpu",
  "load1",
  "memUsed",
  "memTotal",
  "swapUsed",
  "diskUsed",
  "diskTotal",
  "netRx",
  "netTx",
  "rss",
  "heap",
  "loopLagMs",
  "rpm",
  "errors4xx",
  "errors5xx",
  "p50",
  "p95",
  "p99",
];

const emptySeries = (stepMs: number, at: number[]): MetricSeries => {
  const blank = () => at.map(() => null);
  return {
    stepMs,
    at,
    cpu: blank(),
    load1: blank(),
    memUsed: blank(),
    memTotal: blank(),
    swapUsed: blank(),
    diskUsed: blank(),
    diskTotal: blank(),
    netRx: blank(),
    netTx: blank(),
    rss: blank(),
    heap: blank(),
    loopLagMs: blank(),
    rpm: blank(),
    errors4xx: blank(),
    errors5xx: blank(),
    p50: blank(),
    p95: blank(),
    p99: blank(),
  };
};

/** The step of each range's chart: a minute for the hour, as the minute rows are, then wider for a day and a week. */
const DB_STEP_MS: Record<Range, number> = { "1h": 60_000, "24h": 5 * 60_000, "7d": 60 * 60_000 };

const bucketsOf = (stepMs: number, ms: number, now: number) => {
  const out: number[] = [];
  for (let at = Math.floor((now - ms) / stepMs) * stepMs; at <= now; at += stepMs) out.push(at);
  return out;
};

/** The readings of this process, in memory, as one chart: each bucket is the rollup of the readings that fell in it. */
export function seriesFromPoints(
  points: readonly Point[],
  range: Range,
  now = Date.now(),
): MetricSeries {
  const stepMs = DB_STEP_MS[range];
  const at = bucketsOf(stepMs, RANGE_SPEC[range].ms, now);
  const out = emptySeries(stepMs, at);
  const slot = new Map(at.map((t, i) => [t, i]));
  const groups = new Map<number, Point[]>();
  for (const p of points) {
    const key = Math.floor(p.at / stepMs) * stepMs;
    if (!slot.has(key)) continue;
    const g = groups.get(key);
    if (g) g.push(p);
    else groups.set(key, [p]);
  }
  for (const [key, group] of groups) {
    const i = slot.get(key)!;
    const row = minuteRow(group);
    out.cpu[i] = row.cpu;
    out.load1[i] = row.load1;
    out.memUsed[i] = row.memUsed;
    out.memTotal[i] = row.memTotal;
    out.swapUsed[i] = row.swapUsed;
    out.diskUsed[i] = row.diskUsed;
    out.diskTotal[i] = row.diskTotal;
    out.netRx[i] = row.netRx;
    out.netTx[i] = row.netTx;
    out.rss[i] = row.rss;
    out.heap[i] = row.heap;
    out.loopLagMs[i] = row.loopLagMs;
    out.rpm[i] = row.requests;
    out.errors4xx[i] = row.errors4xx;
    out.errors5xx[i] = row.errors5xx;
    out.p50[i] = row.p50;
    out.p95[i] = row.p95;
    out.p99[i] = row.p99;
  }
  return out;
}

/** Two charts of the same moments: what `top` has wins, and `base` fills the gaps. */
export function overlay(base: MetricSeries, top: MetricSeries): MetricSeries {
  const out = { ...base };
  for (const f of FIELDS) out[f] = base[f].map((v, i) => top[f][i] ?? v);
  return out;
}

type Deps = {
  db: Database;
  sampler: Sampler;
  http: HttpStats;
  logs: LogBuffer;
  work: WorkStats;
  instanceId: () => string | undefined;
  containers?: () => Promise<ContainerReport>;
  database?: () => Promise<DatabaseStats>;
};

export function createServerMonitor(deps: Deps) {
  const queue = memo(10_000, () => deps.work.queue());
  const database = memo(
    10_000,
    deps.database ?? (() => readDatabaseStats(deps.db, poolOf(deps.db))),
  );
  const containers = memo(10_000, deps.containers ?? (() => listContainers()));
  const instances = memo(5_000, () => deps.work.instances());

  /** The minute rows of one instance, averaged into the range's buckets. */
  async function seriesFromDatabase(instance: string, range: Range, now: number) {
    const stepMs = DB_STEP_MS[range];
    const at = bucketsOf(stepMs, RANGE_SPEC[range].ms, now);
    const out = emptySeries(stepMs, at);
    const slot = new Map(at.map((t, i) => [t, i]));
    const since = new Date(at[0]!).toISOString();
    const rows = await deps.db.execute<Record<string, number | string | null>>(sql`
      select floor(extract(epoch from at) * 1000 / ${stepMs})::bigint as b,
             avg(cpu)::float8 as cpu, avg(load1)::float8 as load1,
             avg(mem_used)::float8 as "memUsed", max(mem_total)::float8 as "memTotal", avg(swap_used)::float8 as "swapUsed",
             avg(disk_used)::float8 as "diskUsed", max(disk_total)::float8 as "diskTotal",
             avg(net_rx)::float8 as "netRx", avg(net_tx)::float8 as "netTx",
             avg(rss)::float8 as rss, avg(heap)::float8 as heap, max(loop_lag_ms)::float8 as "loopLagMs",
             avg(requests)::float8 as rpm, avg(errors_4xx)::float8 as "errors4xx", avg(errors_5xx)::float8 as "errors5xx",
             avg(p50_ms)::float8 as p50, avg(p95_ms)::float8 as p95, max(p99_ms)::float8 as p99
      from zetta.server_metric_sample
      where instance_id = ${instance}::uuid and at >= ${since}::timestamptz
      group by 1 order by 1`);
    for (const row of rows.rows) {
      const i = slot.get(Number(row.b) * stepMs);
      if (i === undefined) continue;
      for (const f of FIELDS) {
        const v = row[f];
        out[f][i] = v === null || v === undefined ? null : Number(v);
      }
    }
    return out;
  }

  return {
    async overview() {
      const point = deps.sampler.latest() ?? null;
      const host = deps.sampler.host();
      const id = deps.instanceId();
      const [list, q, db] = await Promise.all([instances(), queue(), database().catch(() => null)]);
      const self = list.find((i) => i.id === id) ?? null;
      const proc = readProcess();
      return {
        instance: self
          ? {
              id: self.id,
              name: self.name,
              role: self.role,
              version: self.version,
              startedAt: self.startedAt,
            }
          : null,
        host: { ...hostFacts(), loadavg: host?.loadavg ?? null, disks: host?.disks ?? [] },
        process: proc,
        now: point,
        queue: q,
        database: db
          ? {
              sizeBytes: db.sizeBytes,
              maxConnections: db.maxConnections,
              connections: db.backends,
              cacheHit: db.cacheHit,
            }
          : null,
        instances: list.filter((i) => i.state === "live").length,
      };
    },

    /**
     * The history charts. The hour of this process is its minute rows with what it has read in memory laid over them, so a chart is not
     * empty for an hour after a restart or an update; everything else comes from the minute rows.
     */
    async series(range: Range, instance?: string, now = Date.now()): Promise<MetricSeries> {
      const own = deps.instanceId();
      if (range === "1h" && (!instance || instance === own)) {
        const live = seriesFromPoints(deps.sampler.points(), range, now);
        if (!own) return live;
        const saved = await seriesFromDatabase(own, range, now).catch(() => undefined);
        return saved ? overlay(saved, live) : live;
      }
      const target = instance ?? own;
      if (!target)
        return emptySeries(
          DB_STEP_MS[range],
          bucketsOf(DB_STEP_MS[range], RANGE_SPEC[range].ms, now),
        );
      return seriesFromDatabase(target, range, now);
    },

    http: () => ({ routes: deps.http.routes(), latency: deps.http.latency() }),

    async work(range: Range) {
      const [series, q, list] = await Promise.all([deps.work.series(range), queue(), instances()]);
      return { series, queue: q, units: unitStatuses(), instances: list as InstanceRow[] };
    },

    database,
    containers,

    logs: (query: {
      level?: "debug" | "info" | "warn" | "error";
      q?: string;
      before?: number;
      limit: number;
    }) => deps.logs.read(query),
    logSize: () => deps.logs.size(),
  };
}

export type ServerMonitor = ReturnType<typeof createServerMonitor>;
