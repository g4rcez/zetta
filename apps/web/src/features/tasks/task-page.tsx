import { pollEvery } from "@/lib/query-policy";
import { uuidv7 } from "@zetta/core/uuid";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  CaretDownIcon,
  ChatIcon,
  PaperPlaneRightIcon,
  SparkleIcon,
  UserCircleIcon,
} from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { toast } from "@/lib/notify";
import { Button, Menu, MenuItem } from "@/components/ui";
import { BotIdentity } from "@/components/bot-identity";
import { LoadMore } from "@/components/load-more";
import { PersonIdentity } from "@/components/person-identity";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";
import { authClient } from "@/lib/auth-client";
import { t as translate, useTranslation } from "@/i18n";
import { relativeTime } from "../shared/relative-time";
import { chatClient, errorMessage, type Bot, type Message } from "../chat/chat-client";
import { reloadMessages } from "../chat/message-cache";
import { useBots } from "../chat/use-bots";
import { useMessages } from "../chat/use-messages";
import { Markdown } from "../chat/markdown";
import { MentionField } from "../chat/mention";
import { stripToolFences } from "../chat/tool-fences";
import { Badge, ConfirmButton, Empty, field } from "../shared/ui";
import { PriorityIcon, priorityLabel } from "./task-badges";
import { LabelsEditor } from "./task-labels";
import { extractLinks } from "./task-links";
import { StepOf, TaskFollowUp, TaskSteps } from "./task-plan";
import {
  TASK_COLUMNS,
  TASK_PRIORITIES,
  tasksApi,
  tasksQueries,
  type Task,
  type TaskItem,
  type TaskPriority,
  type TaskStatus,
  type TaskSummary,
} from "./tasks-api";

const POLL_MS = 5000;
const FOLLOW_POLL_MS = 10_000;
const NO_STEPS: TaskItem[] = [];
/** The board's row dressed as a task, for the first frame only. */
const asPlaceholder = ({ excerpt, ...row }: TaskSummary): Task => ({
  ...row,
  description: excerpt,
});
const statusLabel = (status: TaskStatus) =>
  translate(TASK_COLUMNS.find((c) => c.status === status)!.labelKey);

/** What the thread shows: the main line of the chat, without tool-only turns. */
const visible = (all: Message[]) =>
  all
    .filter((m) => !m.parentMessageId && m.role !== "system")
    .map((m) => ({
      ...m,
      content: m.role === "assistant" ? stripToolFences(m.content) : m.content,
    }))
    .filter((m) => m.content.trim());

/** The bot is waiting on the person when the last finished message of the thread is the bot's. */
const pendingAnswer = (thread: Message[]) => {
  const last = thread.at(-1);
  return last?.role === "assistant" && last.status === "complete" ? last : undefined;
};

/** Poll while the bot has the turn: the last message of the thread is not the bot's finished answer. */
const botHasTurn = (all: Message[]) => {
  const shown = visible(all);
  return shown.length > 0 && !pendingAnswer(shown);
};

// Not translated: the mark is compared with stored messages, and the prompt is text sent to the model.
const SUMMARY_MARK = "[AI Summary]";
const SUMMARY_PROMPT = `${SUMMARY_MARK} Summarize this task for someone who joins now, in under 120 words and in Markdown: where the work stands, decisions made, what is still open, and the next step. Name at most 3 links that matter. Do not use tools and do not change the task.`;
const LINKS_SHOWN = 4;

/** Splits the thread into the summary requests (and the bot's answers to them) and the real conversation. The latest pair feeds the summary card. */
function splitSummary(thread: Message[]) {
  const rest: Message[] = [];
  let prompt: Message | undefined;
  let answer: Message | undefined;
  let waiting = false;
  for (const m of thread) {
    if (m.role === "user" && m.content.startsWith(SUMMARY_MARK)) {
      prompt = m;
      answer = undefined;
      waiting = true;
    } else if (waiting && m.role === "assistant") {
      answer = m;
      waiting = false;
    } else rest.push(m);
  }
  return { prompt, answer, rest };
}

type Change = {
  followUp?: "auto" | "off";
  title?: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  labels?: string[];
};

/**
 * "What is in the way?": the person a task is assigned to says why it cannot go on. The task moves to Blocked with that sentence, and
 * the one who asked for it is told, so they can help.
 */
