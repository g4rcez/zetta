import {
  keepPreviousData,
  useInfiniteQuery,
  useQueries,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { flatItems, type Pages } from "@/lib/page";
import { useDebounced } from "../search/use-debounced";
import { isUuid } from "../shared/search-params";
import { projectsQueries, type Project, type ProjectDetail } from "./projects-api";

type Name = { id: string; name: string };
const NO_IDS: readonly string[] = [];

/** Module level, so react-query hands out the same array until a page changes. */
const flatten = (data: Pages<Project>) => ({
  projects: flatItems(data),
  pages: data.pages.length,
});
const readById = (results: UseQueryResult<ProjectDetail>[]) => ({
  projects: results.flatMap((r) => (r.data ? [r.data] : [])),
  reading: results.map((r) => r.isPending),
});

/**
 * The person's projects for a picker, a page at a time; `setQ` asks the server. `keep` names projects a screen must be able to show
 * whatever page they are on (the one chosen, the ones ticked): each one that no loaded page holds is read by id and added at the end.
 */
export function useProjectPages(keep: readonly (string | null | undefined)[] = NO_IDS) {
  const [q, setQ] = useState("");
  const asked = useDebounced(q.trim(), 250);
  const list = useInfiniteQuery({
    ...projectsQueries.list({ q: asked || undefined }),
    select: flatten,
    // The list stays on screen while a search is on its way.
    placeholderData: keepPreviousData,
  });
  const paged = list.data?.projects;
  // A filter in the address can hold anything: only a real id is read.
  const wanted = [...new Set(keep.filter((id): id is string => isUuid(id)))];
  const missing = paged ? wanted.filter((id) => !paged.some((p) => p.id === id)) : [];
  const found = useQueries({
    queries: missing.map((id) => ({ ...projectsQueries.detail(id), retry: false })),
    combine: readById,
  });
  const projects = useMemo<Name[] | undefined>(
    () => (paged && found.projects.length ? [...paged, ...found.projects] : paged),
    [paged, found.projects],
  );
  return {
    /** `undefined` until the first page is here. */
    projects,
    /** The kept ids not read yet: a form must send them although it shows no box for them. */
    unread: paged ? missing.filter((_, i) => found.reading[i]) : wanted,
    error: list.error,
    q,
    setQ,
    /** More than one page: worth a search box. */
    long: (list.data?.pages ?? 0) > 1 || list.hasNextPage,
    hasMore: list.hasNextPage && !list.isPlaceholderData,
    loadingMore: list.isFetchingNextPage,
    more: () => void list.fetchNextPage(),
  };
}
export type ProjectPages = ReturnType<typeof useProjectPages>;
