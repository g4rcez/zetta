/**
 * The web side of the list contract: every GET that returns a list answers `{ items, nextCursor }` (`@zetta/core/page`), at most 100
 * items a page. Screens load more as they go; `fetchAllPages` is for the few that must hold a whole set.
 */
import {
  infiniteQueryOptions,
  type InfiniteData,
  type Query,
  type QueryClient,
  type QueryFilters,
  type QueryKey,
} from "@tanstack/react-query";
import { PAGE_LIMIT_MAX, type Page } from "@zetta/core/page";

import { call } from "../features/chat/chat-client";

type Param = string | number | boolean;
export type PageParams = Record<string, Param | readonly Param[] | null | undefined>;

/** `path` with the parameters that have a value. A list repeats its name. */
export function withQuery(path: string, params: PageParams = {}) {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    for (const one of Array.isArray(value) ? value : [value]) query.append(name, String(one));
  }
  const text = query.toString();
  if (!text) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${text}`;
}

/** One page. `X` names the other keys a route answers beside `items`. */
export const callPage = <T, X extends object = object>(path: string, params?: PageParams) =>
  call<Page<T> & X>(withQuery(path, params));

/**
 * Every item of a list, page after page. Only for a screen that cannot work from part of the set (a set saved whole, a graph).
 * `first` is given the first page, for a route that answers other keys beside it.
 */
export async function fetchAllPages<T, X extends object = object>(
  path: string,
  params: PageParams = {},
  first?: (page: Page<T> & X) => void,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await callPage<T, X>(path, { ...params, limit: PAGE_LIMIT_MAX, cursor });
    if (!cursor) first?.(page);
    items.push(...page.items);
    // A server that repeats a cursor would otherwise keep this loop going for ever.
    cursor = page.nextCursor && page.nextCursor !== cursor ? page.nextCursor : undefined;
  } while (cursor);
  return items;
}

/** For `useInfiniteQuery`. The key must name every parameter that changes the list. */
export const pageInfiniteOptions = <T, X extends object = object>(
  queryKey: QueryKey,
  path: string,
  params: PageParams = {},
) =>
  infiniteQueryOptions({
    queryKey,
    queryFn: ({ pageParam }) => callPage<T, X>(path, { ...params, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: Page<T>) => last.nextCursor ?? undefined,
  });

/** A query that holds pages. A transcript counts before its first page arrives, too. */
const isPaged = (query: Query) =>
  query.queryKey[2] === "messages" ||
  Array.isArray((query.state.data as { pages?: unknown } | undefined)?.pages);

/**
 * Reads again what the filters match, without restarting a read that is running: on a slow network, one that restarts for every new
 * reason may never end. A list of several pages (a transcript, any list that loads more) is read one request after another, and "load
 * more" reads one more: a read already running may be past what changed, and joining it would lose the news. It is read once more when
 * that one ends, however many reasons arrived meanwhile. Resolves after that last read.
 */
export async function reread(qc: QueryClient, filters: QueryFilters) {
  const behind = qc
    .getQueryCache()
    .findAll(filters)
    .filter((q) => q.state.fetchStatus === "fetching" && isPaged(q));
  // Join a refetch that is already running instead of cancelling it.
  const joined = qc.invalidateQueries(filters, { cancelRefetch: false });
  await Promise.all([joined, ...behind.map((running) => readAfter(qc, running))]);
}

/** Reads a paged query again once the read that is running ends. */
async function readAfter(qc: QueryClient, running: Query) {
  const one = { queryKey: running.queryKey, exact: true };
  // A "load more" that starts first is waited for as well: it reads no page again, so it cannot stand in for this read.
  do await qc.refetchQueries(one, { cancelRefetch: false });
  while (
    running.state.fetchStatus === "fetching" &&
    running.state.fetchMeta?.fetchMore &&
    !running.isDisabled()
  );
  await qc.invalidateQueries(one, { cancelRefetch: false });
}

export type Pages<T> = InfiniteData<Page<T>, string | undefined>;

export const flatItems = <T>(data: { pages: Page<T>[] } | undefined): T[] =>
  data?.pages.flatMap((page) => page.items) ?? [];

/** Cache writes for a paged list. Each leaves an empty cache (`undefined`) alone. */
export const mapItems = <T>(data: Pages<T> | undefined, next: (item: T) => T) =>
  data && { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map(next) })) };

export const removeItem = <T>(data: Pages<T> | undefined, gone: (item: T) => boolean) =>
  data && {
    ...data,
    pages: data.pages.map((p) => ({ ...p, items: p.items.filter((item) => !gone(item)) })),
  };

export const prependItem = <T>(data: Pages<T> | undefined, item: T) =>
  data && {
    ...data,
    pages: data.pages.map((p, i) => (i === 0 ? { ...p, items: [item, ...p.items] } : p)),
  };
