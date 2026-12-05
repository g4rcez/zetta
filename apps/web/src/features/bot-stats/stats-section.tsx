import { useQuery } from "@tanstack/react-query";

import { intlLocale, t, useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { ChartView, type AxisData } from "../chat/chart";
import { compact } from "../chat/chart-math";
import type { SectionProps } from "../bot-quality/sections";
import { botStatsQueries, type BotActivity } from "./bot-stats-api";

const dayFormat = () =>
  new Intl.DateTimeFormat(intlLocale(), { month: "short", day: "numeric", timeZone: "UTC" });
const num = (n: number) => new Intl.NumberFormat(intlLocale()).format(n);

function Figure({
  label,
  value,
  note,
}: {
  label: string;
  /** Already formatted: 1,234 or 1.5M. */
  value: string;
  note: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="m-0 text-2xl font-semibold tabular-nums">{value}</dd>
      <dd className="m-0 truncate text-xs text-muted-foreground">{note}</dd>
    </div>
  );
}

const TOKEN_PARTS = [
  { key: "input", labelKey: "botStats:tokens.input" },
  { key: "cacheRead", labelKey: "botStats:tokens.cacheRead" },
  { key: "cacheWrite", labelKey: "botStats:tokens.cacheWrite" },
  { key: "output", labelKey: "botStats:tokens.output" },
] as const;

/** Where the tokens went: one thin bar in four parts, named below with their counts (the bar is never the only cue). */
function TokenUsage({ a }: { a: BotActivity }) {
  const { t } = useTranslation(["botStats"]);
  const tokens = a.tokens;
  const calls = a.calls.last30;
  if (calls === 0) return null;
  if (tokens.reportedCalls === 0)
    return <p className="text-sm text-pretty text-muted-foreground">{t("tokens.notReported")}</p>;
  return (
    <section aria-label={t("tokens.usage")} className="space-y-2">
      <h3 className="text-sm font-medium">{t("tokens.title")}</h3>
      <div
        role="img"
        aria-label={t("tokens.summary", {
          total: num(tokens.total),
          parts: TOKEN_PARTS.map((p) => `${t(p.labelKey)} ${num(tokens[p.key])}`).join(", "),
        })}
        className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted"
      >
        {TOKEN_PARTS.map((p, i) =>
          tokens[p.key] > 0 ? (
            <span
              key={p.key}
              className="h-full min-w-0.5"
              style={{ flex: `${tokens[p.key]} 0 0`, backgroundColor: `var(--viz-${i + 1})` }}
            />
          ) : null,
        )}
      </div>
      <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0 text-xs text-muted-foreground">
        {TOKEN_PARTS.map((p, i) => (
          <li key={p.key} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-2 rounded-full"
              style={{ backgroundColor: `var(--viz-${i + 1})` }}
            />
            {t(p.labelKey)}
            <span className="tabular-nums text-foreground">{compact(tokens[p.key])}</span>
          </li>
        ))}
        <li className="ml-auto tabular-nums">
          {t("tokens.perCall", {
            value: compact(Math.round(tokens.total / tokens.reportedCalls)),
          })}
          {tokens.reportedCalls < calls
            ? ` · ${t("tokens.reported", {
                count: calls,
                reported: num(tokens.reportedCalls),
                formatted: num(calls),
              })}`
            : ""}
        </li>
      </ul>
    </section>
  );
}

/** The bot's volume of work over the last 30 days, as one line per kind of work. */
export function activityChart(a: BotActivity): AxisData {
  const dayLabel = dayFormat();
  return {
    type: "line",
    categories: a.days.map((d) => dayLabel.format(new Date(`${d}T00:00:00Z`))),
    series: [
      { name: t("botStats:chart.calls"), values: a.series.calls },
      { name: t("botStats:chart.messagesSent"), values: a.series.messages },
      { name: t("botStats:chart.routineRuns"), values: a.series.routineRuns },
    ],
  };
}

const hasActivity = (a: BotActivity) =>
  [a.series.calls, a.series.messages, a.series.routineRuns].some((s) => s.some((n) => n > 0));

/** How much a bot works: routines, calls, tokens, messages and tasks, with one chart of the last 30 days. */
export function StatsSection({ bot }: SectionProps) {
  const { t } = useTranslation(["botStats", "common"]);
  const q = useQuery(botStatsQueries.activity(bot.id));
  if (q.isPending) return <p className="text-sm text-muted-foreground">{t("common:loading")}</p>;
  if (q.error || !q.data)
    return (
      <p role="alert" className="text-sm text-destructive">
        {errorMessage(q.error)}
      </p>
    );
  const a = q.data;
  const reported = a.tokens.reportedCalls > 0;
  return (
    <div className="space-y-6">
      {/* As many columns as fit (never a lone fifth figure on a second row at a width that has room for five). */}
      <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-x-6 gap-y-4">
        <Figure
          label={t("tiles.routines")}
          value={num(a.routines.active)}
          note={t("tiles.paused", { count: a.routines.paused, formatted: num(a.routines.paused) })}
        />
        <Figure
          label={t("tiles.calls")}
          value={num(a.calls.last30)}
          note={t("tiles.toolCalls", {
            count: a.calls.toolCalls,
            formatted: num(a.calls.toolCalls),
          })}
        />
        <Figure
          label={t("tiles.tokens")}
          value={reported ? compact(a.tokens.total) : "–"}
          note={
            reported
              ? t("tiles.output", { value: compact(a.tokens.output) })
              : t("tiles.notReported")
          }
        />
        <Figure
          label={t("tiles.messages")}
          value={num(a.messages.sent)}
          note={t("tiles.received", {
            count: a.messages.received,
            formatted: num(a.messages.received),
          })}
        />
        <Figure
          label={t("tiles.openTasks")}
          value={num(a.tasks.open)}
          note={t("tiles.done", { count: a.tasks.done, formatted: num(a.tasks.done) })}
        />
      </dl>
      {hasActivity(a) ? (
        <ChartView fill title={t("chart.title")} chart={activityChart(a)} />
      ) : (
        <p className="text-sm text-muted-foreground">{t("chart.empty")}</p>
      )}
      <TokenUsage a={a} />
    </div>
  );
}
