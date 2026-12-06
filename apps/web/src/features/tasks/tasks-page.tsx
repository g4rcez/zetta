import { ActionHint } from "@/components/action-hint";
import { mentionsAsText } from "@zetta/core/mentions";
import { Link } from "@tanstack/react-router";
import {
  ChatIcon,
  CircleNotchIcon,
  DotsThreeIcon,
  KanbanIcon,
  ListIcon,
  PlusIcon,
  TrashIcon,
  UserCircleIcon,
} from "@phosphor-icons/react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type DragEvent } from "react";
import { toast } from "@/lib/notify";
import { Button, Input, MENU_DANGER, Menu, MenuItem } from "@/components/ui";
import { BotAvatar } from "@/components/bot-avatar";
import { BotPickerPages } from "@/components/bot-picker-pages";
import { BOT_STATUS, BotStatusDot } from "@/components/bot-status";
import { LoadMore } from "@/components/load-more";
import { PickerPages } from "@/components/picker-pages";
import { cn } from "@zetta/ui/lib/utils";
import { authClient } from "@/lib/auth-client";
import { useTranslation } from "@/i18n";
import { errorMessage, type Bot } from "../chat/chat-client";
import { useBotPicker, useBots } from "../chat/use-bots";
import { useBotStatus } from "../bots/status";
import { useProjectPages } from "../projects/use-projects";
import { useDebounced } from "../search/use-debounced";
import { relativeTime } from "../shared/relative-time";
import {
  columnKey,
  findTask,
  moved,
  rememberBoard,
  useColumn,
  useLoadedTasks,
  writeTask,
  type BoardParams,
  type BoardView,
} from "./board-data";
import { FollowUpChip, LabelChips, PriorityIcon, StepChip } from "./task-badges";
import { GROUP_OPTIONS, Segmented, TaskFilterBar } from "./task-filter-bar";
import {
  activeCount,
  boardColumns,
  DEFAULT_STATE,
  isWorkInProgress,
  parseTaskSearch,
  taskParams,
  toTaskSearch,
  WORK_IN_PROGRESS,
  type TaskGroup,
  type TaskLayout,
  type TaskSearch,
  type TaskState,
} from "./task-filters";
import { GroupIcon, openOnClick, TaskList, TaskTitleLink } from "./task-list";
import { TaskPeek, type PeekProps } from "./task-peek";
import {
  TASK_COLUMNS,
  taskKeys,
  tasksApi,
  tasksQueries,
  toSummary,
  type Task,
  type TaskItem,
  type TaskStatus,
  type TaskSummary,
} from "./tasks-api";
import { useTimeFormat } from "../preferences/preferences";
import { formatDateTime } from "../preferences/time-format";

const NO_PROJECTS: { id: string; name: string }[] = [];
const NO_LABELS: string[] = [];

const LAYOUTS = [
  {
    value: "board",
    labelKey: "tasks:board.layoutBoard",
    icon: <KanbanIcon aria-hidden className="size-4" />,
  },
  {
    value: "list",
    labelKey: "tasks:board.layoutList",
    icon: <ListIcon aria-hidden className="size-4" />,
  },
] as const satisfies readonly { value: TaskLayout; labelKey: string; icon: React.ReactNode }[];

