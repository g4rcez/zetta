import { HardDrivesIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { PageFrame, PageHeader } from "@/components/page-header";
import { useTranslation } from "@/i18n";
import { cn } from "@zetta/ui/lib/utils";
import { errorMessage } from "../chat/chat-client";
import { Loading } from "../shared/ui";
import { useIsAdmin } from "../updates/updates-api";
import { BotsTab } from "./bots-tab";
import { ContainersTab } from "./containers-tab";
import { DatabaseTab } from "./database-tab";
import { percentColumn } from "./derive";
import {
  formatBytes,
  formatCount,
  formatDuration,
  formatMs,
  formatValue,
  lastValue,
} from "./format";
import { LogsTab } from "./logs-tab";
import { OverviewTab } from "./overview-tab";
import { serverQueries, type InstanceRow, type MetricSeries, type Overview } from "./server-api";
import {
  rangeOf,
  SERVER_RANGES,
  SERVER_TABS,
  tabOf,
  withServerSearch,
  type ServerRange,
  type ServerSearch,
  type ServerTab,
} from "./server-search";
import { Tile, TileGrid } from "./tiles";
import { TrafficTab } from "./traffic-tab";

/** The value of a figure that is a worry past this share, or this delay. */
const HIGH_PERCENT = 90;
const SLOW_LOOP_MS = 200;

const TAB_KEY = {
  overview: "tabs.overview",
  traffic: "tabs.traffic",
  bots: "tabs.bots",
  database: "tabs.database",
  containers: "tabs.containers",
  logs: "tabs.logs",
} as const satisfies Record<ServerTab, string>;
const RANGE_KEY = {
  "1h": "range.1h",
  "24h": "range.24h",
  "7d": "range.7d",
} as const satisfies Record<ServerRange, string>;

/** The tabs that read the history, so the range applies to them. */
const RANGED: readonly ServerTab[] = ["overview", "traffic", "bots"];

const pill = (active: boolean) =>
  cn(
    "rounded-md px-3 py-1.5 text-sm whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring",
    active
      ? "bg-accent font-medium text-primary"
      : "text-muted-foreground hover:bg-muted hover:text-foreground",
  );

function TabLinks({ search }: { search: ServerSearch }) {
  const { t } = useTranslation(["server"]);
  const current = tabOf(search);
  return (
    <nav
      aria-label={t("tabs.label")}
      className="-mx-1 flex gap-1 overflow-x-auto px-1 [scrollbar-width:none]"
    >
      {SERVER_TABS.map((tab) => (
        <Link
          key={tab}
          to="/server"
          search={withServerSearch(search, {
            tab: tab === "overview" ? undefined : tab,
            level: undefined,
            q: undefined,
          })}
          // Only the link that equals the view is current (the router would also mark every link whose search is part of it).
          activeOptions={{ exact: true }}
          aria-current={tab === current ? "page" : undefined}
          className={pill(tab === current)}
        >
          {t(TAB_KEY[tab])}
        </Link>
      ))}
    </nav>
  );
}

function RangeLinks({ search }: { search: ServerSearch }) {
  const { t } = useTranslation(["server"]);
  const current = rangeOf(search);
  return (
    <nav aria-label={t("range.label")} className="flex gap-1">
      {SERVER_RANGES.map((range) => (
        <Link
          key={range}
          to="/server"
          search={withServerSearch(search, { range: range === "1h" ? undefined : range })}
          replace
          activeOptions={{ exact: true }}
          aria-current={range === current ? "page" : undefined}
          className={pill(range === current)}
        >
          {t(RANGE_KEY[range])}
        </Link>
      ))}
    </nav>
  );
}

/** Which server process the history is of, when more than one is running. The live panels are always of the one that answers. */
function InstanceLinks({
  search,
  instances,
  answering,
}: {
  search: ServerSearch;
  instances: InstanceRow[];
  answering: string | undefined;
}) {
  const { t } = useTranslation(["server"]);
  const live = instances.filter((i) => i.state === "live");
  if (live.length < 2) return null;
  const current = search.instance ?? answering;
  return (
    <nav aria-label={t("instance.label")} className="flex flex-wrap items-center gap-1">
      <span className="pr-1 text-xs text-muted-foreground">{t("instance.history")}</span>
      {live.map((i) => (
        <Link
          key={i.id}
          to="/server"
          search={withServerSearch(search, { instance: i.id === answering ? undefined : i.id })}
          replace
          activeOptions={{ exact: true }}
          aria-current={i.id === current ? "page" : undefined}
          className={pill(i.id === current)}
        >
          {i.name}
        </Link>
      ))}
    </nav>
  );
}

function OverviewTiles({
  overview,
  spark,
}: {
  overview: Overview | undefined;
  spark: MetricSeries | undefined;
}) {
  const { t } = useTranslation(["server"]);
  const now = overview?.now ?? null;
  const memPercent = now && now.memTotal > 0 ? (now.memUsed / now.memTotal) * 100 : null;
  const disk = overview?.host.disks[0];
  const diskPercent = disk && disk.total > 0 ? (disk.used / disk.total) * 100 : null;
  const rpm = spark ? lastValue(spark.rpm) : null;
  const e5xx = spark ? lastValue(spark.errors5xx) : null;
  const p95 = spark ? lastValue(spark.p95) : null;
  const load = overview?.host.loadavg;
  const dash = "–";
  return (
    <TileGrid>
      <Tile
        label={t("tiles.cpu")}
        value={now?.cpu == null ? dash : formatValue("percent", now.cpu)}
        note={
          load
            ? t("tiles.cpuNote", {
                load: formatValue("number", load[0]),
                cores: overview?.host.cores ?? 0,
              })
            : undefined
        }
        values={spark?.cpu}
        tone={(now?.cpu ?? 0) >= HIGH_PERCENT ? "alert" : "normal"}
      />
      <Tile
        label={t("tiles.memory")}
        value={memPercent === null ? dash : formatValue("percent", memPercent)}
        note={
          now
            ? t("tiles.of", { used: formatBytes(now.memUsed), total: formatBytes(now.memTotal) })
            : undefined
        }
        values={spark ? percentColumn(spark.memUsed, spark.memTotal) : undefined}
        tone={(memPercent ?? 0) >= HIGH_PERCENT ? "alert" : "normal"}
        colorIndex={3}
      />
      <Tile
        label={t("tiles.disk")}
        value={diskPercent === null ? dash : formatValue("percent", diskPercent)}
        note={
          disk
            ? t("tiles.of", { used: formatBytes(disk.used), total: formatBytes(disk.total) })
            : undefined
        }
        values={spark ? percentColumn(spark.diskUsed, spark.diskTotal) : undefined}
        tone={(diskPercent ?? 0) >= HIGH_PERCENT ? "alert" : "normal"}
        colorIndex={4}
      />
      <Tile
        label={t("tiles.uptime")}
        value={overview ? formatDuration(overview.process.uptimeSeconds) : dash}
        note={
          overview
            ? t("tiles.hostUptime", { time: formatDuration(overview.host.uptimeSeconds) })
            : undefined
        }
      />
      <Tile
        label={t("tiles.requests")}
        value={rpm === null ? dash : formatCount(rpm)}
        note={p95 === null ? t("tiles.perMinute") : t("tiles.p95", { time: formatMs(p95) })}
        values={spark?.rpm}
        colorIndex={2}
      />
      <Tile
        label={t("tiles.errors")}
        value={e5xx === null ? dash : formatCount(e5xx)}
        note={t("tiles.perMinute")}
        values={spark?.errors5xx}
        tone={(e5xx ?? 0) > 0 ? "alert" : "normal"}
        colorIndex={8}
      />
      <Tile
        label={t("tiles.loop")}
        value={now ? formatMs(now.loopLagMs) : dash}
        note={t("tiles.loopNote")}
        values={spark?.loopLagMs}
        tone={(now?.loopLagMs ?? 0) >= SLOW_LOOP_MS ? "alert" : "normal"}
        colorIndex={7}
      />
      <Tile
        label={t("tiles.turns")}
        value={overview ? formatCount(overview.queue.running) : dash}
        note={
          overview
            ? t("tiles.waiting", {
                count: overview.queue.pending,
                formatted: formatCount(overview.queue.pending),
              })
            : undefined
        }
        colorIndex={3}
      />
      <Tile
        label={t("tiles.database")}
        value={overview?.database ? formatBytes(overview.database.sizeBytes) : dash}
        note={
          overview?.database
            ? t("tiles.connections", {
                used: formatCount(overview.database.connections),
                max: formatCount(overview.database.maxConnections),
              })
            : undefined
        }
        colorIndex={7}
      />
    </TileGrid>
  );
}

function Failed({ error }: { error: unknown }) {
  const { t } = useTranslation(["server"]);
  return <Alert theme="danger">{errorMessage(error, t("page.error"))}</Alert>;
}

/** Overview and Traffic read the history of the chosen range. */
function HistoryPanel({
  tab,
  search,
  series,
  overview,
}: {
  tab: "overview" | "traffic";
  search: ServerSearch;
  series: MetricSeries;
  overview: Overview | undefined;
}) {
  const range = rangeOf(search);
  const http = useQuery({ ...serverQueries.http(), enabled: tab === "traffic" });
  if (tab === "overview") return <OverviewTab series={series} overview={overview} range={range} />;
  return <TrafficTab series={series} http={http.data} range={range} />;
}

function BotsPanel({ range }: { range: ServerRange }) {
  const work = useQuery(serverQueries.work(range));
  if (work.isError) return <Failed error={work.error} />;
  if (!work.data) return <Loading />;
  return <BotsTab work={work.data} range={range} />;
}

function DatabasePanel() {
  const database = useQuery(serverQueries.database());
  if (database.isError) return <Failed error={database.error} />;
  if (!database.data) return <Loading />;
  return <DatabaseTab report={database.data} />;
}

function ContainersPanel() {
  const containers = useQuery(serverQueries.containers());
  if (containers.isError) return <Failed error={containers.error} />;
  if (!containers.data) return <Loading />;
  return <ContainersTab page={containers.data} />;
}

function Body({
  search,
  setSearch,
  series,
  overview,
}: {
  search: ServerSearch;
  setSearch: ServerPageProps["setSearch"];
  series: MetricSeries | undefined;
  overview: Overview | undefined;
}) {
  const tab = tabOf(search);
  if (tab === "database") return <DatabasePanel />;
  if (tab === "containers") return <ContainersPanel />;
  if (tab === "logs") return <LogsTab search={search} setSearch={setSearch} enabled />;
  if (tab === "bots") return <BotsPanel range={rangeOf(search)} />;
  if (!series) return <Loading />;
  return <HistoryPanel tab={tab} search={search} series={series} overview={overview} />;
}

export type ServerPageProps = {
  search: ServerSearch;
  /** Writes the filter to the address. `replace` for typing; a choice adds a history entry. */
  setSearch: (
    patch: Partial<Record<keyof ServerSearch, string | undefined>>,
    replace: boolean,
  ) => void;
};

function Lede({ overview }: { overview: Overview | undefined }) {
  const { t } = useTranslation(["server"]);
  const self = overview?.instance;
  if (!overview) return t("page.lede");
  return t("page.answering", {
    name: self?.name ?? overview.host.hostname,
    host: overview.host.hostname,
    system: `${overview.host.platform} ${overview.host.release}`,
    runtime: overview.host.runtime,
  });
}

export function ServerPage({ search, setSearch }: ServerPageProps) {
  const { t } = useTranslation(["server"]);
  const admin = useIsAdmin();
  const range = rangeOf(search);
  const tab = tabOf(search);
  const overview = useQuery({ ...serverQueries.overview(), enabled: admin });
  const series = useQuery({ ...serverQueries.series(range, search.instance), enabled: admin });
  // The small lines in the tiles are the last hour, whatever range the charts show.
  const hour = useQuery({
    ...serverQueries.series("1h", search.instance),
    enabled: admin && range !== "1h",
  });
  const instances = useQuery({
    ...serverQueries.work(range),
    enabled: admin && (overview.data?.instances ?? 0) > 1,
  });
  const spark = range === "1h" ? series.data : hour.data;
  const ranged = RANGED.includes(tab);
  let body: ReactNode = null;
  if (admin) {
    if (overview.isError && !overview.data) body = <Failed error={overview.error} />;
    else if (ranged && series.isError && !series.data) body = <Failed error={series.error} />;
    else
      body = (
        <Body search={search} setSearch={setSearch} series={series.data} overview={overview.data} />
      );
  }
  return (
    <PageFrame>
      <PageHeader
        icon={HardDrivesIcon}
        title={t("page.title")}
        lede={<Lede overview={overview.data} />}
      />
      {!admin ? (
        <p className="text-sm text-pretty text-muted-foreground">{t("page.adminOnly")}</p>
      ) : (
        <>
          <OverviewTiles overview={overview.data} spark={spark} />
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b pb-2">
            <TabLinks search={search} />
            {ranged ? <RangeLinks search={search} /> : null}
          </div>
          {ranged ? (
            <InstanceLinks
              search={search}
              instances={instances.data?.instances ?? []}
              answering={overview.data?.instance?.id}
            />
          ) : null}
          {body}
        </>
      )}
    </PageFrame>
  );
}
