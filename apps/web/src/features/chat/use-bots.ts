/**
 * Reading the bots. The list comes a page at a time, so no screen holds every bot:
 * - a list loads more as it goes, a picker searches with `?q=` (`useBotPicker`);
 * - a bot shown by its id (an avatar, a name, a ticked box) is named in `keep`: one that no loaded page holds is read by id;
 * - the chief is asked for by kind, and counts come from the summary.
 *
 * Every read is under `["bots", …]`. Writes go through `bot-cache.ts`.
 */
import {
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";
import { useMemo, useState } from "react";

import {
  callPage,
  fetchAllPages,
  flatItems,
  pageInfiniteOptions,
  withQuery,
  type Pages,
} from "@/lib/page";
import { STATIC } from "@/lib/query-policy";
import { useDebounced } from "../search/use-debounced";
import { isUuid } from "../shared/search-params";
import { ApiError, call, chatClient, type Bot, type BotCounts } from "./chat-client";

/** What narrows or orders the list, as `GET /api/bots` takes it. */
export type BotFilters = {
  q?: string | undefined;
  /** `card`: name, role and description. `handle`: the start of the name without spaces, as typed after `@`. */
  search?: "card" | "handle" | undefined;
  kind?: "chief" | "specialist" | undefined;
  owner?: "me" | undefined;
  setup?: "ready" | undefined;
  harness?: string | undefined;
  /** The latest chat first (the sidebar). Without it, oldest first. */
  order?: "recent" | undefined;
};

export const botKeys = {
  list: ["bots", "list"] as const,
  one: ["bots", "one"] as const,
  named: ["bots", "named"] as const,
  summary: ["bots", "summary"] as const,
  all: ["bots", "all"] as const,
};

const handleOf = (name: string) => name.replace(/\s+/g, "").toLowerCase();

type Waiter = { resolve: (bot: Bot | null) => void; reject: (error: unknown) => void };
let waiting = new Map<string, Waiter[]>();

/** Asks for the waiting ids together, a page of ids at a time. An id the person cannot see answers null. */
function readWaiting() {
  const batch = waiting;
  waiting = new Map();
  const ids = [...batch.keys()];
  for (let at = 0; at < ids.length; at += PAGE_LIMIT_MAX) {
    const chunk = ids.slice(at, at + PAGE_LIMIT_MAX);
    const answer = (each: (waiter: Waiter, id: string) => void) =>
      chunk.forEach((id) => batch.get(id)!.forEach((waiter) => each(waiter, id)));
    callPage<Bot>("/api/bots", { ids: chunk.join(","), limit: PAGE_LIMIT_MAX }).then(
      ({ items }) => {
        const found = new Map(items.map((b) => [b.id, b]));
        answer((waiter, id) => waiter.resolve(found.get(id) ?? null));
      },
      (error) => answer((waiter) => waiter.reject(error)),
    );
  }
}

/** One bot by id. The ids asked for in one turn of the event loop share a request. */
const loadBot = (id: string) =>
  new Promise<Bot | null>((resolve, reject) => {
    if (!waiting.size) setTimeout(readWaiting, 0);
    waiting.set(id, [...(waiting.get(id) ?? []), { resolve, reject }]);
  });

export const botQueries = {
  list: (filters: BotFilters = {}) => ({
    ...pageInfiniteOptions<Bot>([...botKeys.list, filters], "/api/bots", filters),
    ...STATIC,
  }),
  /** Null: there is no such bot for this person. */
  one: (id: string) =>
    queryOptions({
      queryKey: [...botKeys.one, id] as const,
      queryFn: (): Promise<Bot | null> => loadBot(id),
      ...STATIC,
    }),
  /** The bot of this name (spaces and case aside), or null: for a text that carries a name and no id. */
  named: (name: string) =>
    queryOptions({
      queryKey: [...botKeys.named, name] as const,
      queryFn: (): Promise<Bot | null> =>
        callPage<Bot>("/api/bots", { q: name, search: "handle", limit: PAGE_LIMIT_MAX }).then(
          ({ items }) =>
            items.find((b) => b.name === name) ??
            items.find((b) => handleOf(b.name) === handleOf(name)) ??
            null,
        ),
      ...STATIC,
    }),
  summary: (q = "") =>
    queryOptions({
      queryKey: [...botKeys.summary, q] as const,
      queryFn: () =>
        call<BotCounts>(withQuery("/api/bots/summary", { q, search: q ? "card" : undefined })),
      ...STATIC,
    }),
  /** Every bot. Only for the teams canvas, which draws the whole graph. */
  all: () =>
    queryOptions({
      queryKey: botKeys.all,
      queryFn: () => fetchAllPages<Bot>("/api/bots"),
      ...STATIC,
    }),
};

/** A bot that a loaded list or an earlier read holds, without asking the server. */
export function cachedBot(qc: QueryClient, id: string): Bot | undefined {
  const one = qc.getQueryData<Bot | null>([...botKeys.one, id]);
  if (one !== undefined) return one ?? undefined;
  for (const [, data] of qc.getQueriesData<Pages<Bot>>({ queryKey: botKeys.list })) {
    const found = flatItems(data).find((b) => b.id === id);
    if (found) return found;
  }
  return qc.getQueryData<Bot[]>(botKeys.all)?.find((b) => b.id === id);
}

const NONE: Bot[] = [];
const NO_IDS: readonly string[] = [];
const NO_FILTERS: BotFilters = {};
const CHIEF: BotFilters = { kind: "chief" };

/** A bot once, in the order first seen: a list ordered by activity can shift between two pages. */
const unique = (bots: Bot[]) => [...new Map(bots.map((b) => [b.id, b])).values()];

/** Module level, so react-query hands out the same array until a page changes. */
const flatten = (data: Pages<Bot>) => ({ bots: unique(flatItems(data)), pages: data.pages.length });
const oldestFirst = (a: Bot, b: Bot) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "");
const readById = (results: UseQueryResult<Bot | null>[]) => ({
  bots: results.flatMap((r) => (r.data ? [r.data] : [])).sort(oldestFirst),
  reading: results.some((r) => r.isPending && r.fetchStatus !== "idle"),
});

