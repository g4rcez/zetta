import { useTranslation } from "@/i18n";
import { formatBytes, formatCount, formatValue } from "./format";
import type { DatabaseReport } from "./server-api";
import { BarList, Card, Tile, TileGrid, type BarRow } from "./tiles";

/** Where the connections are close to the limit the database allows. */
const CROWDED = 0.9;

function PoolCard({ report }: { report: DatabaseReport }) {
  const { t } = useTranslation(["server"]);
  const pool = report.pool;
  if (!pool)
    return (
      <Card title={t("database.pool")}>
        <p className="text-sm text-muted-foreground">{t("database.poolUnavailable")}</p>
      </Card>
    );
  const rows: BarRow[] = [
    {
      id: "busy",
      label: t("database.poolBusy"),
      value: pool.total - pool.idle,
      display: formatCount(pool.total - pool.idle),
    },
    {
      id: "idle",
      label: t("database.poolIdle"),
      value: pool.idle,
      display: formatCount(pool.idle),
    },
    {
      id: "waiting",
      label: t("database.poolWaiting"),
      value: pool.waiting,
      display: formatCount(pool.waiting),
      tone: pool.waiting > 0 ? "alert" : "normal",
    },
  ];
  return (
    <Card title={t("database.pool")} aside={t("database.poolOf", { max: formatCount(pool.max) })}>
      <BarList rows={rows} max={Math.max(1, pool.max)} />
    </Card>
  );
}

function TablesCard({ report }: { report: DatabaseReport }) {
  const { t } = useTranslation(["server"]);
  const rows: BarRow[] = report.tables.map((table) => ({
    id: table.name,
    label: <code className="text-xs">{table.name}</code>,
    value: table.bytes,
    display: t("database.tableSize", {
      size: formatBytes(table.bytes),
      rows: formatCount(table.rows),
    }),
    colorIndex: 7,
  }));
  return (
    <Card title={t("database.tables")} aside={t("database.tablesAside")}>
      {rows.length ? (
        <BarList rows={rows} />
      ) : (
        <p className="text-sm text-muted-foreground">{t("database.none")}</p>
      )}
    </Card>
  );
}

/** How Postgres is doing, as the app's own database role sees it: size, connections, memory hits, the biggest tables and the app's pool. */
export function DatabaseTab({ report }: { report: DatabaseReport }) {
  const { t } = useTranslation(["server"]);
  const crowded = report.maxConnections > 0 && report.backends / report.maxConnections >= CROWDED;
  return (
    <div className="space-y-4">
      <p className="m-0 text-xs text-muted-foreground">
        <code>{report.version}</code>
      </p>
      <TileGrid>
        <Tile label={t("database.size")} value={formatBytes(report.sizeBytes)} />
        <Tile
          label={t("database.connections")}
          value={formatCount(report.backends)}
          note={t("database.connectionsOf", { max: formatCount(report.maxConnections) })}
          tone={crowded ? "alert" : "normal"}
        />
        <Tile
          label={t("database.cache")}
          value={report.cacheHit === null ? "–" : formatValue("percent", report.cacheHit)}
          note={t("database.cacheNote")}
        />
        <Tile
          label={t("database.transactions")}
          value={formatCount(report.commits)}
          note={t("database.rolledBack", {
            count: report.rollbacks,
            formatted: formatCount(report.rollbacks),
          })}
        />
        <Tile
          label={t("database.deadlocks")}
          value={formatCount(report.deadlocks)}
          tone={report.deadlocks > 0 ? "alert" : "normal"}
        />
      </TileGrid>
      <div className="grid gap-4 lg:grid-cols-2">
        <PoolCard report={report} />
        <TablesCard report={report} />
      </div>
    </div>
  );
}
