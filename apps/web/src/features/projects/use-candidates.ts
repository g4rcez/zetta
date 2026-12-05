import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { flatItems } from "@/lib/page";
import { useDebounced } from "../search/use-debounced";
import { projectsQueries, type CandidateKind, type Candidates } from "./projects-api";

/**
 * One kind of candidate, a page at a time, searched by the server. `rows` is what the pages hold plus every chosen or `saved` one no
 * page holds (remembered from the page it was seen on), so a search never takes a ticked box off the screen. `pages` is for
 * `PickerPages`.
 */
export function useCandidatePages<K extends CandidateKind, R>(
  kind: K,
  keyOf: (row: Candidates[K] | R) => string,
  chosen: readonly string[],
  saved: readonly R[],
) {
  const [q, setQ] = useState("");
  const asked = useDebounced(q.trim(), 250);
  const list = useInfiniteQuery({
    ...projectsQueries.candidates(kind, asked),
    placeholderData: keepPreviousData,
  });
  const loaded = flatItems(list.data);
  const seen = useRef(new Map<string, Candidates[K] | R>());
  for (const row of [...saved, ...loaded]) seen.current.set(keyOf(row), row);
  const here = new Set(loaded.map(keyOf));
  const kept = [...new Set([...saved.map(keyOf), ...chosen])]
    .filter((id) => !here.has(id))
    .flatMap((id) => seen.current.get(id) ?? []);
  const rows = [...loaded, ...kept];
  return {
    rows,
    /** There is none at all: not a search that found nothing, and not a page on its way. */
    empty: !rows.length && !asked && !list.isPending,
    pages: {
      q,
      onSearch: setQ,
      long: (list.data?.pages.length ?? 0) > 1 || list.hasNextPage,
      hasMore: list.hasNextPage && !list.isPlaceholderData,
      loadingMore: list.isFetchingNextPage,
      more: () => void list.fetchNextPage(),
    },
  };
}