export function TasksPage({
  search,
  onSearch,
}: {
  search: TaskSearch;
  onSearch: (next: TaskSearch) => void;
}) {
  const { t } = useTranslation(["tasks"]);
  const qc = useQueryClient();
  // The project filter offers a page of projects, searched by the server; the one in the address is read by id.
  const projectPages = useProjectPages([search.project]);
  const projects = projectPages.projects ?? NO_PROJECTS;
  const [title, setTitle] = useState("");
  const viewerId = authClient.useSession().data?.user.id;
  const state: TaskState = { ...DEFAULT_STATE, ...parseTaskSearch(search) };
  const setState = (next: TaskState) => onSearch(toTaskSearch(next));
  const now = Date.now();
  // The server filters, so the typed search waits for a pause; the address changes at once.
  const typed = useDebounced(state.query, 250);
  const params = taskParams({ ...state, query: state.query ? typed : "" });
  const summaryQuery = useQuery({
    ...tasksQueries.summary(params),
    placeholderData: keepPreviousData,
  });
  const summary = summaryQuery.data;
  // The columns and cards: the first page of bots and every bot that owns a task, whatever page it is on.
  const { bots } = useBots(Object.keys(summary?.byOwner ?? {}));
  // The avatar row of the filters: a page at a time, searched by the server, with the ones being filtered.
  const filterBots = useBotPicker(undefined, state.botIds);
  const view: BoardView = { params, groupBy: state.groupBy, filters: state, bots, viewerId };
  const groups = boardColumns(state.groupBy, bots, state.statuses, state.stage, summary);
  const byStatus = state.groupBy === "status";
  // A status with no task takes room and shows nothing, so the board hides it. While a card is dragged they come back, after the
  // others, as places to drop it. With no task at all every column stays, so a first task can be added to any of them.
  const [dragging, setDragging] = useState(false);
  const populated = groups.filter((g) => g.count > 0);
  const columns =
    byStatus && populated.length > 0
      ? dragging
        ? [...populated, ...groups.filter((g) => g.count === 0)]
        : populated
      : groups;
  const wip = isWorkInProgress(state);
  const knownLabels = summary?.labels ?? NO_LABELS;
  const fail = (e: unknown) => toast.error(errorMessage(e));

  const loadError = summaryQuery.error;
  useEffect(() => {
    if (loadError) toast.error(errorMessage(loadError), { id: "tasks-load" });
  }, [loadError]);
  const settled = () => void qc.invalidateQueries({ queryKey: taskKeys.all });

  const move = (id: string, status: TaskStatus) => {
    const task = findTask(qc, params, id);
    if (!task || task.status === status) return;
    const restore = rememberBoard(qc);
    writeTask(qc, view, task, moved(task, status));
    tasksApi
      .move(id, status)
      .catch((e) => {
        restore();
        fail(e);
      })
      .finally(settled);
  };
  const remove = (id: string) => {
    const restore = rememberBoard(qc);
    writeTask(qc, view, findTask(qc, params, id), undefined);
    tasksApi
      .remove(id)
      .catch((e) => {
        restore();
        fail(e);
      })
      .finally(settled);
  };
  /** The side panel saved a task. It may belong to another column now, so the lists are asked again. */
  const replace = (saved: Task) => {
    const task = findTask(qc, params, saved.id);
    if (task) writeTask(qc, view, task, { ...task, ...toSummary(saved) });
    void qc.invalidateQueries({ queryKey: taskKeys.lists });
    void qc.invalidateQueries({ queryKey: taskKeys.summaries });
  };
  const open = (id: string | undefined) => setState({ ...state, task: id });
  const clear = () =>
    setState({ ...DEFAULT_STATE, view: state.view, groupBy: state.groupBy, task: state.task });
  const add = (value: string, status?: TaskStatus) => {
    value = value.trim();
    if (!value) return;
    tasksApi
      .create(value, status)
      .then((created) => {
        writeTask(qc, view, undefined, {
          ...toSummary(created),
          assigneeName: created.assigneeName ?? null,
          subtaskCount: { done: 0, total: 0 },
        });
      }, fail)
      .finally(settled);
  };

  return (
    <div className="flex h-full min-h-0">
      <main className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        <header className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl">{t("board.title")}</h1>
          <Segmented
            label={t("board.view")}
            value={state.view}
            options={LAYOUTS.map((o) => ({ value: o.value, label: t(o.labelKey), icon: o.icon }))}
            onChange={(view) => setState({ ...state, view })}
          />
          {/* No hint: it shows the text Work in progress. */}
          <Button
            type="button"
            size="sm"
            variant={wip ? "secondary" : "outline"}
            aria-pressed={wip}
            // Pressed again, it goes back to the plain board: the filters it set are the ones it clears.
            onClick={() =>
              setState(
                wip
                  ? { ...DEFAULT_STATE, view: state.view, task: state.task }
                  : { ...state, ...WORK_IN_PROGRESS },
              )
            }
          >
            <CircleNotchIcon aria-hidden className="size-4" />
            {t("board.workInProgress")}
          </Button>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <p aria-live="polite" className="text-sm tabular-nums text-muted-foreground">
              {t("board.count", { shown: summary?.matching ?? 0, count: summary?.total ?? 0 })}
            </p>
            <Segmented
              label={t("board.groupBy")}
              value={state.groupBy}
              options={GROUP_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
              onChange={(groupBy) => setState({ ...state, groupBy })}
            />
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                add(title);
                setTitle("");
              }}
            >
              <Input
                hiddenLabel
                title={t("board.newTask")}
                placeholder={t("board.newTask")}
                value={title}
                maxLength={200}
                container="w-56"
                onChange={(e) => setTitle(e.target.value)}
              />
              {/* No hint: it shows the text Add. */}
              <Button type="submit" aria-label={t("board.addTask")}>
                <PlusIcon /> {t("board.add")}
              </Button>
            </form>
          </div>
        </header>
        <TaskFilterBar
          state={state}
          onChange={setState}
          bots={filterBots.bots}
          botPages={<BotPickerPages picker={filterBots} />}
          labels={knownLabels}
          projects={projects}
          projectPages={
            <PickerPages
              label={t("filters.findProject")}
              q={projectPages.q}
              onSearch={projectPages.setQ}
              long={projectPages.long}
              hasMore={projectPages.hasMore}
              loadingMore={projectPages.loadingMore}
              more={projectPages.more}
            />
          }
        />
        {summary?.total === 0 && (
          <p className="text-sm text-muted-foreground">{t("board.empty")}</p>
        )}
        {summary && summary.total > 0 && summary.matching === 0 && (
          <p className="text-sm text-muted-foreground">
            {t("board.noMatch", { count: activeCount(state) })}{" "}
            <button
              type="button"
              onClick={clear}
              className="underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              {t("board.clearFilters")}
            </button>
          </p>
        )}
        {state.view === "list" ? (
          <TaskList
            groups={groups}
            groupBy={state.groupBy}
            params={params}
            bots={bots}
            now={now}
            openId={state.task}
            onOpen={open}
          />
        ) : (
          <div
            onDragStart={() => setDragging(true)}
            onDragEnd={() => setDragging(false)}
            className="grid min-h-0 flex-1 grid-flow-col auto-cols-[minmax(16rem,26rem)] gap-3 overflow-x-auto"
          >
            {columns.map((group) => (
              <BoardColumn
                key={group.key}
                group={group}
                byStatus={byStatus}
                params={params}
                bots={bots}
                now={now}
                viewerId={viewerId}
                openId={state.task}
                onOpen={open}
                onAdd={add}
                onMove={move}
                onDelete={remove}
              />
            ))}
          </div>
        )}
      </main>
      {state.task && (
        <BoardPeek
          params={params}
          groupBy={state.groupBy}
          groups={groups}
          matching={summary?.matching}
          taskId={state.task}
          knownLabels={knownLabels}
          onOpen={open}
          onClose={() => open(undefined)}
          onChange={replace}
          onDeleted={(id) => {
            writeTask(qc, view, findTask(qc, params, id), undefined);
            settled();
            open(undefined);
          }}
        />
      )}
    </div>
  );
}

