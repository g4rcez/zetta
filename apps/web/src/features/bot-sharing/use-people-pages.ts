import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { flatItems } from "@/lib/page";
import { useDebounced } from "../search/use-debounced";
import { botSharingQueries, type SharedPerson, type WorkspacePerson } from "./bot-sharing-api";

/**
 * The people of the workspace, a page at a time and searched by the server. `rows` is what the pages hold plus every chosen or `saved`
 * person no page holds (remembered from the page they were seen on), so a search never takes a ticked box off the screen. `pages` is for
 * `PickerPages`.
 */
export function usePeoplePages(chosen: readonly string[], saved: readonly SharedPerson[]) {
  const [q, setQ] = useState("");
  const asked = useDebounced(q.trim(), 250);
  const list = useInfiniteQuery({
    ...botSharingQueries.people(asked),
    placeholderData: keepPreviousData,
  });
  const loaded = flatItems(list.data);
  const seen = useRef(new Map<string, SharedPerson | WorkspacePerson>());
  for (const person of [...saved, ...loaded]) seen.current.set(person.userId, person);
  const here = new Set(loaded.map((p) => p.userId));
  const kept = [...new Set([...saved.map((p) => p.userId), ...chosen])]
    .filter((id) => !here.has(id))
    .flatMap((id) => seen.current.get(id) ?? []);
  const rows: (SharedPerson | WorkspacePerson)[] = [...loaded, ...kept];
  return {
    rows,
    /** There is nobody at all: not a search that found nothing, and not a page on its way. */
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
