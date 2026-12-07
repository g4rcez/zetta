import { sql } from "drizzle-orm";
import { bigint, index, integer, jsonb, real, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { zetta } from "./pg-schema";

/**
 * One row per running server process. A process writes `heartbeat_at` from the database clock every few seconds; work that names a
 * dead instance (no heartbeat for a while, or `stopped_at` set) is recovered by the others, and work of a live instance is left alone.
 */
export const serverInstance = zetta.table(
  "server_instance",
  {
    id: uuid("id").primaryKey(),
    /** Operator-facing name (`ZETTA_INSTANCE_NAME`, default host:port). A new process with the name of a stopped one replaces it. */
    name: text("name").notNull(),
    role: text("role", { enum: ["all", "api", "worker"] }).notNull(),
    version: text("version"),
    /** Where another instance can reach this one (reserved for proxying a request to the owner of a turn). */
    internalUrl: text("internal_url"),
    capabilities: jsonb("capabilities"),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).defaultNow().notNull(),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
  },
  (t) => [
    index("server_instance_live_idx")
      .on(t.heartbeatAt)
      .where(sql`${t.stoppedAt} is null`),
    index("server_instance_name_idx").on(t.name),
  ],
);

/**
 * One reading a minute of how a server process and its machine are doing (modules/server-monitor), for the charts of the Server page
 * that reach back further than the hour the process keeps in memory. Kept seven days. Numbers only: no request, person or workspace.
 * Not workspace-scoped: it describes the server, like `server_instance`. Rows of an instance that is gone age out with the rest.
 */
export const serverMetricSample = zetta.table(
  "server_metric_sample",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    instanceId: uuid("instance_id").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    /** CPU use of the machine, 0 to 100. */
    cpu: real("cpu"),
    load1: real("load1"),
    memUsed: bigint("mem_used", { mode: "number" }).notNull(),
    memTotal: bigint("mem_total", { mode: "number" }).notNull(),
    swapUsed: bigint("swap_used", { mode: "number" }).notNull(),
    diskUsed: bigint("disk_used", { mode: "number" }),
    diskTotal: bigint("disk_total", { mode: "number" }),
    /** Bytes a second over the minute; null where the platform has no counters. */
    netRx: real("net_rx"),
    netTx: real("net_tx"),
    /** This process: resident memory, V8 heap in use, and the worst event-loop delay of the minute (ms). */
    rss: bigint("rss", { mode: "number" }).notNull(),
    heap: bigint("heap", { mode: "number" }).notNull(),
    loopLagMs: real("loop_lag_ms").notNull(),
    /** What this process answered in the minute. */
    requests: integer("requests").notNull(),
    errors4xx: integer("errors_4xx").notNull(),
    errors5xx: integer("errors_5xx").notNull(),
    p50Ms: real("p50_ms"),
    p95Ms: real("p95_ms"),
    p99Ms: real("p99_ms"),
  },
  (t) => [index("server_metric_sample_instance_at_idx").on(t.instanceId, t.at)],
);

/** Better Auth's rate limit counters (`rateLimit.storage: "database"`), shared by every instance. Rows are keyed by client address and path. */
export const rateLimit = zetta.table("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/**
 * The key pair browsers seal credentials to (see @zetta/core/sealed-transport), one per hour. The private half is sealed under the
 * connection key that already protects stored secrets, so every instance can open a body sealed to a key another instance made.
 */
export const transportKey = zetta.table("transport_key", {
  kid: text("kid").primaryKey(),
  publicJwk: jsonb("public_jwk").notNull(),
  privateSealed: text("private_sealed").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
