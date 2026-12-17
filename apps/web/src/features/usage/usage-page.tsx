import { ChartBarIcon, DownloadSimpleIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { BotIdentity } from "@/components/bot-identity";
import { PageFrame, PageHeader } from "@/components/page-header";
import { intlLocale, t, useTranslation } from "@/i18n";
import { cn } from "@zetta/ui/lib/utils";
import { errorMessage } from "../chat/chat-client";
import { useBotsById } from "../chat/use-bots";
import { engineName } from "../engine-accounts/engine-choices";
import { formatCount, formatValue, share } from "../server-monitor/format";
import { MetricChart } from "../server-monitor/metric-chart";
import { Card, Tile } from "../server-monitor/tiles";
import { Loading } from "../shared/ui";
import { exportUrl, usageQueries, type UsageReport, type UsageRow } from "./usage-api";
import {
  USAGE_BARS,
  USAGE_GROUPS,
  USAGE_PERIODS,
  USAGE_SCOPES,
  defaultBars,
  viewOf,
  withUsageSearch,
  type UsageBars,
  type UsageGroup,
  type UsagePeriod,
  type UsageScope,
  type UsageSearch,
  type UsageView,
} from "./usage-search";

const PERIOD_KEY = {
  "7d": "period.7d",
  "30d": "period.30d",
  "90d": "period.90d",
  "12m": "period.12m",
} as const satisfies Record<UsagePeriod, string>;
const BARS_KEY = {
  day: "bars.day",
  week: "bars.week",
  month: "bars.month",
} as const satisfies Record<UsageBars, string>;
const GROUP_KEY = {
  bot: "group.bot",
  model: "group.model",
  person: "group.person",
} as const satisfies Record<UsageGroup, string>;
const SCOPE_KEY = {
  mine: "scope.mine",
  all: "scope.all",
} as const satisfies Record<UsageScope, string>;
const CHART_KEY = {
  day: "chart.day",
  week: "chart.week",
  month: "chart.month",
} as const satisfies Record<UsageBars, string>;
const TABLE_KEY = {
  bot: "table.bot",
  model: "table.model",
  person: "table.person",
} as const satisfies Record<UsageGroup, string>;
/** The four kinds of token, in the order and the color they have everywhere on the page. */
const PARTS = [
  { key: "input", labelKey: "usage:tokens.input", color: 1 },
  { key: "output", labelKey: "usage:tokens.output", color: 2 },
  { key: "cacheRead", labelKey: "usage:tokens.cacheRead", color: 7 },
  { key: "cacheWrite", labelKey: "usage:tokens.cacheWrite", color: 4 },
] as const;

const pill = (active: boolean) =>
  cn(
    "rounded-md px-3 py-1.5 text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring",
    active
      ? "bg-accent font-medium text-primary"
      : "text-muted-foreground hover:bg-muted hover:text-foreground",
  );

/** One filter as a row of links, so each view has an address and Back undoes a choice. */
function FilterLinks<T extends string>({
  label,
  options,
  current,
  labelOf,
  searchFor,
}: {
  label: string;
  options: readonly T[];
  current: T;
  /** The translated name of an option. */
  labelOf: (option: T) => string;
  searchFor: (option: T) => UsageSearch;
}) {
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-1">
      <span className="pr-1 text-xs text-muted-foreground">{label}</span>
      {options.map((option) => (
        <Link
          key={option}
          to="/usage"
          search={searchFor(option)}
          // Only the link that equals the view is current (the router would also mark every link whose search is part of it).
          activeOptions={{ exact: true }}
          aria-current={option === current ? "page" : undefined}
          className={pill(option === current)}
        >
          {labelOf(option)}
        </Link>
      ))}
    </nav>
  );
}

/** The first day of a bar, written for the axis and the tooltip. Days are UTC, as the server counts them. */
function barLabel(bars: UsageBars) {
  const format = new Intl.DateTimeFormat(
    intlLocale(),
    bars === "month"
      ? { month: "short", year: "2-digit", timeZone: "UTC" }
      : { month: "short", day: "numeric", timeZone: "UTC" },
  );
  return (at: number) => format.format(new Date(at));
}

/** Dollars as a person reads them: cents, and four places for what is under a cent. */
const formatCost = (usd: number) =>
  new Intl.NumberFormat(intlLocale(), {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: usd > 0 && usd < 0.01 ? 4 : 2,
    maximumFractionDigits: usd > 0 && usd < 0.01 ? 4 : 2,
  }).format(usd);

