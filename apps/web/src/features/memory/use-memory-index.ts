/** The memory by name: no screen holds every item, so a link is read by its slug and a picker asks the server. */
import { keepPreviousData, useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";
import { useMemo } from "react";

import type { MemoryLinkInfo } from "../chat/response";
import { useDebounced } from "../search/use-debounced";
import { itemOfRow } from "./memory-filters";
import { MAX_CANDIDATES, linkCandidates } from "./memory-links";
import { splitMemoryLinks } from "./memory-markdown";
import { memoryQueries, type ListRow } from "./memory-api";

/** Module level, so react-query hands out the same object until an answer changes. */
const answers = (results: UseQueryResult<ListRow | null>[]) =>
  results.map((r) => (r.isSuccess ? r.data : undefined));

/**
 * Resolves the `[[slug]]`s of a text. Undefined until one of them has answered, so no link shows as missing by mistake; a slug still
 * on its way shows as itself.
 */
export function useMemoryLinks(text: string | undefined): MemoryLinkInfo | undefined {
  const slugs = useMemo(
    () => [
      ...new Set((splitMemoryLinks(text ?? "") ?? []).flatMap((p) => (p.slug ? [p.slug] : []))),
    ],
    [text],
  );
  const rows = useQueries({ queries: slugs.map((s) => memoryQueries.link(s)), combine: answers });
  return useMemo(() => {
    if (slugs.length && rows.every((r) => r === undefined)) return undefined;
    const found = new Map(slugs.map((s, i) => [s, rows[i]]));
    return (slug) => {
      const row = found.get(slug);
      if (row === null) return undefined;
      return { title: row?.title ?? slug };
    };
  }, [slugs, rows]);
}

const NONE: ReadonlySet<string> = new Set();

/** The items a `[[` field or the link panel offers for what was typed. Undefined `query`: closed, nothing is asked. */
export function useMemoryCandidates(
  query: string | undefined,
  self?: string,
  skip: ReadonlySet<string> = NONE,
) {
  // Cut to what the server takes.
  const name = (query ?? "").trim().toLowerCase().slice(0, 200);
  const typed = useDebounced(name, 150);
  const result = useQuery({
    ...memoryQueries.candidates({
      access: "all",
      status: "current,stale",
      sort: "match",
      name: typed,
      // Room for the ones left out below.
      limit: Math.min(MAX_CANDIDATES + 1 + skip.size, PAGE_LIMIT_MAX),
    }),
    enabled: query !== undefined,
    placeholderData: keepPreviousData,
  });
  const rows = result.data?.items;
  const found = useMemo(
    () => linkCandidates((rows ?? []).map(itemOfRow), query ?? "", self, skip),
    [rows, query, self, skip],
  );
  /** The server has answered for what is typed now. */
  const settled = typed === name && !!rows && !result.isPlaceholderData;
  return { found, settled };
}
