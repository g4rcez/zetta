import { useTranslation } from "@/i18n";
import { relativeTime } from "../shared/relative-time";
import { formatCount, formatMs, formatMoment } from "./format";
import { MetricChart } from "./metric-chart";
import type { InstanceRow, QueueDepth, UnitStatus, WorkReport } from "./server-api";
import type { ServerRange } from "./server-search";
import { BarList, Card, type BarRow } from "./tiles";

const QUEUE_KEY = {
  running: "bots.queue.running",
  pending: "bots.queue.pending",
  sent: "bots.queue.sent",
  merged: "bots.queue.merged",
  held: "bots.queue.held",
  failed: "bots.queue.failed",
} as const satisfies Record<keyof QueueDepth, string>;
const QUEUE_ORDER = ["running", "pending", "sent", "merged", "held", "failed"] as const;

function QueueCard({ queue }: { queue: QueueDepth }) {
  const { t } = useTranslation(["server"]);
  const rows: BarRow[] = QUEUE_ORDER.map((status) => ({
    id: status,
    label: t(QUEUE_KEY[status]),
    value: queue[status],
    display: formatCount(queue[status]),
    tone: status === "failed" && queue.failed > 0 ? "alert" : "normal",
    colorIndex: status === "running" ? 3 : 1,
  }));
  return (
    <Card title={t("bots.queue.title")} aside={t("bots.queue.aside")}>
      <BarList rows={rows} />
    </Card>
  );
}

function UnitLine({ unit }: { unit: UnitStatus }) {
  const { t } = useTranslation(["server"]);
  return (
    <tr className="border-t align-top">
      <td className="px-3 py-2">
        <code className="text-xs">{unit.name}</code>
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{formatCount(unit.runs)}</td>
      <td className="px-3 py-2 text-right tabular-nums">
        {unit.lastMs === null ? "–" : formatMs(unit.lastMs)}
      </td>
      <td className="px-3 py-2 text-muted-foreground">
        {unit.lastRunAt ? relativeTime(unit.lastRunAt) : t("bots.units.idle")}
      </td>
      <td
        className={
          unit.failures > 0 ? "px-3 py-2 text-destructive" : "px-3 py-2 text-muted-foreground"
        }
      >
        {unit.failures > 0
          ? t("bots.units.failures", {
              count: unit.failures,
              formatted: formatCount(unit.failures),
              error: unit.lastError ?? "",
            })
          : "–"}
      </td>
    </tr>
  );
}

function UnitsCard({ units }: { units: UnitStatus[] }) {
  const { t } = useTranslation(["server"]);
  return (
    <Card title={t("bots.units.title")} aside={t("bots.units.aside")}>
      {units.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("bots.units.none")}</p>
      ) : (
        <div className="max-w-full overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {t("bots.units.name")}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {t("bots.units.runs")}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {t("bots.units.took")}
                </th>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {t("bots.units.last")}
                </th>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {t("bots.units.failed")}
                </th>
              </tr>
            </thead>
            <tbody>
              {units.map((unit) => (
                <UnitLine key={unit.name} unit={unit} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

const INSTANCE_STATE_KEY = {
  live: "bots.instances.live",
  dead: "bots.instances.dead",
  stopped: "bots.instances.stopped",
} as const satisfies Record<InstanceRow["state"], string>;
const ROLE_KEY = {
  all: "bots.instances.roleAll",
  api: "bots.instances.roleApi",
  worker: "bots.instances.roleWorker",
} as const satisfies Record<InstanceRow["role"], string>;

function InstanceLine({ row }: { row: InstanceRow }) {
  const { t } = useTranslation(["server"]);
  return (
    <tr className="border-t align-top">
      <td className="px-3 py-2">{row.name}</td>
      <td className="px-3 py-2 text-muted-foreground">{t(ROLE_KEY[row.role])}</td>
      <td className={row.state === "live" ? "px-3 py-2" : "px-3 py-2 text-destructive"}>
        {t(INSTANCE_STATE_KEY[row.state])}
      </td>
      <td className="px-3 py-2 text-muted-foreground">{relativeTime(row.heartbeatAt)}</td>
      <td className="px-3 py-2 text-muted-foreground">{formatMoment(row.startedAt)}</td>
      <td className="px-3 py-2">
        <code className="text-xs">{row.version ?? "–"}</code>
      </td>
    </tr>
  );
}

function InstancesCard({ instances }: { instances: InstanceRow[] }) {
  const { t } = useTranslation(["server"]);
  return (
    <Card title={t("bots.instances.title")} aside={t("bots.instances.aside")}>
      <div className="max-w-full overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                {t("bots.instances.name")}
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                {t("bots.instances.role")}
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                {t("bots.instances.state")}
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                {t("bots.instances.heartbeat")}
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                {t("bots.instances.started")}
              </th>
              <th scope="col" className="px-3 py-2 text-left font-medium">
                {t("bots.instances.version")}
              </th>
            </tr>
          </thead>
          <tbody>
            {instances.map((row) => (
              <InstanceLine key={row.id} row={row} />
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** What the bots do on this server, over every workspace: turns and tokens over time, the queue, and the background work. */
export function BotsTab({ work, range }: { work: WorkReport; range: ServerRange }) {
  const { t } = useTranslation(["server"]);
  const { series } = work;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <MetricChart
            title={t("bots.turns")}
            at={series.buckets}
            range={range}
            kind="bar"
            stacked
            unit="number"
            series={[
              { id: "ok", label: t("bots.turnsOk"), values: series.turnsOk, color: 3 },
              { id: "failed", label: t("bots.turnsFailed"), values: series.turnsFailed, color: 8 },
              { id: "other", label: t("bots.turnsOther"), values: series.turnsOther, color: 4 },
            ]}
          />
        </Card>
        <Card>
          <MetricChart
            title={t("bots.tokens")}
            at={series.buckets}
            range={range}
            kind="bar"
            stacked
            unit="number"
            series={[
              { id: "input", label: t("bots.tokensInput"), values: series.tokensInput, color: 1 },
              {
                id: "output",
                label: t("bots.tokensOutput"),
                values: series.tokensOutput,
                color: 2,
              },
              { id: "cache", label: t("bots.tokensCache"), values: series.tokensCache, color: 7 },
            ]}
          />
        </Card>
      </div>
      <QueueCard queue={work.queue} />
      <UnitsCard units={work.units} />
      <InstancesCard instances={work.instances} />
    </div>
  );
}