function Totals({ report }: { report: UsageReport }) {
  const { t } = useTranslation(["usage"]);
  const { totals } = report;
  return (
    <dl className="m-0 grid grid-cols-2 gap-4 lg:grid-cols-6">
      <div className="col-span-2 lg:col-span-1">
        <Tile
          label={t("tokens.total")}
          value={formatCount(totals.total)}
          note={t("tokens.runs", { count: totals.runs, formatted: formatCount(totals.runs) })}
        />
      </div>
      {PARTS.map((part) => (
        <Tile
          key={part.key}
          label={t(part.labelKey)}
          value={formatCount(totals[part.key])}
          note={
            totals.total > 0
              ? t("tokens.share", {
                  value: formatValue("percent", share(totals[part.key], totals.total)),
                })
              : undefined
          }
          colorIndex={part.color}
        />
      ))}
      <Tile
        label={t("cost.total")}
        value={totals.costedRuns === 0 ? "–" : formatCost(totals.costUsd)}
        note={t("cost.runs", {
          count: totals.costedRuns,
          formatted: formatCount(totals.costedRuns),
        })}
      />
    </dl>
  );
}

/** What the cost column means: where it comes from, and what it is on a subscription. */
function CostNote({ report }: { report: UsageReport }) {
  const { t } = useTranslation(["usage"]);
  if (report.totals.runs === 0) return null;
  return <p className="m-0 text-xs text-pretty text-muted-foreground">{t("cost.note")}</p>;
}

/** Which runs the numbers come from, when some engines did not report tokens. */
function ReportedNote({ report }: { report: UsageReport }) {
  const { t } = useTranslation(["usage"]);
  const { runs, reportedRuns } = report.totals;
  if (runs === 0 || reportedRuns === runs) return null;
  return (
    <p className="m-0 text-xs text-pretty text-muted-foreground">
      {reportedRuns === 0
        ? t("reported.none")
        : t("reported.some", {
            count: runs,
            formatted: formatCount(runs),
            reported: formatCount(reportedRuns),
          })}
    </p>
  );
}

function UsageChart({ report }: { report: UsageReport }) {
  const { t } = useTranslation(["usage"]);
  return (
    <Card>
      <MetricChart
        title={t(CHART_KEY[report.bucket])}
        at={report.series.buckets.map((day) => Date.parse(`${day}T00:00:00Z`))}
        formatAt={barLabel(report.bucket)}
        legend="sum"
        kind="bar"
        stacked
        unit="number"
        series={PARTS.map((part) => ({
          id: part.key,
          label: t(part.labelKey),
          values: report.series[part.key],
          color: part.color,
        }))}
      />
    </Card>
  );
}

/** The name of a model row: the engine, then the model the bot is set to for it. */
function modelName(row: UsageRow) {
  if (row.engine === "learning") return t("usage:table.learning");
  if (row.engine === null || row.engine === "unknown") return t("usage:table.unknownEngine");
  return `${engineName(row.engine)} · ${row.model ?? t("usage:table.defaultModel")}`;
}

function RowName({
  row,
  group,
  bots,
}: {
  row: UsageRow;
  group: UsageGroup;
  bots: ReadonlyMap<string, { id: string; name: string }>;
}) {
  const { t } = useTranslation(["usage"]);
  if (group === "model") return <span>{modelName(row)}</span>;
  if (group === "person") return <span>{row.name ?? t("table.removedPerson")}</span>;
  if (row.id === null) return <span className="text-muted-foreground">{t("table.noBot")}</span>;
  if (row.name === null)
    return <span className="text-muted-foreground">{t("table.removedBot")}</span>;
  return <BotIdentity bot={bots.get(row.id) ?? { id: row.id, name: row.name }} size={24} />;
}

const rowKey = (row: UsageRow, group: UsageGroup) =>
  group === "model" ? `${row.engine ?? ""}/${row.model ?? ""}` : (row.id ?? "none");

