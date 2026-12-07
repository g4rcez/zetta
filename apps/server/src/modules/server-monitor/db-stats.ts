/**
 * How the database is doing, read with the app's own database role and nothing more. The app's connections run as a restricted role, so
 * this uses only what that role may see: the database-wide counters of `pg_stat_database`, the size, the app's tables, and the counters
 * of the app's own connection pool. Another session's state or query is not visible to that role (Postgres hides it), so the page does not
 * show sessions or running queries; it does not borrow a stronger role to do so.
 */
import type { Database } from "@zetta/db";
import { sql } from "@zetta/db/query";

/** The app's own pool of connections: how many are open, idle and waiting for one, against its limit. */
export type PoolStats = { max: number; total: number; idle: number; waiting: number };

export type DatabaseStats = {
  version: string;
  sizeBytes: number;
  /** What Postgres allows in all. */
  maxConnections: number;
  /** Connections open to this database now, from every client. */
  backends: number;
  pool: PoolStats | null;
  /** 0 to 100: the share of reads served from memory. Null before any read. */
  cacheHit: number | null;
  commits: number;
  rollbacks: number;
  deadlocks: number;
  tables: { name: string; bytes: number; rows: number }[];
};

/** The counters of the pool behind `db`. Null when the handle is not a pool (a test double). */
export function poolOf(db: unknown): PoolStats | null {
  const pool = (db as { $client?: Record<string, unknown> }).$client;
  const count = (key: string) =>
    typeof pool?.[key] === "number" ? (pool[key] as number) : undefined;
  const total = count("totalCount");
  const idle = count("idleCount");
  const waiting = count("waitingCount");
  const max = (pool?.options as { max?: number } | undefined)?.max;
  if (total === undefined || idle === undefined || waiting === undefined || max === undefined)
    return null;
  return { max, total, idle, waiting };
}

export async function readDatabaseStats(
  db: Pick<Database, "execute">,
  pool: PoolStats | null = null,
): Promise<DatabaseStats> {
  const [head, tables] = await Promise.all([
    db.execute<{
      version: string;
      size: number;
      max: number;
      backends: number;
      hit: number;
      read: number;
      commits: number;
      rollbacks: number;
      deadlocks: number;
    }>(sql`
      select split_part(version(), ' on ', 1) as version,
             pg_database_size(current_database())::float8 as size,
             current_setting('max_connections')::int as max,
             coalesce(d.numbackends, 0)::int as backends,
             coalesce(d.blks_hit, 0)::float8 as hit,
             coalesce(d.blks_read, 0)::float8 as read,
             coalesce(d.xact_commit, 0)::float8 as commits,
             coalesce(d.xact_rollback, 0)::float8 as rollbacks,
             coalesce(d.deadlocks, 0)::float8 as deadlocks
      from pg_stat_database d where d.datname = current_database()`),
    db.execute<{ name: string; bytes: number; rows: number }>(sql`
      select relname as name, pg_total_relation_size(relid)::float8 as bytes, n_live_tup::float8 as rows
      from pg_stat_user_tables where schemaname = 'zetta' order by 2 desc limit 10`),
  ]);
  const h = head.rows[0];
  const reads = (h?.hit ?? 0) + (h?.read ?? 0);
  return {
    version: h?.version ?? "",
    sizeBytes: h?.size ?? 0,
    maxConnections: h?.max ?? 0,
    backends: Number(h?.backends ?? 0),
    pool,
    cacheHit: reads > 0 ? ((h?.hit ?? 0) / reads) * 100 : null,
    commits: h?.commits ?? 0,
    rollbacks: h?.rollbacks ?? 0,
    deadlocks: h?.deadlocks ?? 0,
    tables: tables.rows.map((r) => ({
      name: r.name,
      bytes: Number(r.bytes),
      rows: Number(r.rows),
    })),
  };
}
