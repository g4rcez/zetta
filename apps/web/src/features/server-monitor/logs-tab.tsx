import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { cn } from "@zetta/ui/lib/utils";
import { errorMessage } from "../chat/chat-client";
import { formatCount, formatMoment, formatMs } from "./format";
import { serverApi, serverQueries, type LogEntry } from "./server-api";
import { withServerSearch, type LogLevel, type ServerSearch } from "./server-search";
import { Card } from "./tiles";

const LEVEL_PILLS = [undefined, "info", "warn", "error"] as const;
const LEVEL_KEY = {
  debug: "logs.levels.debug",
  info: "logs.levels.info",
  warn: "logs.levels.warn",
  error: "logs.levels.error",
} as const satisfies Record<LogLevel, string>;
const PILL_KEY = {
  all: "logs.pills.all",
  info: "logs.pills.info",
  warn: "logs.pills.warn",
  error: "logs.pills.error",
} as const;

const LEVEL_CLASS: Record<LogLevel, string> = {
  debug: "text-muted-foreground",
  info: "text-muted-foreground",
  warn: "text-[var(--viz-4)]",
  error: "text-destructive",
};

function LogLine({ entry }: { entry: LogEntry }) {
  const { t } = useTranslation(["server"]);
  return (
    <li className="grid grid-cols-[auto_3.5rem_minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 border-t px-3 py-1.5 font-mono text-xs first:border-t-0">
      <time dateTime={entry.at} className="text-muted-foreground tabular-nums">
        {formatMoment(entry.at)}
      </time>
      <span className={cn("font-medium", LEVEL_CLASS[entry.level])}>
        {t(LEVEL_KEY[entry.level])}
      </span>
      <span className="min-w-0 break-all">
        {entry.method ? <span className="text-muted-foreground">{entry.method} </span> : null}
        {entry.path ?? ""}
        {entry.message ? <span className="block text-destructive">{entry.message}</span> : null}
      </span>
      <span className="text-right tabular-nums text-muted-foreground">
        {entry.status ?? ""}
        {entry.durationMs !== null ? ` · ${formatMs(entry.durationMs)}` : ""}
      </span>
    </li>
  );
}

function LevelPills({ search }: { search: ServerSearch }) {
  const { t } = useTranslation(["server"]);
  return (
    <nav aria-label={t("logs.level")} className="flex flex-wrap gap-1">
      {LEVEL_PILLS.map((level) => {
        const active = search.level === level;
        return (
          <Link
            key={level ?? "all"}
            to="/server"
            search={withServerSearch(search, { level })}
            replace
            activeOptions={{ exact: true }}
            aria-current={active ? "page" : undefined}
            className={cn(
              "rounded-md px-2.5 py-1 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring",
              active
                ? "bg-accent font-medium text-primary"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {t(PILL_KEY[level ?? "all"])}
          </Link>
        );
      })}
    </nav>
  );
}

type Older = { key: string; items: LogEntry[]; cursor: string | null | undefined };

/**
 * The newest log entries of the server process that answers, kept in its memory (the last two thousand). It follows the log every few
 * seconds. Loading older entries stops the following, because a list that moves under the reader loses its place.
 */
export function LogsTab({
  search,
  setSearch,
  enabled,
}: {
  search: ServerSearch;
  setSearch: (
    patch: Partial<Record<keyof ServerSearch, string | undefined>>,
    replace: boolean,
  ) => void;
  enabled: boolean;
}) {
  const { t } = useTranslation(["server", "common"]);
  const [paused, setPaused] = useState(false);
  const [draft, setDraft] = useState(search.q ?? "");
  const [older, setOlder] = useState<Older>({ key: "", items: [], cursor: undefined });
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  useEffect(() => setDraft(search.q ?? ""), [search.q]);

  const filter = { level: search.level, q: search.q };
  const key = `${filter.level ?? ""}|${filter.q ?? ""}`;
  const extra = older.key === key ? older : { key, items: [], cursor: undefined };
  const following = !paused && extra.items.length === 0;
  const logs = useQuery({ ...serverQueries.logs(filter, !following), enabled });

  const entries = logs.data ? [...logs.data.items, ...extra.items] : [];
  const cursor = extra.cursor === undefined ? logs.data?.nextCursor : extra.cursor;

  async function loadOlder() {
    if (!cursor) return;
    setLoading(true);
    setFailure(undefined);
    try {
      const page = await serverApi.logs({ ...filter, cursor });
      setOlder({ key, items: [...extra.items, ...page.items], cursor: page.nextCursor });
    } catch (e) {
      setFailure(errorMessage(e, t("logs.error")));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <LevelPills search={search} />
        <Input
          type="search"
          value={draft}
          aria-label={t("logs.search")}
          placeholder={t("logs.search")}
          className="w-64 max-w-full"
          onChange={(e) => {
            setDraft(e.target.value);
            setSearch({ q: e.target.value }, true);
          }}
        />
        <div className="ml-auto flex items-center gap-3">
          {logs.data ? (
            <span className="text-xs text-muted-foreground">
              {t("logs.buffered", {
                count: logs.data.buffered,
                formatted: formatCount(logs.data.buffered),
              })}
            </span>
          ) : null}
          {extra.items.length > 0 ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setOlder({ key, items: [], cursor: undefined })}
            >
              {t("logs.backToLive")}
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setPaused((p) => !p)}>
              {paused ? t("logs.resume") : t("logs.pause")}
            </Button>
          )}
        </div>
      </div>
      <Card>
        {logs.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(logs.error, t("logs.error"))}
          </p>
        ) : !logs.data ? (
          <p className="text-sm text-muted-foreground">{t("common:loading")}</p>
        ) : entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("logs.empty")}</p>
        ) : (
          <ul
            aria-label={t("logs.title")}
            className="m-0 list-none overflow-hidden rounded-lg border p-0"
          >
            {entries.map((entry) => (
              <LogLine key={entry.seq} entry={entry} />
            ))}
          </ul>
        )}
        {failure ? (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        ) : null}
        {cursor ? (
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void loadOlder()}>
            {loading ? t("common:loading") : t("logs.older")}
          </Button>
        ) : null}
      </Card>
    </div>
  );
}