function Breakdown({ report, search }: { report: UsageReport; search: UsageSearch }) {
  const { t } = useTranslation(["usage"]);
  const group = report.group;
  // The avatars of the bots listed; a bot this person cannot read keeps the name the server sent.
  const { byId } = useBotsById(group === "bot" ? report.rows.map((row) => row.id) : []);
  const groups = USAGE_GROUPS.filter((g) => g !== "person" || report.scope === "all");
  return (
    <Card>
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <h3 className="text-sm font-medium">{t(TABLE_KEY[group])}</h3>
        <FilterLinks
          label={t("group.label")}
          options={groups}
          current={group}
          labelOf={(g) => t(GROUP_KEY[g])}
          searchFor={(g) => withUsageSearch(search, { group: g === "bot" ? undefined : g })}
        />
      </header>
      {report.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("table.empty")}</p>
      ) : (
        <div className="max-w-full overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {t("table.name")}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {t("table.runs")}
                </th>
                {PARTS.map((part) => (
                  <th key={part.key} scope="col" className="px-3 py-2 text-right font-medium">
                    {t(part.labelKey)}
                  </th>
                ))}
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {t("table.total")}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {t("cost.column")}
                </th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map((row) => (
                <tr key={rowKey(row, group)} className="border-t">
                  <th scope="row" className="max-w-64 px-3 py-2 text-left font-normal">
                    <RowName row={row} group={group} bots={byId} />
                  </th>
                  <td className="px-3 py-2 text-right tabular-nums">{formatCount(row.runs)}</td>
                  {PARTS.map((part) => (
                    <td key={part.key} className="px-3 py-2 text-right tabular-nums">
                      {row.reportedRuns === 0 ? "–" : formatCount(row[part.key])}
                    </td>
                  ))}
                  <td className="px-3 py-2 text-right font-medium tabular-nums">
                    {row.reportedRuns === 0 ? "–" : formatCount(row.total)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {row.costedRuns === 0 ? "–" : formatCost(row.costUsd)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {group === "model" && report.rows.length > 0 ? (
        <p className="m-0 text-xs text-pretty text-muted-foreground">{t("table.modelNote")}</p>
      ) : null}
      {report.listed === "top" ? (
        <p className="m-0 text-xs text-muted-foreground">
          {t("table.top", {
            count: report.rows.length,
            formatted: formatCount(report.rows.length),
          })}
        </p>
      ) : null}
    </Card>
  );
}

function Filters({
  search,
  view,
  admin,
}: {
  search: UsageSearch;
  view: UsageView;
  admin: boolean;
}) {
  const { t } = useTranslation(["usage"]);
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b pb-2">
      {admin ? (
        <FilterLinks
          label={t("scope.label")}
          options={USAGE_SCOPES}
          current={view.scope}
          labelOf={(scope) => t(SCOPE_KEY[scope])}
          searchFor={(scope) =>
            withUsageSearch(search, { scope: scope === "all" ? "all" : undefined })
          }
        />
      ) : null}
      <FilterLinks
        label={t("period.label")}
        options={USAGE_PERIODS}
        current={view.period}
        labelOf={(period) => t(PERIOD_KEY[period])}
        // A new period goes back to its own bars: 12 months by day is rarely what was meant.
        searchFor={(period) =>
          withUsageSearch(search, {
            period: period === "30d" ? undefined : period,
            bars: undefined,
          })
        }
      />
      <FilterLinks
        label={t("bars.label")}
        options={USAGE_BARS}
        current={view.bars}
        labelOf={(bars) => t(BARS_KEY[bars])}
        searchFor={(bars) =>
          withUsageSearch(search, { bars: bars === defaultBars(view.period) ? undefined : bars })
        }
      />
    </div>
  );
}

export type UsagePageProps = {
  /** A workspace admin may look at everyone's usage. */
  isAdmin: boolean;
  /** The view, read from the address: the page loads from it and every filter is a link to another one. */
  search: UsageSearch;
};

/** How many tokens the bots used: totals, a bar per day, week or month, and a table by bot, model or person. */
export function UsagePage({ isAdmin, search }: UsagePageProps) {
  const { t } = useTranslation(["usage"]);
  const view = viewOf(search, isAdmin);
  const report = useQuery(usageQueries.report(view));
  return (
    <PageFrame>
      <PageHeader
        icon={ChartBarIcon}
        title={t("page.title")}
        lede={view.scope === "all" ? t("page.ledeAll") : t("page.lede")}
        actions={
          <a
            href={exportUrl(view)}
            download
            className="inline-flex items-center gap-2 rounded-md border bg-card px-3 py-1.5 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          >
            <DownloadSimpleIcon aria-hidden="true" className="size-4" />
            {t("page.export")}
          </a>
        }
      />
      <Filters search={search} view={view} admin={isAdmin} />
      {report.isError && !report.data ? (
        <Alert theme="danger">{errorMessage(report.error, t("page.error"))}</Alert>
      ) : !report.data ? (
        <Loading />
      ) : (
        <>
          <Totals report={report.data} />
          <ReportedNote report={report.data} />
          <CostNote report={report.data} />
          <UsageChart report={report.data} />
          <Breakdown report={report.data} search={search} />
        </>
      )}
    </PageFrame>
  );
}
