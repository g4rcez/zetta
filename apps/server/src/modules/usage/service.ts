/**
 * The Usage page: how many tokens a person's bots used, added up from the run log (`audit_event`, see modules/features/audit.ts).
 * A person reads their own runs; a workspace admin may read everyone's. Counts and names only, never what a run said.
 *
 * What the run log holds decides what this can say:
 * - Tokens are there only for the engines that report them; a run of another engine counts as a run with no tokens.
 * - A run records its engine (`detail`) and not its model. The model shown is the one the bot is set to now for that engine, so a bot
 *   whose model changed shows all its runs under the new one.
 * - `owner_user_id` is the person who asked, which is whose usage this is (not the owner of the account that paid).
 */
import type { Database } from "@zetta/db";
import { and, desc, eq, gte, inArray, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { auditEvent } from "@zetta/db/schema/features";
import type { ActiveActor } from "../identity/access";

export const USAGE_PERIODS = ["7d", "30d", "90d", "12m"] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];
export const USAGE_BUCKETS = ["day", "week", "month"] as const;
export type UsageBucket = (typeof USAGE_BUCKETS)[number];
export const USAGE_GROUPS = ["bot", "model", "person"] as const;
export type UsageGroup = (typeof USAGE_GROUPS)[number];
export const USAGE_SCOPES = ["mine", "all"] as const;
export type UsageScope = (typeof USAGE_SCOPES)[number];

/** The most rows a breakdown sends, biggest first. An aggregate has no pages, so it is cut here. */
export const USAGE_ROW_CAP = 200;
/** The engine of a row that is background learning work, and of a run whose engine was not written down. */
export const LEARNING_ENGINE = "learning";
export const UNKNOWN_ENGINE = "unknown";

export type UsageTokens = {
  runs: number;
  /** Runs whose engine reported tokens. */
  reportedRuns: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  /** What the runs cost in US dollars, as the engine reported it (only Claude Code does); on a subscription account it is notional. */
  costUsd: number;
  /** Runs whose engine reported a cost: the rest are counted as runs but add nothing here, never a guess. */
  costedRuns: number;
};
export type UsageRow = UsageTokens & {
  /** The bot or the person; null for runs with no bot, and for a model row. */
  id: string | null;
  /** The name of the bot or the person; null when it is gone, and for a model row. */
  name: string | null;
  /** Model rows only: the engine that ran, `learning` or `unknown`. */
  engine: string | null;
  /** Model rows only: the model the bot is set to for that engine now; null when it uses the engine's default or cannot be told. */
  model: string | null;
};
export type UsageReport = {
  period: UsagePeriod;
  bucket: UsageBucket;
  scope: UsageScope;
  group: UsageGroup;
  /** The first moment counted (midnight UTC) and the moment it was read. */
  from: string;
  to: string;
  totals: UsageTokens;
  /** One value per bucket; `buckets` are the first day of each (YYYY-MM-DD, UTC), oldest first. */
  series: {
    buckets: string[];
    input: number[];
    output: number[];
    cacheRead: number[];
    cacheWrite: number[];
  };
  rows: UsageRow[];
  /** `top`: there were more than `USAGE_ROW_CAP` rows and only the biggest are here. */
  listed: "all" | "top";
};

export class UsageError extends Error {
  constructor(public readonly code: "FORBIDDEN") {
    super(code);
  }
}

const DAY_MS = 86_400_000;
const PERIOD_DAYS = { "7d": 7, "30d": 30, "90d": 90 } as const;
const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/** The bars a period shows when the address does not say: days up to a month, weeks for a quarter, months for a year. */
export const defaultBucket = (period: UsagePeriod): UsageBucket =>
  period === "12m" ? "month" : period === "90d" ? "week" : "day";

/**
 * The days a period covers, in UTC, ending with today: `from` is midnight of the first one. `buckets` are the first day of each bar; a
 * week starts on Monday, and the first week or month may begin before `from` (it then holds only the days from `from` on).
 */
