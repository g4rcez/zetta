import { useTranslation } from "@/i18n";
import { okColumn } from "./derive";
import { formatCount, formatMs } from "./format";
import { MetricChart } from "./metric-chart";
import type { HttpReport, MetricSeries, RouteRow } from "./server-api";
import type { ServerRange } from "./server-search";
import { BarList, Card, type BarRow } from "./tiles";

/** The slowest bucket's edge is the last one the server counts: anything slower is counted there too. */
function LatencyCard({ latency }: { latency: HttpReport["latency"] }) {
  const { t } = useTranslation(["server"]);
  const last = latency.edgesMs.length;
  const rows: BarRow[] = latency.counts.map((count, i) => ({
    id: String(i),
    label:
      i === last
        ? t("traffic.slower", { ms: formatMs(latency.edgesMs[last - 1]!) })
        : t("traffic.upTo", { ms: formatMs(latency.edgesMs[i]!) }),
    value: count,
    display: formatCount(count),
    colorIndex: 2,
  }));
  return (
    <Card title={t("traffic.latencyBuckets")} aside={t("traffic.lastHour")}>
      {latency.requests > 0 ? (
        <BarList rows={rows} />
      ) : (
        <p className="text-sm text-muted-foreground">{t("traffic.noRequests")}</p>
      )}
    </Card>
  );
}

function RouteLine({ row }: { row: RouteRow }) {
  return (
    <tr className="border-t align-top">
      <td className="max-w-[28rem] break-all px-3 py-2">
        <code className="text-xs">{row.route}</code>
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{formatCount(row.requests)}</td>
      <td className="px-3 py-2 text-right tabular-nums">{formatCount(row.errors4xx)}</td>
      <td
        className={
          row.errors5xx > 0
            ? "px-3 py-2 text-right tabular-nums text-destructive"
            : "px-3 py-2 text-right tabular-nums"
        }
      >
        {formatCount(row.errors5xx)}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        {row.p50 === null ? "–" : formatMs(row.p50)}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        {row.p95 === null ? "–" : formatMs(row.p95)}
      </td>
    </tr>
  );
}

function RoutesCard({ routes }: { routes: RouteRow[] }) {
  const { t } = useTranslation(["server"]);
  return (
    <Card title={t("traffic.routes")} aside={t("traffic.lastHour")}>
      {routes.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("traffic.noRequests")}</p>
      ) : (
        <div className="max-w-full overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 text-left font-medium">
                  {t("traffic.route")}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {t("traffic.requests")}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {t("traffic.clientErrors")}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {t("traffic.serverErrors")}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {t("traffic.median")}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-medium">
                  {t("traffic.p95")}
                </th>
              </tr>
            </thead>
            <tbody>
              {routes.map((row) => (
                <RouteLine key={row.route} row={row} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/** What the server answered: requests a minute split by outcome, how long they took, and the routes that carry the load. */
export function TrafficTab({
  series,
  http,
  range,
}: {
  series: MetricSeries;
  http: HttpReport | undefined;
  range: ServerRange;
}) {
  const { t } = useTranslation(["server"]);
  const { at } = series;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <MetricChart
            title={t("traffic.perMinute")}
            at={at}
            range={range}
            kind="bar"
            stacked
            unit="number"
            series={[
              {
                id: "ok",
                label: t("traffic.ok"),
                values: okColumn(series.rpm, series.errors4xx, series.errors5xx),
                color: 3,
              },
              { id: "4xx", label: t("traffic.clientErrors"), values: series.errors4xx, color: 4 },
              { id: "5xx", label: t("traffic.serverErrors"), values: series.errors5xx, color: 8 },
            ]}
          />
        </Card>
        <Card>
          <MetricChart
            title={t("traffic.latency")}
            at={at}
            range={range}
            kind="line"
            unit="ms"
            series={[
              { id: "p50", label: t("traffic.median"), values: series.p50 },
              { id: "p95", label: t("traffic.p95"), values: series.p95 },
              { id: "p99", label: t("traffic.p99"), values: series.p99 },
            ]}
          />
        </Card>
      </div>
      {http ? <LatencyCard latency={http.latency} /> : null}
      {http ? <RoutesCard routes={http.routes} /> : null}
    </div>
  );
}
