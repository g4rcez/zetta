import { useTranslation } from "@/i18n";
import { relativeTime } from "../shared/relative-time";
import { formatBytes, formatCount, formatValue } from "./format";
import type { ContainerPage, ContainerReason, ContainerRow, ContainerKind } from "./server-api";
import { BarList, Card, Tile, TileGrid, type BarRow } from "./tiles";

const REASON_KEY = {
  "no-engine": "containers.reason.noEngine",
  timeout: "containers.reason.timeout",
  failed: "containers.reason.failed",
} as const satisfies Record<ContainerReason, string>;

const KIND_KEY = {
  run: "containers.kind.run",
  browser: "containers.kind.browser",
  playground: "containers.kind.playground",
  firecrawl: "containers.kind.firecrawl",
  vm: "containers.kind.vm",
} as const satisfies Record<ContainerKind, string>;

function ContainerLine({ row }: { row: ContainerRow }) {
  const { t } = useTranslation(["server"]);
  const memory =
    row.memUsed === null
      ? "–"
      : row.memLimit
        ? `${formatBytes(row.memUsed)} / ${formatBytes(row.memLimit)}`
        : formatBytes(row.memUsed);
  return (
    <tr className="border-t align-top">
      <td className="max-w-[18rem] break-all px-3 py-2">
        <code className="text-xs">{row.name}</code>
      </td>
      <td className="px-3 py-2 text-muted-foreground">{t(KIND_KEY[row.kind])}</td>
      <td className={row.state === "running" ? "px-3 py-2" : "px-3 py-2 text-muted-foreground"}>
        {row.state}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">
        {row.cpuPercent === null ? "–" : formatValue("percent", row.cpuPercent)}
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{memory}</td>
      <td className="px-3 py-2 text-muted-foreground">
        {row.createdAt ? relativeTime(row.createdAt) : "–"}
      </td>
    </tr>
  );
}

function ContainerTable({ rows }: { rows: ContainerRow[] }) {
  const { t } = useTranslation(["server"]);
  return (
    <div className="max-w-full overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-medium">
              {t("containers.name")}
            </th>
            <th scope="col" className="px-3 py-2 text-left font-medium">
              {t("containers.kindLabel")}
            </th>
            <th scope="col" className="px-3 py-2 text-left font-medium">
              {t("containers.state")}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {t("containers.cpu")}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {t("containers.memory")}
            </th>
            <th scope="col" className="px-3 py-2 text-left font-medium">
              {t("containers.started")}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <ContainerLine key={row.id} row={row} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The containers this install started, from the engine on the host. An engine that is missing or silent is a reason, not an error. */
export function ContainersTab({ page }: { page: ContainerPage }) {
  const { t } = useTranslation(["server"]);
  if (page.availability === "unavailable")
    return (
      <Card title={t("containers.title")}>
        <p className="text-sm text-pretty text-muted-foreground">
          {t(REASON_KEY[page.reason ?? "failed"])}
        </p>
      </Card>
    );
  const running = page.items.filter((c) => c.state === "running");
  const cpu = running.reduce((sum, c) => sum + (c.cpuPercent ?? 0), 0);
  const memory = running.reduce((sum, c) => sum + (c.memUsed ?? 0), 0);
  const byKind: BarRow[] = (Object.keys(KIND_KEY) as ContainerKind[])
    .map((kind) => ({
      id: kind,
      label: t(KIND_KEY[kind]),
      value: running.filter((c) => c.kind === kind).length,
      display: formatCount(running.filter((c) => c.kind === kind).length),
      colorIndex: 1,
    }))
    .filter((row) => row.value > 0);
  return (
    <div className="space-y-4">
      <TileGrid>
        <Tile
          label={t("containers.running")}
          value={formatCount(running.length)}
          note={t("containers.total", {
            count: page.items.length,
            formatted: formatCount(page.items.length),
          })}
        />
        <Tile
          label={t("containers.cpu")}
          value={formatValue("percent", cpu)}
          note={page.engine ?? undefined}
        />
        <Tile label={t("containers.memory")} value={formatBytes(memory)} />
      </TileGrid>
      {byKind.length > 0 ? (
        <Card title={t("containers.byKind")}>
          <BarList rows={byKind} />
        </Card>
      ) : null}
      <Card title={t("containers.title")}>
        {page.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("containers.none")}</p>
        ) : (
          <ContainerTable rows={page.items} />
        )}
      </Card>
    </div>
  );
}