export function usageWindow(period: UsagePeriod, bucket: UsageBucket, now = Date.now()) {
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const t = new Date(today);
  const from =
    period === "12m"
      ? Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 11, 1)
      : today - (PERIOD_DAYS[period] - 1) * DAY_MS;
  const buckets: string[] = [];
  if (bucket === "month") {
    const f = new Date(from);
    for (let m = 0; ; m++) {
      const at = Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + m, 1);
      if (at > today) break;
      buckets.push(day(at));
    }
  } else {
    const step = bucket === "week" ? 7 * DAY_MS : DAY_MS;
    // Monday of the week `from` is in: getUTCDay() is 0 for Sunday.
    const first = bucket === "week" ? from - ((new Date(from).getUTCDay() + 6) % 7) * DAY_MS : from;
    for (let at = first; at <= today; at += step) buckets.push(day(at));
  }
  return { from: new Date(from), buckets };
}

const utc = sql`${auditEvent.createdAt} at time zone 'UTC'`;
/** The first day of the bar a run falls in. Written out per bucket (no parameter inside), so it can be grouped by. */
const BUCKET_OF = {
  day: sql<string>`to_char(date_trunc('day', ${utc}), 'YYYY-MM-DD')`,
  week: sql<string>`to_char(date_trunc('week', ${utc}), 'YYYY-MM-DD')`,
  month: sql<string>`to_char(date_trunc('month', ${utc}), 'YYYY-MM-DD')`,
} as const;

const sum = (column: unknown) => sql<number>`coalesce(sum(${column}), 0)::float8`;
const total = sql<number>`coalesce(sum(coalesce(${auditEvent.inputTokens}, 0) + coalesce(${auditEvent.outputTokens}, 0)
  + coalesce(${auditEvent.cacheReadTokens}, 0) + coalesce(${auditEvent.cacheWriteTokens}, 0)), 0)::float8`;
const tokens = {
  runs: sql<number>`count(*)::int`,
  // An engine that reports tokens always reports the output.
  reportedRuns: sql<number>`count(${auditEvent.outputTokens})::int`,
  input: sum(auditEvent.inputTokens),
  output: sum(auditEvent.outputTokens),
  cacheRead: sum(auditEvent.cacheReadTokens),
  cacheWrite: sum(auditEvent.cacheWriteTokens),
  total,
  cost: sum(auditEvent.costMicroUsd),
  costedRuns: sql<number>`count(${auditEvent.costMicroUsd})::int`,
};
type Raw = Omit<UsageTokens, "costUsd"> & { cost: number };
const numbers = (r: Raw): UsageTokens => ({
  costUsd: Math.round(Number(r.cost)) / 1_000_000,
  costedRuns: Number(r.costedRuns),
  runs: Number(r.runs),
  reportedRuns: Number(r.reportedRuns),
  input: Number(r.input),
  output: Number(r.output),
  cacheRead: Number(r.cacheRead),
  cacheWrite: Number(r.cacheWrite),
  total: Number(r.total),
});

/** The engine a run was on: written in `detail` for a bot's run; learning work has its own word. */
const engineOf = sql<string>`case when ${auditEvent.kind} = 'learning_run' then 'learning' else coalesce(${auditEvent.detail}, 'unknown') end`;
/** The model the run's bot is set to for that engine (its main one, or its fallback). */
const modelOf = sql<string | null>`case when ${auditEvent.kind} <> 'harness_run' then null
  when ${auditEvent.detail} = ${bot.harness} then ${bot.model}
  when ${auditEvent.detail} = ${bot.fallbackHarness} then ${bot.fallbackModel} end`;

