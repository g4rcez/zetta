import {
  keepPreviousData,
  useInfiniteQuery,
  useQueries,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useMemo } from "react";

import { flatItems, type Pages } from "@/lib/page";
import { teamsQueries, type Team, type TeamFilter } from "./teams-api";

const NO_IDS: readonly string[] = [];

/** Module level, so react-query hands out the same array until a page changes. */
const flatten = (data: Pages<Team>) => ({
  teams: flatItems(data),
  pages: data.pages.length,
});
const readById = (results: UseQueryResult<Team>[]) => ({
  teams: results.flatMap((r) => (r.data ? [r.data] : [])),
  reading: results.map((r) => r.isPending),
});

/**
 * The person's teams, a page at a time. `keep` names teams a screen must be able to show whatever page they are on (the one chosen,
 * the ones ticked): each one that no loaded page holds is read by id and added at the end.
 */
export function useTeamPages(
  filter: TeamFilter = {},
  keep: readonly (string | null | undefined)[] = NO_IDS,
) {
  const list = useInfiniteQuery({
    ...teamsQueries.list(filter),
    select: flatten,
    // The list stays on screen while a search is on its way.
    placeholderData: keepPreviousData,
  });
  const paged = list.data?.teams;
  const wanted = [...new Set(keep.filter((id): id is string => !!id))];
  const missing = paged ? wanted.filter((id) => !paged.some((t) => t.id === id)) : [];
  const found = useQueries({
    queries: missing.map((id) => ({ ...teamsQueries.detail(id), retry: false })),
    combine: readById,
  });
  const teams = useMemo(
    () => (paged && found.teams.length ? [...paged, ...found.teams] : paged),
    [paged, found.teams],
  );
  return {
    /** `undefined` until the first page is here. */
    teams,
    /** The kept ids not read yet: a form must send them although it shows no box for them. */
    unread: paged ? missing.filter((_, i) => found.reading[i]) : wanted,
    error: list.error,
    /** More than one page: worth a search box. */
    long: (list.data?.pages ?? 0) > 1 || list.hasNextPage,
    hasMore: list.hasNextPage,
    loadingMore: list.isFetchingNextPage,
    more: () => void list.fetchNextPage(),
  };
}
export type TeamPages = ReturnType<typeof useTeamPages>;