/** One column: its own paged list, and on the status board the place to drop a card on or add a task to. */
function BoardColumn({
  group,
  byStatus,
  params,
  bots,
  now,
  viewerId,
  openId,
  onOpen,
  onAdd,
  onMove,
  onDelete,
}: {
  group: TaskGroup;
  byStatus: boolean;
  params: BoardParams;
  bots: Bot[];
  now: number;
  viewerId: string | undefined;
  openId: string | undefined;
  onOpen: (id: string) => void;
  onAdd: (title: string, status: TaskStatus) => void;
  onMove: (id: string, status: TaskStatus) => void;
  onDelete: (id: string) => void;
}) {
  const { t } = useTranslation(["tasks"]);
  const [over, setOver] = useState(false);
  const [adding, setAdding] = useState(false);
  const groupBy = byStatus ? "status" : "assignee";
  const column = useColumn(params, groupBy, group.key);
  const status = group.key as TaskStatus;
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const id = e.dataTransfer.getData("text/plain");
    if (id) onMove(id, status);
  };
  return (
    <section
      aria-label={group.label}
      onDragOver={
        byStatus
          ? (e) => {
              e.preventDefault();
              setOver(true);
            }
          : undefined
      }
      onDragLeave={
        byStatus
          ? (e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
            }
          : undefined
      }
      onDrop={byStatus ? drop : undefined}
      className={`flex min-h-0 flex-col gap-2 rounded-xl bg-muted/40 p-2 transition-colors ${over ? "bg-muted ring-2 ring-ring/60" : ""}`}
    >
      <header className="flex items-center gap-2 px-1 py-1">
        <GroupIcon group={group} groupBy={groupBy} bots={bots} />
        <h2 className="text-sm font-medium">{group.label}</h2>
        <span className="text-sm text-muted-foreground tabular-nums">{group.count}</span>
        {byStatus && (
          <ActionHint label={t("board.addTaskTo", { column: group.label })}>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("board.addTaskTo", { column: group.label })}
              onClick={() => setAdding(true)}
              className="ml-auto"
            >
              <PlusIcon className="size-4" />
            </Button>
          </ActionHint>
        )}
      </header>
      {byStatus && adding && (
        <Input
          autoFocus
          hiddenLabel
          title={t("board.newTaskIn", { column: group.label })}
          size="small"
          placeholder={t("board.titlePlaceholder")}
          maxLength={200}
          container="w-full"
          onBlur={() => setAdding(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setAdding(false);
            if (e.key !== "Enter") return;
            onAdd(e.currentTarget.value, status);
            setAdding(false);
          }}
        />
      )}
      <ul className="flex min-h-0 flex-col gap-2 overflow-y-auto">
        {column.tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            now={now}
            bot={bots.find((b) => b.id === task.botId)}
            viewerId={viewerId}
            draggable={byStatus}
            selected={task.id === openId}
            onOpen={() => onOpen(task.id)}
            onMove={(to) => onMove(task.id, to)}
            onDelete={() => onDelete(task.id)}
          />
        ))}
        {column.hasMore && (
          <LoadMore as="li" hasMore loading={column.loading} onMore={column.onMore} />
        )}
      </ul>
    </section>
  );
}