export function createUsage(db: Pick<Database, "select">) {
  return {
    /**
     * The usage of `actor` (`mine`) or of everyone in their workspace (`all`, admin only) over `period`. The request already reads
     * one workspace only (packages/db/src/tenant.ts), so `all` is every person of that workspace and no other.
     */
    async report(
      actor: ActiveActor,
      opts: {
        period?: UsagePeriod;
        bucket?: UsageBucket;
        scope?: UsageScope;
        group?: UsageGroup;
        now?: number;
      } = {},
    ): Promise<UsageReport> {
      const period = opts.period ?? "30d";
      const bucket = opts.bucket ?? defaultBucket(period);
      const scope = opts.scope ?? "mine";
      const group = opts.group ?? "bot";
      if (scope === "all" && !actor.isAdmin) throw new UsageError("FORBIDDEN");
      const now = opts.now ?? Date.now();
      const window = usageWindow(period, bucket, now);
      const counted = and(
        inArray(auditEvent.kind, ["harness_run", "learning_run"]),
        gte(auditEvent.createdAt, window.from),
        scope === "all" ? undefined : eq(auditEvent.ownerUserId, actor.userId),
      );
      const bucketOf = BUCKET_OF[bucket];
      const perBucket = db
        .select({ bucket: bucketOf, ...tokens })
        .from(auditEvent)
        .where(counted)
        .groupBy(bucketOf);
      const limit = USAGE_ROW_CAP + 1;
      const none = sql<string | null>`null`;
      const perGroup =
        group === "bot"
          ? db
              .select({
                id: auditEvent.botId,
                name: bot.name,
                engine: none,
                model: none,
                ...tokens,
              })
              .from(auditEvent)
              .leftJoin(bot, eq(bot.id, auditEvent.botId))
              .where(counted)
              .groupBy(auditEvent.botId, bot.name)
              .orderBy(desc(total), auditEvent.botId)
              .limit(limit)
          : group === "person"
            ? db
                .select({
                  id: auditEvent.ownerUserId,
                  name: user.name,
                  engine: none,
                  model: none,
                  ...tokens,
                })
                .from(auditEvent)
                .leftJoin(user, eq(user.id, auditEvent.ownerUserId))
                .where(counted)
                .groupBy(auditEvent.ownerUserId, user.name)
                .orderBy(desc(total), auditEvent.ownerUserId)
                .limit(limit)
            : db
                .select({ id: none, name: none, engine: engineOf, model: modelOf, ...tokens })
                .from(auditEvent)
                .leftJoin(bot, eq(bot.id, auditEvent.botId))
                .where(counted)
                .groupBy(engineOf, modelOf)
                .orderBy(desc(total), engineOf, modelOf)
                .limit(limit);
      const [bars, grouped] = await Promise.all([perBucket, perGroup]);

      const index = new Map(window.buckets.map((b, i) => [b, i]));
      const zeros = () => window.buckets.map(() => 0);
      const series = {
        buckets: window.buckets,
        input: zeros(),
        output: zeros(),
        cacheRead: zeros(),
        cacheWrite: zeros(),
      };
      const totals: UsageTokens = {
        runs: 0,
        reportedRuns: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
        costUsd: 0,
        costedRuns: 0,
      };
      for (const bar of bars) {
        const n = numbers(bar);
        for (const key of Object.keys(totals) as (keyof UsageTokens)[]) totals[key] += n[key];
        const i = index.get(bar.bucket);
        if (i === undefined) continue;
        series.input[i]! += n.input;
        series.output[i]! += n.output;
        series.cacheRead[i]! += n.cacheRead;
        series.cacheWrite[i]! += n.cacheWrite;
      }
      return {
        period,
        bucket,
        scope,
        group,
        from: window.from.toISOString(),
        to: new Date(now).toISOString(),
        totals,
        series,
        rows: grouped.slice(0, USAGE_ROW_CAP).map((r) => ({
          id: r.id,
          name: r.name,
          engine: r.engine,
          model: r.model,
          ...numbers(r),
        })),
        listed: grouped.length > USAGE_ROW_CAP ? "top" : "all",
      };
    },
  };
}

export type Usage = ReturnType<typeof createUsage>;

/** A cell that a spreadsheet would run as a formula is written as text; quotes, commas and line breaks are quoted. */
function cell(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

const GROUP_COLUMNS = {
  bot: ["bot_id", "bot"],
  person: ["person_id", "person"],
  model: ["engine", "model"],
} as const satisfies Record<UsageGroup, readonly [string, string]>;

/** The rows of a report as a CSV file: the same rows the page lists, in the same order. Column names are fixed English words. */
export function usageCsv(report: Pick<UsageReport, "group" | "rows">): string {
  const header = [
    ...GROUP_COLUMNS[report.group],
    "runs",
    "runs_with_tokens",
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "total_tokens",
    "runs_with_cost",
    "cost_usd",
  ];
  const lines = report.rows.map((r) =>
    [
      ...(report.group === "model" ? [r.engine, r.model] : [r.id, r.name]),
      r.runs,
      r.reportedRuns,
      r.input,
      r.output,
      r.cacheRead,
      r.cacheWrite,
      r.total,
      r.costedRuns,
      r.costUsd,
    ]
      .map(cell)
      .join(","),
  );
  return [header.join(","), ...lines].join("\r\n") + "\r\n";
}
