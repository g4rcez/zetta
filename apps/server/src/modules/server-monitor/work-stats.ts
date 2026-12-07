/**
 * What the bots are doing on this server, added up over every workspace: the queue, the turns and tokens over time, and the server
 * processes. Root sees the numbers of the whole server and never what is inside a workspace (no name, message or bot), so each query
 * counts and groups by a closed value (a status, an outcome) and nothing else.
 */
import { tenant, type Database } from "@zetta/db";
import { sql } from "@zetta/db/query";
import { activeWorkspaces } from "../workspaces/each";
import { DEAD_AFTER_MS } from "../runtime/instance";
import { RANGE_SPEC, type Range } from "./ranges";

export { RANGES, RANGE_SPEC, type Range } from "./ranges";

export type WorkSeries = {
  stepMs: number;
  /** The start of each bucket, epoch milliseconds, oldest first. */
  buckets: number[];
  turnsOk: number[];
  turnsFailed: number[];
  turnsOther: number[];
  tokensInput: number[];
  tokensOutput: number[];
  tokensCache: number[];
};

export type QueueDepth = Record<
  "pending" | "running" | "failed" | "merged" | "sent" | "held",
  number
>;

export type InstanceRow = {
  id: string;
  name: string;
  role: "all" | "api" | "worker";
  version: string | null;
  startedAt: string;
  heartbeatAt: string;
  state: "live" | "dead" | "stopped";
};

const EMPTY_QUEUE: QueueDepth = { pending: 0, running: 0, failed: 0, merged: 0, sent: 0, held: 0 };

export function createWorkStats(db: Database) {
  /** `read` once in each active workspace, one after the other; a workspace that fails counts as nothing. */
  async function eachWorkspace<T>(read: () => Promise<T>): Promise<T[]> {
    const out: T[] = [];
    for (const id of await activeWorkspaces(db)) {
      try {
        out.push(await tenant.run(id, read));
      } catch {
        // One workspace that cannot be read must not blank the page.
      }
    }
    return out;
  }

  async function queue(): Promise<QueueDepth> {
    const total = { ...EMPTY_QUEUE };
    const parts = await eachWorkspace(() =>
      db.execute<{ status: keyof QueueDepth; n: number }>(
        sql`select status, count(*)::int as n from zetta.chat_queue group by status`,
      ),
    );
    for (const part of parts)
      for (const row of part.rows) if (row.status in total) total[row.status] += Number(row.n);
    return total;
  }

  async function series(range: Range, now = Date.now()): Promise<WorkSeries> {
    const { ms, stepMs } = RANGE_SPEC[range];
    const first = Math.floor((now - ms) / stepMs) * stepMs;
    const buckets: number[] = [];
    for (let at = first; at <= now; at += stepMs) buckets.push(at);
    const index = new Map(buckets.map((at, i) => [at, i]));
    const zeros = () => buckets.map(() => 0);
    const out: WorkSeries = {
      stepMs,
      buckets,
      turnsOk: zeros(),
      turnsFailed: zeros(),
      turnsOther: zeros(),
      tokensInput: zeros(),
      tokensOutput: zeros(),
      tokensCache: zeros(),
    };
    const since = new Date(first).toISOString();
    const parts = await eachWorkspace(() =>
      db.execute<{
        b: string;
        outcome: string;
        n: number;
        input: number;
        output: number;
        cache: number;
      }>(sql`
        select floor(extract(epoch from created_at) * 1000 / ${stepMs})::bigint as b, outcome, count(*)::int as n,
               coalesce(sum(input_tokens), 0)::float8 as input,
               coalesce(sum(output_tokens), 0)::float8 as output,
               coalesce(sum(coalesce(cache_read_tokens, 0) + coalesce(cache_write_tokens, 0)), 0)::float8 as cache
        from zetta.audit_event
        where kind = 'harness_run' and created_at >= ${since}::timestamptz
        group by 1, 2`),
    );
    for (const part of parts)
      for (const row of part.rows) {
        const i = index.get(Number(row.b) * stepMs);
        if (i === undefined) continue;
        const n = Number(row.n);
        if (row.outcome === "ok") out.turnsOk[i]! += n;
        else if (row.outcome === "failed" || row.outcome === "timeout") out.turnsFailed[i]! += n;
        else out.turnsOther[i]! += n;
        out.tokensInput[i]! += Number(row.input);
        out.tokensOutput[i]! += Number(row.output);
        out.tokensCache[i]! += Number(row.cache);
      }
    return out;
  }

  /** The server processes of the last day: live ones, and ones that stopped or went quiet. */
  async function instances(): Promise<InstanceRow[]> {
    const rows = await db.execute<{
      id: string;
      name: string;
      role: InstanceRow["role"];
      version: string | null;
      started_at: Date | string;
      heartbeat_at: Date | string;
      stopped_at: Date | string | null;
      age_ms: number;
    }>(sql`
      select id, name, role, version, started_at, heartbeat_at, stopped_at,
             (extract(epoch from now() - heartbeat_at) * 1000)::float8 as age_ms
      from zetta.server_instance
      where stopped_at is null or stopped_at > now() - interval '1 day'
      order by started_at desc limit 50`);
    return rows.rows.map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      version: r.version,
      startedAt: new Date(r.started_at).toISOString(),
      heartbeatAt: new Date(r.heartbeat_at).toISOString(),
      state: r.stopped_at ? "stopped" : Number(r.age_ms) > DEAD_AFTER_MS ? "dead" : "live",
    }));
  }

  return { queue, series, instances };
}

export type WorkStats = ReturnType<typeof createWorkStats>;
