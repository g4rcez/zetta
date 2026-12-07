import { queryOptions } from "@tanstack/react-query";

import { call } from "../chat/chat-client";
import type { LogLevel, ServerRange } from "./server-search";

/** A reading every few seconds; what `GET /api/server/overview` says about this process and the machine under it. */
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

export type QueueDepth = Record<
  "pending" | "running" | "failed" | "merged" | "sent" | "held",
  number
>;

export type InstanceRole = "all" | "api" | "worker";
export type InstanceState = "live" | "dead" | "stopped";
export type InstanceRow = {
  id: string;
  name: string;
  role: InstanceRole;
  version: string | null;
  startedAt: string;
  heartbeatAt: string;
  state: InstanceState;
};

export type Overview = {
  instance: {
    id: string;
    name: string;
    role: InstanceRole;
    version: string | null;
    startedAt: string;
  } | null;
  host: {
    hostname: string;
    platform: string;
    release: string;
    cores: number;
    uptimeSeconds: number;
    runtime: string;
    pid: number;
    loadavg: [number, number, number] | null;
    disks: { path: string; used: number; total: number }[];
  };
  process: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
    external: number;
    uptimeSeconds: number;
  };
  now: Point | null;
  queue: QueueDepth;
  database: {
    sizeBytes: number;
    maxConnections: number;
    connections: number;
    cacheHit: number | null;
  } | null;
  instances: number;
};

type Column = (number | null)[];
export type MetricSeries = {
  stepMs: number;
  at: number[];
  cpu: Column;
  load1: Column;
  memUsed: Column;
  memTotal: Column;
  swapUsed: Column;
  diskUsed: Column;
  diskTotal: Column;
  netRx: Column;
  netTx: Column;
  rss: Column;
  heap: Column;
  loopLagMs: Column;
  rpm: Column;
  errors4xx: Column;
  errors5xx: Column;
  p50: Column;
  p95: Column;
  p99: Column;
};

export type RouteRow = {
  route: string;
  requests: number;
  errors4xx: number;
  errors5xx: number;
  p50: number | null;
  p95: number | null;
};

export type HttpReport = {
  routes: RouteRow[];
  latency: {
    edgesMs: number[];
    counts: number[];
    p50: number | null;
    p95: number | null;
    p99: number | null;
    requests: number;
  };
};

export type WorkSeries = {
  stepMs: number;
  buckets: number[];
  turnsOk: number[];
  turnsFailed: number[];
  turnsOther: number[];
  tokensInput: number[];
  tokensOutput: number[];
  tokensCache: number[];
};

export type UnitStatus = {
  name: string;
  runs: number;
  failures: number;
  lastRunAt: string | null;
  lastMs: number | null;
  lastError: string | null;
};

export type WorkReport = {
  series: WorkSeries;
  queue: QueueDepth;
  units: UnitStatus[];
  instances: InstanceRow[];
};

export type PoolStats = { max: number; total: number; idle: number; waiting: number };
export type DatabaseReport = {
  version: string;
  sizeBytes: number;
  maxConnections: number;
  backends: number;
  pool: PoolStats | null;
  cacheHit: number | null;
  commits: number;
  rollbacks: number;
  deadlocks: number;
  tables: { name: string; bytes: number; rows: number }[];
};

export type ContainerKind = "run" | "browser" | "playground" | "firecrawl" | "vm";
export type ContainerRow = {
  id: string;
  name: string;
  kind: ContainerKind;
  image: string | null;
  state: string;
  status: string | null;
  createdAt: string | null;
  cpuPercent: number | null;
  memUsed: number | null;
  memLimit: number | null;
};
export type ContainerAvailability = "ok" | "unavailable";
export type ContainerReason = "no-engine" | "timeout" | "failed";
export type ContainerPage = {
  items: ContainerRow[];
  nextCursor: string | null;
  engine: string | null;
  availability: ContainerAvailability;
  reason?: ContainerReason;
};

export type LogEntry = {
  seq: number;
  at: string;
  level: LogLevel;
  method: string | null;
  path: string | null;
  status: number | null;
  durationMs: number | null;
  message: string | null;
};
export type LogPage = { items: LogEntry[]; nextCursor: string | null; buffered: number };

const query = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== "") search.set(k, String(v));
  const text = search.toString();
  return text ? `?${text}` : "";
};

export const serverApi = {
  overview: () => call<Overview>("/api/server/overview"),
  series: (range: ServerRange, instance?: string) =>
    call<MetricSeries>(`/api/server/series${query({ range, instance })}`),
  http: () => call<HttpReport>("/api/server/http"),
  work: (range: ServerRange) => call<WorkReport>(`/api/server/work${query({ range })}`),
  database: () => call<DatabaseReport>("/api/server/database"),
  containers: () => call<ContainerPage>(`/api/server/containers${query({ limit: 100 })}`),
  logs: (filter: {
    level?: LogLevel | undefined;
    q?: string | undefined;
    cursor?: string | undefined;
  }) => call<LogPage>(`/api/server/logs${query({ limit: 100, ...filter })}`),
};

/** How often each panel asks again. The hour of this process moves every few seconds; a day or a week only every half minute. */
const LIVE_MS = 5_000;
const SLOW_MS = 30_000;
const everyFor = (range: ServerRange) => (range === "1h" ? LIVE_MS : SLOW_MS);

/** Nothing is kept: a monitor shows what is true now, and a stale chart is worse than none. */
const FRESH = { staleTime: 0, gcTime: 60_000 } as const;

export const serverQueries = {
  overview: () =>
    queryOptions({
      queryKey: ["server", "overview"],
      queryFn: serverApi.overview,
      refetchInterval: LIVE_MS,
      ...FRESH,
    }),
  series: (range: ServerRange, instance?: string) =>
    queryOptions({
      queryKey: ["server", "series", range, instance ?? null],
      queryFn: () => serverApi.series(range, instance),
      refetchInterval: everyFor(range),
      ...FRESH,
    }),
  http: () =>
    queryOptions({
      queryKey: ["server", "http"],
      queryFn: serverApi.http,
      refetchInterval: 10_000,
      ...FRESH,
    }),
  work: (range: ServerRange) =>
    queryOptions({
      queryKey: ["server", "work", range],
      queryFn: () => serverApi.work(range),
      refetchInterval: 15_000,
      ...FRESH,
    }),
  database: () =>
    queryOptions({
      queryKey: ["server", "database"],
      queryFn: serverApi.database,
      refetchInterval: 10_000,
      ...FRESH,
    }),
  containers: () =>
    queryOptions({
      queryKey: ["server", "containers"],
      queryFn: serverApi.containers,
      refetchInterval: 10_000,
      ...FRESH,
    }),
  logs: (filter: { level?: LogLevel | undefined; q?: string | undefined }, paused: boolean) =>
    queryOptions({
      queryKey: ["server", "logs", filter.level ?? null, filter.q ?? null],
      queryFn: () => serverApi.logs(filter),
      refetchInterval: paused ? false : 3_000,
      ...FRESH,
    }),
};
