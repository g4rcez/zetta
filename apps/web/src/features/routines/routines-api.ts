/**
 * Reading the routines. Every list comes a page at a time; counts come from the server and one routine is read by id.
 * Every key is under `["routines", …]`, which a write and the live channel invalidate as a whole.
 */
import { queryOptions } from "@tanstack/react-query";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";

import { callPage, fetchAllPages, pageInfiniteOptions } from "@/lib/page";

import { call } from "../chat/chat-client";
import type { RoutineFlow } from "./routine-form";
import type { Routine, Run } from "./routines";

/** What narrows the list, as `GET /api/routines` takes it. Without it, every routine, the oldest first. */
export type RoutineFilters = { state?: "attention"; botId?: string };
/** What the page counts over every routine, which a page cannot. */
export type RoutineCounts = {
  total: number;
  running: number;
  needsAttention: number;
  next: { title: string; nextRunAt: string } | null;
};
/** Runs shown before "Older runs". */
const RUNS_PAGE = 20;

export const routinesQueries = {
  list: (filters: RoutineFilters = {}) =>
    pageInfiniteOptions<Routine>(["routines", "list", filters], "/api/routines", filters),
  /** The routines that ran last, one page of them: whatever ran since the last read is at its head. */
  recent: () =>
    queryOptions({
      queryKey: ["routines", "recent"],
      queryFn: () => callPage<Routine>("/api/routines", { sort: "recent", limit: PAGE_LIMIT_MAX }),
    }),
  one: (id: string) =>
    queryOptions({
      queryKey: ["routines", "one", id],
      queryFn: () => call<{ routine: Routine }>(`/api/routines/${id}`).then((r) => r.routine),
      // "Not there" is an answer, not a failure to try again.
      retry: false,
    }),
  counts: () =>
    queryOptions({
      queryKey: ["routines", "summary"],
      queryFn: () =>
        call<{ summary: RoutineCounts }>("/api/routines/summary").then((r) => r.summary),
    }),
  runs: (id: string) =>
    pageInfiniteOptions<Run>(["routines", id, "runs"], `/api/routines/${id}/runs`, {
      limit: RUNS_PAGE,
    }),
  /** Every workflow: the form's picker names them all. Under `["workflows"]`, so a saved workflow shows. */
  flows: () =>
    queryOptions({
      queryKey: ["workflows", "all"],
      queryFn: () => fetchAllPages<RoutineFlow>("/api/workflows"),
    }),
};
