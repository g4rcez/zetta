import { useTranslation } from "@/i18n";
import { hasValues, percentColumn } from "./derive";
import { formatBytes, formatValue } from "./format";
import { MetricChart } from "./metric-chart";
import type { MetricSeries, Overview } from "./server-api";
import type { ServerRange } from "./server-search";
import { BarList, Card, type BarRow } from "./tiles";

/** Disks that are nearly full say so in the same red as an alert. */
const FULL = 90;

function DiskCard({ disks }: { disks: Overview["host"]["disks"] }) {
  const { t } = useTranslation(["server"]);
  const rows: BarRow[] = disks.map((d) => {
    const percent = d.total > 0 ? (d.used / d.total) * 100 : 0;
    return {
      id: d.path,
      label: <code className="text-xs">{d.path}</code>,
      value: percent,
      display: t("overview.diskUse", {
        used: formatBytes(d.used),
        total: formatBytes(d.total),
        percent: formatValue("percent", percent),
      }),
      tone: percent >= FULL ? "alert" : "normal",
    };
  });
  return (
    <Card title={t("overview.disks")}>
      {rows.length ? (
        <BarList rows={rows} max={100} />
      ) : (
        <p className="text-sm text-muted-foreground">{t("overview.disksUnavailable")}</p>
      )}
    </Card>
  );
}

/** The machine and this process over the chosen range: CPU, memory, disk, network and the event loop. */
export function OverviewTab({
  series,
  overview,
  range,
}: {
  series: MetricSeries;
  overview: Overview | undefined;
  range: ServerRange;
}) {
  const { t } = useTranslation(["server"]);
  const { at } = series;
  const network = hasValues(series.netRx) || hasValues(series.netTx);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <MetricChart
          title={t("overview.cpu")}
          at={at}
          range={range}
          kind="area"
          unit="percent"
          min={0}
          max={100}
          series={[{ id: "cpu", label: t("overview.cpuSeries"), values: series.cpu }]}
        />
      </Card>
      <Card>
        <MetricChart
          title={t("overview.load")}
          at={at}
          range={range}
          kind="line"
          unit="number"
          note={t("overview.loadNote", { cores: overview?.host.cores ?? 0 })}
          series={[{ id: "load1", label: t("overview.loadSeries"), values: series.load1 }]}
        />
      </Card>
      <Card>
        <MetricChart
          title={t("overview.memory")}
          at={at}
          range={range}
          kind="area"
          unit="percent"
          min={0}
          max={100}
          series={[
            {
              id: "mem",
              label: t("overview.memSeries"),
              values: percentColumn(series.memUsed, series.memTotal),
            },
          ]}
        />
      </Card>
      <Card>
        <MetricChart
          title={t("overview.swap")}
          at={at}
          range={range}
          kind="area"
          unit="bytes"
          series={[{ id: "swap", label: t("overview.swapSeries"), values: series.swapUsed }]}
        />
      </Card>
      <Card>
        {network ? (
          <MetricChart
            title={t("overview.network")}
            at={at}
            range={range}
            kind="line"
            unit="bytesPerSecond"
            series={[
              { id: "rx", label: t("overview.received"), values: series.netRx },
              { id: "tx", label: t("overview.sent"), values: series.netTx },
            ]}
          />
        ) : (
          <>
            <h3 className="text-sm font-medium">{t("overview.network")}</h3>
            <p className="text-sm text-muted-foreground">{t("overview.networkUnavailable")}</p>
          </>
        )}
      </Card>
      <DiskCard disks={overview?.host.disks ?? []} />
      <Card>
        <MetricChart
          title={t("overview.process")}
          at={at}
          range={range}
          kind="line"
          unit="bytes"
          series={[
            { id: "rss", label: t("overview.rss"), values: series.rss },
            { id: "heap", label: t("overview.heap"), values: series.heap },
          ]}
        />
      </Card>
      <Card>
        <MetricChart
          title={t("overview.loop")}
          at={at}
          range={range}
          kind="line"
          unit="ms"
          note={t("overview.loopNote")}
          series={[{ id: "lag", label: t("overview.loopSeries"), values: series.loopLagMs }]}
        />
      </Card>
    </div>
  );
}
