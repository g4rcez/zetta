/**
 * What the board holds: one paged list per column and the server's counts. A write shows at once by changing these caches; the
 * refetch that follows it puts every row where the server orders it.
 */
import {
  keepPreviousData,
  notifyManager,
  useInfiniteQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { flatItems, mapItems, prependItem, removeItem, type Pages } from "@/lib/page";
import { toast } from "@/lib/notify";
import { errorMessage } from "../chat/chat-client";
import { applyFilters, ownerKey, taskParams, type GroupBy, type TaskFilters } from "./task-filters";
import {
  taskKeys,
  tasksQueries,
  type TaskBoardSummary,
  type TaskItem,
  type TaskStatus,
} from "./tasks-api";

/** The page's filters, as the server takes them (`taskParams`). */
export type BoardParams = ReturnType<typeof taskParams>;

const columnQuery = (params: BoardParams, groupBy: GroupBy, key: string) =>
  tasksQueries.column(
    params,
    `${groupBy}:${key}`,
    groupBy === "status" ? { statuses: key } : { owner: key },
  );

export const columnKey = (params: BoardParams, groupBy: GroupBy, key: string): QueryKey =>
  columnQuery(params, groupBy, key).queryKey;

/** The tasks of one column, a page at a time. */
export function useColumn(params: BoardParams, groupBy: GroupBy, key: string) {
  const query = useInfiniteQuery({
    ...columnQuery(params, groupBy, key),
    placeholderData: keepPreviousData,
  });
  const { error } = query;
  useEffect(() => {
    if (error) toast.error(errorMessage(error), { id: "tasks-load" });
  }, [error]);
  return {
    tasks: flatItems(query.data),
    // While the last filters' rows still show, "more" would continue the wrong list.
    hasMore: query.hasNextPage && !query.isPlaceholderData,
    loading: query.isFetchingNextPage,
    onMore: () => void query.fetchNextPage(),
  };
}

/** The tasks the columns have loaded, in column order. It fetches nothing: the columns do. */
export function useLoadedTasks(keys: QueryKey[]): TaskItem[] {
  const qc = useQueryClient();
  // `batchCalls`: the cache also speaks while another component renders, when React takes no update.
  const subscribe = useCallback(
    (changed: () => void) => qc.getQueryCache().subscribe(notifyManager.batchCalls(changed)),
    [qc],
  );
  useSyncExternalStore(subscribe, () =>
    keys.map((key) => qc.getQueryState(key)?.dataUpdateCount ?? 0).join(),
  );
  return keys.flatMap((key) => flatItems(qc.getQueryData<Pages<TaskItem>>(key)));
}

export type BoardView = {
  params: BoardParams;
  groupBy: GroupBy;
  filters: TaskFilters;
  bots: { id: string; name: string }[];
  viewerId: string | undefined;
};

/** A task as a loaded column has it: from the columns on screen first. */
export function findTask(qc: QueryClient, params: BoardParams, id: string) {
  for (const queryKey of [[...taskKeys.lists, params], taskKeys.lists]) {
    for (const [, data] of qc.getQueriesData<Pages<TaskItem>>({ queryKey })) {
      const found = flatItems(data).find((task) => task.id === id);
      if (found) return found;
    }
  }
  return undefined;
}

/** The lists and counts as they are now; calling the result puts them back. */
export function rememberBoard(qc: QueryClient) {
  const before = [taskKeys.lists, taskKeys.summaries].flatMap((queryKey) =>
    qc.getQueriesData({ queryKey }),
  );
  return () => {
    for (const [key, data] of before) qc.setQueryData(key, data);
  };
}

const passes = (view: BoardView, task: TaskItem) =>
  applyFilters([task], view.filters, Date.now(), view.viewerId).length > 0;

function recount(
  summary: TaskBoardSummary,
  view: BoardView,
  before: TaskItem | undefined,
  after: TaskItem | undefined,
): TaskBoardSummary {
  const byStatus = { ...summary.byStatus };
  const byOwner = { ...summary.byOwner };
  let { matching } = summary;
  const count = (task: TaskItem | undefined, by: 1 | -1) => {
    if (!task || !passes(view, task)) return;
    const owner = ownerKey(task, view.bots);
    matching += by;
    byStatus[task.status] = (byStatus[task.status] ?? 0) + by;
    byOwner[owner] = (byOwner[owner] ?? 0) + by;
  };
  count(before, -1);
  count(after, 1);
  const open = (task: TaskItem | undefined) => (task && task.status !== "done" ? 1 : 0);
  return {
    ...summary,
    total: summary.total + (after ? 1 : 0) - (before ? 1 : 0),
    open: summary.open + open(after) - open(before),
    matching,
    byStatus,
    byOwner,
  };
}

/**
 * Writes one change of a task into the board: `before` is the row as it was (none for a new task), `after` as it is now (none for a
 * deleted one). The row leaves the columns it no longer belongs to and heads the one it now does.
 */
export function writeTask(
  qc: QueryClient,
  view: BoardView,
  before: TaskItem | undefined,
  after: TaskItem | undefined,
) {
  const id = (after ?? before)?.id;
  if (!id) return;
  const lists = qc.getQueriesData<Pages<TaskItem>>({ queryKey: taskKeys.lists });
  for (const [key, data] of lists) {
    const group = String(key[3]);
    const stays = after && (!group.startsWith("status:") || group === `status:${after.status}`);
    qc.setQueryData<Pages<TaskItem>>(
      key,
      stays
        ? mapItems(data, (task) => (task.id === id ? after : task))
        : removeItem(data, (task) => task.id === id),
    );
  }
  if (after) {
    const column = view.groupBy === "status" ? after.status : ownerKey(after, view.bots);
    qc.setQueryData<Pages<TaskItem>>(columnKey(view.params, view.groupBy, column), (data) => {
      if (!passes(view, after)) return removeItem(data, (task) => task.id === id);
      return flatItems(data).some((task) => task.id === id) ? data : prependItem(data, after);
    });
  }
  qc.setQueryData<TaskBoardSummary>(
    tasksQueries.summary(view.params).queryKey,
    (summary) => summary && recount(summary, view, before, after),
  );
}

/** The row with a new status, as it will read once saved. */
export const moved = (task: TaskItem, status: TaskStatus): TaskItem => ({
  ...task,
  status,
  updatedAt: new Date().toISOString(),
});