/** The ids worth asking for: the ones that are bot ids, once each. */
const wanted = (ids: readonly (string | null | undefined)[]) => [...new Set(ids.filter(isUuid))];

/**
 * The loaded pages of the list, plus the bots named in `keep`: the ones a screen must show whatever page they are on (the one chosen,
 * the ones ticked, the ones named by what is on screen).
 */
export function useBots(
  keep: readonly (string | null | undefined)[] = NO_IDS,
  filters: BotFilters = NO_FILTERS,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const qc = useQueryClient();
  const list = useInfiniteQuery({
    ...botQueries.list(filters),
    enabled,
    select: flatten,
    // The list stays on screen while a search is on its way.
    placeholderData: keepPreviousData,
  });
  const paged = list.data?.bots;
  const missing = paged ? wanted(keep).filter((id) => !paged.some((b) => b.id === id)) : [];
  const found = useQueries({
    queries: missing.map((id) => ({
      ...botQueries.one(id),
      enabled,
      retry: false,
      // A bot that another list or a search already holds shows at once, so a chosen name does not blank while the answer comes.
      initialData: () => cachedBot(qc, id),
    })),
    combine: readById,
  });
  const bots = useMemo(
    () => (!paged ? NONE : found.bots.length ? [...paged, ...found.bots] : paged),
    [paged, found.bots],
  );
  const byId = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  return {
    bots,
    byId,
    /** The first page has answered. */
    listed: !!paged,
    /** The first page and every kept bot have answered. */
    loaded: !!paged && !found.reading,
    /** What shows is the answer to the filters before these. */
    stale: list.isPlaceholderData,
    error: list.error,
    /** More than one page: worth a search box. */
    long: (list.data?.pages ?? 0) > 1 || list.hasNextPage,
    hasMore: list.hasNextPage,
    loadingMore: list.isFetchingNextPage,
    more: () => void list.fetchNextPage(),
  };
}
export type BotPages = ReturnType<typeof useBots>;

/** Only the bots named, for the places that show a bot by its id and offer no list. No request without an id. */
export function useBotsById(ids: readonly (string | null | undefined)[]) {
  const found = useQueries({
    queries: wanted(ids).map((id) => ({ ...botQueries.one(id), retry: false })),
    combine: readById,
  });
  const byId = useMemo(() => new Map(found.bots.map((b) => [b.id, b])), [found.bots]);
  return { bots: found.bots, byId, loaded: !found.reading };
}

/** The bots a text names without an id. No request for an empty list. */
export function useBotsByName(names: readonly string[]) {
  const found = useQueries({
    queries: [...new Set(names)]
      .filter((name) => name.trim().length > 0 && name.length <= 100)
      .map((name) => ({ ...botQueries.named(name), retry: false })),
    combine: readById,
  });
  return found.bots;
}

/** One bot: from a loaded list, else read by id. `loaded` with no `bot` means there is no such bot for this person. */
export function useBot(id: string | null | undefined) {
  const qc = useQueryClient();
  const valid = isUuid(id);
  const query = useQuery({
    ...botQueries.one(id ?? ""),
    queryFn: () =>
      chatClient.bot(id!).catch((error): null => {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }),
    enabled: valid,
    initialData: () => (id ? cachedBot(qc, id) : undefined),
    retry: false,
  });
  return {
    bot: query.data ?? undefined,
    loaded: !valid || query.isSuccess || query.isError,
    error: query.error,
  };
}

/** The person's chief (their own, or the one shared with them). The server makes one on the first visit. */
export function useChief({ enabled = true }: { enabled?: boolean } = {}) {
  const list = useInfiniteQuery({ ...botQueries.list(CHIEF), enabled, select: flatten });
  return { chief: list.data?.bots[0], loaded: !!list.data, error: list.error };
}

/**
 * The bots of a picker: a page at a time, the server searching what is typed. `keep` names the ones chosen, so they stay on screen. The
 * search is the picker's own state, not a filter of the page, so it stays out of the address.
 */
export function useBotPicker(
  filters: BotFilters = NO_FILTERS,
  keep: readonly (string | null | undefined)[] = NO_IDS,
  options?: { enabled?: boolean },
) {
  const [q, setQ] = useState("");
  const typed = useDebounced(q.trim(), 200);
  const pages = useBots(keep, typed ? { ...filters, q: typed } : filters, options);
  return { ...pages, q, setQ };
}