/**
 * The side panel over what the columns have loaded: previous and next walk those, and "N of M" counts to the number of tasks that
 * pass the filters, loaded or not.
 */
function BoardPeek({
  params,
  groupBy,
  groups,
  matching,
  ...peek
}: Omit<PeekProps, "tasks" | "total"> & {
  params: BoardParams;
  groupBy: TaskState["groupBy"];
  groups: TaskGroup[];
  matching: number | undefined;
}) {
  const tasks = useLoadedTasks(groups.map((g) => columnKey(params, groupBy, g.key)));
  return <TaskPeek {...peek} tasks={tasks} total={matching ?? tasks.length} />;
}

/** "Working" or "Planning" while the bot's live run is on this very task. Nothing otherwise, so an idle task adds no noise. */
function TaskWorking({ task }: { task: TaskSummary }) {
  const { t } = useTranslation(["tasks", "shell"]);
  const entry = useBotStatus(task.botId ?? undefined);
  if (entry?.task?.id !== task.id) return null;
  if (entry.status !== "working" && entry.status !== "planning") return null;
  const { text, Icon, labelKey } = BOT_STATUS[entry.status];
  return (
    <span title={entry.reason} className={cn("label-mono inline-flex items-center gap-1", text)}>
      <Icon aria-hidden="true" className="size-3.5" weight="bold" />
      {t(labelKey)}
    </span>
  );
}

