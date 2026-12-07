import { isUuid, searchText } from "../shared/search-params";

/**
 * The Server page keeps its view in the URL: the tab, how far back the charts reach, which server process the history is of, and the
 * filter over the log. Defaults are left out, so the plain address is the default view. Pure, so the route and the tests share it.
 */
export const SERVER_TABS = [
  "overview",
  "traffic",
  "bots",
  "database",
  "containers",
  "logs",
] as const;
export type ServerTab = (typeof SERVER_TABS)[number];
export const SERVER_RANGES = ["1h", "24h", "7d"] as const;
export type ServerRange = (typeof SERVER_RANGES)[number];
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type ServerSearch = {
  /** Absent: Overview. */
  tab?: Exclude<ServerTab, "overview">;
  /** Absent: the last hour. */
  range?: Exclude<ServerRange, "1h">;
  /** The server process the history charts are of. Absent: the one that answers. */
  instance?: string;
  /** Logs: this level and worse. Absent: all. */
  level?: Exclude<LogLevel, "debug">;
  /** Logs: words in the request line or message. */
  q?: string;
};

/** `validateSearch` for the route: anything that is not understood is dropped. */
export function parseServerSearch(raw: Record<string, unknown>): ServerSearch {
  const q = searchText(raw.q, 100);
  return {
    ...(SERVER_TABS.some((t) => t === raw.tab && t !== "overview")
      ? { tab: raw.tab as ServerSearch["tab"] }
      : {}),
    ...(raw.range === "24h" || raw.range === "7d" ? { range: raw.range } : {}),
    ...(isUuid(raw.instance) ? { instance: raw.instance } : {}),
    ...(raw.level === "info" || raw.level === "warn" || raw.level === "error"
      ? { level: raw.level }
      : {}),
    ...(q ? { q } : {}),
  };
}

/** The search after a change: empty values leave the address, so it stays short. */
export function withServerSearch(
  current: ServerSearch,
  patch: Partial<Record<keyof ServerSearch, string | undefined>>,
) {
  return parseServerSearch({ ...current, ...patch });
}

export const tabOf = (s: ServerSearch): ServerTab => s.tab ?? "overview";
export const rangeOf = (s: ServerSearch): ServerRange => s.range ?? "1h";