function BlockedReason({
  bots,
  onSend,
  onCancel,
}: {
  bots: Bot[];
  onSend: (reason: string) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["tasks", "common"]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function send() {
    if (!reason.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await onSend(reason.trim());
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
      <p className="text-sm font-medium">{t("blockedReason.question")}</p>
      <MentionField
        aria-label={t("blockedReason.question")}
        bots={bots}
        rows={2}
        autoFocus
        maxLength={2000}
        disabled={busy}
        placeholder={t("blockedReason.placeholder")}
        wrapperClassName="rounded-lg border bg-background px-3 py-2"
        value={reason}
        onChange={setReason}
      />
      <p className="text-xs text-pretty text-muted-foreground">{t("blockedReason.hint")}</p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          {t("common:cancel")}
        </Button>
        <Button size="sm" disabled={busy || !reason.trim()} onClick={() => void send()}>
          {t("blockedReason.send")}
        </Button>
      </div>
    </div>
  );
}

/** The task page: a back link and the task. */
export function TaskPage({ id }: { id: string }) {
  const { t } = useTranslation(["tasks"]);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-4 md:p-8">
        <Link
          to="/tasks"
          className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-4" />
          {t("detail.back")}
        </Link>
        <TaskDetail id={id} variant="page" />
      </div>
    </div>
  );
}

/**
 * One task: its details on the left, the thread with the bot and the open question below, the properties on the right.
 * `peek` is the same task inside the side panel of the board, where the properties move under the details until the panel is wide.
 */
export function TaskDetail({
  id,
  variant,
  initial,
  knownLabels = [],
  onChange,
  onDeleted,
}: {
  id: string;
  variant: "page" | "peek";
  /** A copy of the task the caller already has, to paint at once while the fresh one loads. */
  initial?: TaskSummary;
  /** Labels in use on other tasks, offered when you add a label. */
  knownLabels?: string[];
  /** Called with the saved task, so a list around this view stays in step. */
  onChange?: (task: Task) => void;
  /** Called after the task is deleted. Without it, the view goes back to the board. */
  onDeleted?: () => void;
}) {
  const tf = useTimeFormat();
  const { t } = useTranslation(["tasks", "common"]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const taskKey = tasksQueries.detail(id).queryKey;
  // `initial` only paints the first frame; the fresh copy replaces it. It is the board's row, with only the start of the description,
  // so nothing may edit or save what it shows (see `partial` below).
  const taskQuery = useQuery({
    ...tasksQueries.detail(id),
    placeholderData: initial && asPlaceholder(initial),
    // While the server calls the bot back about this task, its progress and steps change without a click here.
    refetchInterval: (q) =>
      q.state.data?.followUp === "auto" ? pollEvery(FOLLOW_POLL_MS, false, true) : false,
  });
  const task: Task | null | undefined =
    taskQuery.isError && !taskQuery.data ? null : taskQuery.data;
  /** The description on screen is the cut one of the board's row: the task itself has not arrived. */
  const partial = taskQuery.isPlaceholderData;
  const setTask = (next: Task | null | undefined) => {
    if (next) qc.setQueryData<Task>(taskKey, next);
  };
  // A followed task refreshes its steps while the bot works.
  const steps =
    useQuery({
      ...tasksQueries.steps(id),
      refetchInterval: task?.followUp === "auto" ? pollEvery(FOLLOW_POLL_MS, false, true) : false,
    }).data ?? NO_STEPS;
  const [asking, setAsking] = useState(false);
  const [showAllLinks, setShowAllLinks] = useState(false);
  const fail = (e: unknown) => toast.error(errorMessage(e));
  const viewerId = authClient.useSession().data?.user.id;
  // A person a bot asked, who does not own the task, sees it and moves it. The chat behind it is the owner's, so it stays hidden.
  const guest = !!task && !!viewerId && task.ownerUserId !== viewerId;

  const botId = task?.botId;
  // The first page of bots and the task's own: the `@` picker of the reply and the description asks the server for the others.
  const { bots, byId, loaded: botsLoaded } = useBots([botId]);
  const bot = botId ? byId.get(botId) : undefined;

  const conversationId = guest ? undefined : task?.conversationId;
  // The newest page of the chat; the button above the thread reads the ones before it.
  const history = useMessages(conversationId ?? undefined, {
    pollWhile: (all) => (botHasTurn(all) ? pollEvery(POLL_MS, false, true) : false),
    onError: fail,
  });
  const thread = useMemo(() => visible(history.messages), [history.messages]);
  const waitingOnBot = thread.length > 0 && !pendingAnswer(thread);
  const loadThread = () => reloadMessages(qc, conversationId ?? "");

  const [blocking, setBlocking] = useState(false);
  const patch = (change: Change) => {
    const before = task;
    if (task) setTask({ ...task, ...change });
    const request = change.status ? tasksApi.move(id, change.status) : tasksApi.update(id, change);
    request.then(
      (saved) => {
        setTask(saved);
        onChange?.(saved);
      },
      (e) => {
        setTask(before);
        fail(e);
      },
    );
  };
  const remove = () =>
    tasksApi.remove(id).then(
      () => void (onDeleted ? onDeleted() : navigate({ to: "/tasks" })),
      (e) => void fail(e),
    );
  const reply = async (content: string) => {
    if (!conversationId) return;
    await chatClient
      .enqueue(conversationId, { clientRequestId: uuidv7(), content })
      .then(() => loadThread(), fail);
  };

  const { prompt, answer, rest } = useMemo(() => splitSummary(thread), [thread]);
  const summarizing = asking || (!!prompt && (!answer || answer.status === "running"));
  const summaryFailed = !summarizing && !!answer && answer.status !== "complete";
  const summarize = () => {
    setAsking(true);
    void reply(SUMMARY_PROMPT).finally(() => setAsking(false));
  };

  const pending = task && task.status !== "done" ? pendingAnswer(rest) : undefined;
  const description = task?.description ?? "";
  /** The description first, then the thread from the newest message: the links that matter are the recent ones. */
  const links = useMemo(
    () =>
      extractLinks([description, ...rest.map((m) => m.content).reverse()], window.location.origin),
    [description, rest],
  );
  const lastActivity = thread.at(-1)?.createdAt ?? task?.updatedAt;

  const peek = variant === "peek";
  return (
    <div className="@container">
      <div className="flex flex-col gap-5">
        {task === undefined ? (
          <p className="text-sm text-muted-foreground">{t("common:loading")}</p>
        ) : task === null ? (
          <Empty>{t("detail.missing")}</Empty>
        ) : (
          <div
            className={
              peek
                ? "grid gap-6 @2xl:grid-cols-[minmax(0,1fr)_14rem]"
                : "grid gap-8 lg:grid-cols-[minmax(0,1fr)_16rem]"
            }
          >
            <main className="flex min-w-0 flex-col gap-6">
              {guest ? (
                <>
                  <h1
                    className={`break-words ${peek ? "text-xl font-medium" : "text-2xl font-medium"}`}
                  >
                    {task.title}
                  </h1>
                  {task.description && (
                    <div className="text-sm">
                      <Markdown source={task.description} />
                    </div>
                  )}
                </>
              ) : (
                <>
                  <EditableText
                    key={`title-${task.updatedAt}`}
                    value={task.title}
                    label={t("detail.title")}
                    maxLength={200}
                    required
                    className={peek ? "text-xl font-medium" : "text-2xl font-medium"}
                    onSave={(title) => patch({ title })}
                  />
                  {partial ? (
                    <div className="text-sm">
                      <Markdown source={task.description} />
                    </div>
                  ) : (
                    <EditableText
                      key={`description-${task.updatedAt}`}
                      value={task.description}
                      label={t("detail.description")}
                      placeholder={t("detail.descriptionPlaceholder")}
                      maxLength={4000}
                      multiline
                      bots={bots}
                      className="text-sm"
                      onSave={(description) => patch({ description })}
                    />
                  )}
                </>
              )}
              {task.assignee === "person" &&
                task.assigneeUserId === viewerId &&
                task.status !== "done" && (
                  <section
                    aria-label={t("detail.waitingForYou")}
                    className="flex flex-col gap-2 rounded-lg border border-attention/60 bg-attention/5 p-4"
                  >
                    <Badge tone="warning">{t("detail.waitingForYou")}</Badge>
                    <p className="text-sm">{t("detail.waitingForYouText")}</p>
                    <Button
                      type="button"
                      size="sm"
                      className="self-start"
                      onClick={() => patch({ status: "done" })}
                    >
                      {t("detail.markDone")}
                    </Button>
                  </section>
                )}
              {!guest && task.parentTaskId && <StepOf parentId={task.parentTaskId} />}
              {!guest && !task.parentTaskId && <TaskSteps task={task} steps={steps} />}
              {!guest && !task.parentTaskId && (
                <TaskFollowUp task={task} onFollowUp={(followUp) => patch({ followUp })} />
              )}
              {!guest && (
                <section aria-label={t("detail.aiSummary")} className="flex flex-col gap-2">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!conversationId || summarizing}
                      title={conversationId ? undefined : t("detail.noThreadToSummarize")}
                      onClick={summarize}
                    >
                      <SparkleIcon />{" "}
                      {summarizing ? t("detail.summarizing") : t("detail.aiSummary")}
                    </Button>
                    {answer?.status === "complete" && answer.createdAt && (
                      <time
                        dateTime={answer.createdAt}
                        className="text-xs text-muted-foreground"
                        title={formatDateTime(answer.createdAt, tf)}
                      >
                        {relativeTime(answer.createdAt)}
                      </time>
                    )}
                  </div>
                  {summaryFailed && (
                    <p className="text-sm text-destructive">{t("detail.summaryFailed")}</p>
                  )}
                  {answer?.status === "complete" && !summarizing && (
                    <div className="rounded-lg border bg-muted/30 p-4 text-sm">
                      <Markdown source={answer.content} />
                    </div>
                  )}
                </section>
              )}
              {pending && (
                <section
                  aria-label={t("detail.waitingForAnswer")}
                  className="flex flex-col gap-2 rounded-lg border border-attention/60 bg-attention/5 p-4"
                >
                  <div className="flex items-center gap-2">
                    <Badge tone="warning">{t("detail.waitingForAnswer")}</Badge>
                    <time
                      dateTime={pending.createdAt}
                      className="text-xs text-muted-foreground"
                      title={pending.createdAt ? formatDateTime(pending.createdAt, tf) : undefined}
                    >
                      {pending.createdAt ? relativeTime(pending.createdAt) : ""}
                    </time>
                  </div>
                  <div className="text-sm">
                    <Markdown source={pending.content} />
                  </div>
                </section>
              )}
              {!guest && (
                <section
                  aria-label={t("detail.activity")}
                  className="flex flex-col gap-3 border-t pt-4"
                >
                  <h2 className="text-sm font-medium">{t("detail.activity")}</h2>
                  {history.older.hasMore && (
                    <LoadMore
                      trigger="press"
                      hasMore
                      loading={history.older.loading}
                      onMore={history.older.load}
                      label={t("detail.loadOlder")}
                    />
                  )}
                  {!conversationId ? (
                    <p className="text-sm text-muted-foreground">{t("detail.noThread")}</p>
                  ) : rest.length === 0 && !history.older.hasMore ? (
                    <p className="text-sm text-muted-foreground">
                      {t("detail.noMessagesInThread")}
                    </p>
                  ) : (
                    <ol className="flex flex-col gap-3">
                      {rest.map((m) => (
                        <ThreadMessage
                          key={m.id}
                          message={m}
                          bot={bot}
                          pending={m.id === pending?.id}
                        />
                      ))}
                    </ol>
                  )}
                  {conversationId && <ReplyBox bots={bots} onSend={reply} />}
                </section>
              )}
            </main>
            <aside className={`flex flex-col gap-6 text-sm ${peek ? "" : "lg:pt-2"}`}>
              <section aria-label={t("detail.properties")} className="flex flex-col gap-2">
                <h2 className="text-xs font-medium text-muted-foreground">
                  {t("detail.properties")}
                </h2>
                <Menu
                  asChild
                  hover={false}
                  title=""
                  floatingClassName="w-44"
                  label={
                    <button
                      type="button"
                      className="inline-flex w-fit items-center gap-1.5 rounded-md border px-2.5 py-1 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring data-open:bg-muted"
                    >
                      {statusLabel(task.status)}
                      <CaretDownIcon aria-hidden="true" className="size-3" />
                    </button>
                  }
                >
                  {TASK_COLUMNS.filter((c) => c.status !== task.status).map((c) => (
                    <MenuItem
                      key={c.status}
                      title={t(c.labelKey)}
                      // Someone else's task moved to Blocked comes with a reason: the owner has to know what is in the way.
                      onClick={() =>
                        guest && c.status === "blocked"
                          ? setBlocking(true)
                          : patch({ status: c.status })
                      }
                    >
                      {t(c.labelKey)}
                    </MenuItem>
                  ))}
                </Menu>
                {blocking && (
                  <BlockedReason
                    bots={bots}
                    onCancel={() => setBlocking(false)}
                    onSend={async (reason) => {
                      const saved = await tasksApi.block(id, reason);
                      setTask(saved);
                      onChange?.(saved);
                      setBlocking(false);
                    }}
                  />
                )}
                {guest ? (
                  <p className="inline-flex items-center gap-1.5">
                    <PriorityIcon priority={task.priority} />
                    {priorityLabel(task.priority)}
                  </p>
                ) : (
                  <Menu
                    asChild
                    hover={false}
                    title=""
                    floatingClassName="w-44"
                    label={
                      // No hint: it shows the priority name.
                      <button
                        type="button"
                        aria-label={t("detail.priority", {
                          priority: priorityLabel(task.priority),
                        })}
                        className="inline-flex w-fit items-center gap-1.5 rounded-md border px-2.5 py-1 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring data-open:bg-muted"
                      >
                        <PriorityIcon priority={task.priority} />
                        {priorityLabel(task.priority)}
                        <CaretDownIcon aria-hidden="true" className="size-3" />
                      </button>
                    }
                  >
                    {TASK_PRIORITIES.filter((p) => p.priority !== task.priority).map((p) => (
                      <MenuItem
                        key={p.priority}
                        title={t(p.labelKey)}
                        onClick={() => patch({ priority: p.priority })}
                      >
                        <PriorityIcon priority={p.priority} />
                        {t(p.labelKey)}
                      </MenuItem>
                    ))}
                  </Menu>
                )}
                {!guest && (
                  <LabelsEditor
                    labels={task.labels}
                    known={knownLabels}
                    onChange={(labels) => patch({ labels })}
                  />
                )}
                {task.assignee === "person" && (
                  <div className="inline-flex items-center gap-1.5">
                    <UserCircleIcon aria-hidden className="size-5 text-muted-foreground" />
                    <span className="text-muted-foreground">{t("detail.assignedTo")}</span>{" "}
                    {task.assigneeUserId === viewerId ? (
                      t("detail.you")
                    ) : (
                      <PersonIdentity
                        card
                        size={24}
                        person={{
                          name: task.assigneeName ?? t("detail.aPerson"),
                          title: task.assigneeTitle,
                          ...(task.assigneeUserId ? { userId: task.assigneeUserId } : {}),
                        }}
                      />
                    )}
                  </div>
                )}
                {task.botId && !guest && (
                  <BotIdentity
                    bot={
                      // Only once the answer is in is a missing bot a deleted one.
                      bot ?? { id: task.botId, name: botsLoaded ? t("detail.deletedBot") : "" }
                    }
                    size={24}
                    sub={task.assignee === "person" ? t("detail.askedBy") : t("detail.assignedBot")}
                  />
                )}
              </section>
              {conversationId && (
                <section aria-label={t("detail.summary")} className="flex flex-col gap-1">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    {t("detail.summary")}
                  </h2>
                  <p>
                    {pending
                      ? t("detail.waitingForAnswer")
                      : waitingOnBot
                        ? t("detail.botWorking")
                        : rest.length
                          ? t("detail.noOpenQuestion")
                          : t("detail.noMessages")}
                  </p>
                  <p className="text-muted-foreground">
                    {/* With older messages not read yet, the numbers are of the latest ones only, and say so. */}
                    {t(history.older.hasMore ? "detail.messagesLatest" : "detail.messages", {
                      count: rest.length,
                      mine: rest.filter((m) => m.role === "user").length,
                    })}
                  </p>
                  {lastActivity && (
                    <p className="text-muted-foreground" title={formatDateTime(lastActivity, tf)}>
                      {t("detail.lastActivity", { when: relativeTime(lastActivity) })}
                    </p>
                  )}
                </section>
              )}
              {links.length > 0 && (
                <section aria-label={t("detail.links")} className="flex flex-col gap-1">
                  <h2 className="text-xs font-medium text-muted-foreground">{t("detail.links")}</h2>
                  <ul className="flex flex-col gap-1">
                    {(showAllLinks ? links : links.slice(0, LINKS_SHOWN)).map((l) => (
                      <li key={l.url} className="min-w-0">
                        {l.internal ? (
                          <Link to={l.url as never} className="block truncate hover:underline">
                            {l.label}
                          </Link>
                        ) : (
                          <a
                            href={l.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={l.url}
                            className="block truncate hover:underline"
                          >
                            {l.label}
                          </a>
                        )}
                      </li>
                    ))}
                  </ul>
                  {links.length > LINKS_SHOWN && (
                    <button
                      type="button"
                      onClick={() => setShowAllLinks((v) => !v)}
                      className="w-fit text-xs text-muted-foreground hover:text-foreground"
                    >
                      {showAllLinks
                        ? t("detail.showFewer")
                        : t("detail.showMore", { hidden: links.length - LINKS_SHOWN })}
                    </button>
                  )}
                </section>
              )}
              <section
                aria-label={t("detail.dates")}
                className="flex flex-col gap-1 text-muted-foreground"
              >
                <h2 className="text-xs font-medium">{t("detail.dates")}</h2>
                <p title={formatDateTime(task.createdAt, tf)}>
                  {t("card.created", { when: relativeTime(task.createdAt) })}
                </p>
                <p title={formatDateTime(task.updatedAt, tf)}>
                  {t("card.updated", { when: relativeTime(task.updatedAt) })}
                </p>
              </section>
              <div className="flex flex-col items-start gap-2">
                {conversationId && (
                  <Link
                    to="/chat/{-$chatId}"
                    params={{ chatId: conversationId }}
                    className="inline-flex items-center gap-1.5 hover:underline"
                  >
                    <ChatIcon aria-hidden="true" className="size-4" /> {t("detail.openChat")}
                  </Link>
                )}
                {!guest && (
                  <ConfirmButton
                    label={t("common:delete")}
                    question={t("detail.deleteQuestion")}
                    confirmLabel={t("common:delete")}
                    variant="destructive"
                    onConfirm={remove}
                  />
                )}
              </div>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}

function ThreadMessage({
  message,
  bot,
  pending,
}: {
  message: Message;
  bot: Bot | undefined;
  pending: boolean;
}) {
  const { t } = useTranslation(["tasks"]);
  const mine = message.role === "user";
  return (
    <li
      className={`flex flex-col gap-1 rounded-md border p-3 text-sm ${mine ? "bg-muted/40" : "bg-background"} ${pending ? "border-attention/60" : ""}`}
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">
          {mine ? t("message.you") : (bot?.name ?? t("message.bot"))}
        </span>
        {message.createdAt && (
          <time dateTime={message.createdAt}>{relativeTime(message.createdAt)}</time>
        )}
        {message.status === "running" && <Badge>{t("message.working")}</Badge>}
        {(message.status === "failed" || message.queue === "failed") && (
          <Badge tone="danger">{t("message.failed")}</Badge>
        )}
      </div>
      <Markdown source={message.content} />
    </li>
  );
}

function ReplyBox({ bots, onSend }: { bots: Bot[]; onSend: (content: string) => Promise<void> }) {
  const { t } = useTranslation(["tasks"]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const submit = async () => {
    const content = text.trim();
    if (!content || sending) return;
    setSending(true);
    await onSend(content);
    setText("");
    setSending(false);
  };
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <MentionField
        aria-label={t("message.reply")}
        placeholder={t("message.replyPlaceholder")}
        rows={3}
        maxLength={20000}
        value={text}
        onChange={setText}
        bots={bots}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void submit();
          }
        }}
        className={field}
      />
      <Button type="submit" size="sm" className="self-end" disabled={!text.trim() || sending}>
        <PaperPlaneRightIcon /> {t("message.send")}
      </Button>
    </form>
  );
}

/** Text that saves when it loses focus, and only when it changed. An empty value is kept out when `required`. */
function EditableText({
  value,
  label: name,
  placeholder,
  maxLength,
  multiline,
  required,
  className,
  bots,
  onSave,
}: {
  value: string;
  label: string;
  placeholder?: string;
  maxLength: number;
  multiline?: boolean;
  required?: boolean;
  className: string;
  /** The `@` and `#` picker of the chat, on a multiline text. */
  bots?: Bot[];
  onSave: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const save = () => {
    const next = draft.trim();
    if (next === value || (required && !next)) return setDraft(value);
    onSave(next);
  };
  const shared = {
    "aria-label": name,
    placeholder,
    maxLength,
    value: draft,
    onBlur: save,
    className: `w-full min-w-0 rounded-md bg-transparent px-1 -mx-1 placeholder:text-muted-foreground hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring/40 focus-within:bg-muted/40 focus-within:outline-2 focus-within:outline-ring/40 ${className}`,
  };
  return multiline ? (
    <MentionField
      {...shared}
      rows={4}
      value={draft}
      onChange={setDraft}
      bots={bots ?? []}
      onBlur={save}
    />
  ) : (
    <input
      {...shared}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}