function TaskCard({
  task,
  now,
  bot,
  viewerId,
  draggable,
  selected,
  onOpen,
  onMove,
  onDelete,
}: {
  task: TaskItem;
  now: number;
  bot: Bot | undefined;
  /** Who looks at the board. Only the owner deletes a task; a person it is assigned to moves it. */
  viewerId: string | undefined;
  /** Only on the status board: dropping on a column changes the status. */
  draggable: boolean;
  selected: boolean;
  onOpen: () => void;
  onMove: (to: TaskStatus) => void;
  onDelete: () => void;
}) {
  const tf = useTimeFormat();
  const { t } = useTranslation(["tasks", "common"]);
  /** A task a bot owns for itself and has not finished: the card says what the bot is doing with it. */
  const botWork = task.assignee === "bot" && task.botId !== null && task.status !== "done";
  const steps = task.subtaskCount.total > 0 ? task.subtaskCount : undefined;
  return (
    <li
      draggable={draggable}
      onDragStart={(e) => e.dataTransfer.setData("text/plain", task.id)}
      onClick={openOnClick(onOpen)}
      className={`flex cursor-pointer flex-col gap-2 rounded-lg bg-background p-3 text-sm shadow-sm ring-1 transition-shadow hover:shadow-md ${draggable ? "active:cursor-grabbing" : ""} ${selected ? "ring-2 ring-ring" : "ring-border/60"}`}
    >
      <div className="flex items-start gap-2">
        <TaskTitleLink
          task={task}
          className="min-w-0 flex-1 break-words font-medium hover:underline"
        />
        {task.assignee === "person" && (
          <span
            title={
              task.assigneeUserId === viewerId
                ? t("card.assignedToYou")
                : task.assigneeName
                  ? t("card.assignedTo", { name: task.assigneeName })
                  : t("card.assignedToPerson")
            }
            className="shrink-0"
          >
            <UserCircleIcon aria-hidden className="size-5 text-attention" />
          </span>
        )}
        {bot && (
          <span title={bot.name} className="shrink-0">
            <BotAvatar
              bot={bot}
              size={20}
              square
              badge={<BotStatusDot botId={bot.id} className="size-2 border-background" />}
            />
          </span>
        )}
        <Menu
          asChild
          hover={false}
          title=""
          floatingClassName="w-44"
          label={
            <ActionHint label={t("card.menu", { title: task.title })}>
              <button
                type="button"
                aria-label={t("card.menu", { title: task.title })}
                className="-mr-1 rounded p-0.5 text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring data-open:bg-muted"
              >
                <DotsThreeIcon aria-hidden="true" className="size-4" />
              </button>
            </ActionHint>
          }
        >
          {TASK_COLUMNS.filter((c) => c.status !== task.status).map((c) => (
            <MenuItem
              key={c.status}
              title={t("card.moveTo", { column: t(c.labelKey) })}
              onClick={() => onMove(c.status)}
            >
              {t("card.moveTo", { column: t(c.labelKey) })}
            </MenuItem>
          ))}
          {(!viewerId || task.ownerUserId === viewerId) && (
            <MenuItem title={t("common:delete")} className={MENU_DANGER} onClick={onDelete}>
              <TrashIcon /> {t("common:delete")}
            </MenuItem>
          )}
        </Menu>
      </div>
      {task.excerpt && (
        <p className="line-clamp-2 break-words text-xs text-muted-foreground">
          {mentionsAsText(task.excerpt)}
        </p>
      )}
      {botWork && task.progress.trim() !== "" && (
        // The bot's own note on where it stopped: the first line is enough on a card, the task page has the rest.
        <p title={task.progress} className="line-clamp-1 break-words text-xs text-muted-foreground">
          {task.progress.trim().split("\n")[0]}
        </p>
      )}
      {(task.priority !== "none" ||
        task.labels.length > 0 ||
        steps ||
        task.followUp !== "off" ||
        botWork) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {botWork && <TaskWorking task={task} />}
          {task.priority !== "none" && <PriorityIcon priority={task.priority} />}
          {steps && <StepChip count={steps} />}
          <FollowUpChip task={task} />
          <LabelChips labels={task.labels} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span title={formatDateTime(task.createdAt, tf)}>
          {t("card.created", { when: relativeTime(task.createdAt, now) })}
        </span>
        <span title={formatDateTime(task.updatedAt, tf)}>
          {t("card.updated", { when: relativeTime(task.updatedAt, now) })}
        </span>
        {task.conversationId && (
          <Link
            to="/chat/{-$chatId}"
            params={{ chatId: task.conversationId }}
            className="ml-auto inline-flex items-center gap-1 rounded-full border px-2 py-0.5 hover:bg-muted"
          >
            <ChatIcon className="size-3" /> {t("card.thread")}
          </Link>
        )}
      </div>
    </li>
  );
}
