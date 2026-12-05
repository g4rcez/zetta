import { Alert } from "@g4rcez/components/alert";
import { ArrowLeftIcon, PaperPlaneRightIcon } from "@phosphor-icons/react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { BotIdentity } from "@/components/bot-identity";
import { LoadMore } from "@/components/load-more";
import { Button, Select } from "@/components/ui";
import { UserAvatar } from "@/components/user-avatar";
import { t as translate, useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";
import { flatItems } from "@/lib/page";
import { catchUpItemSearch } from "../catch-up/catch-up-search";
import { errorMessage, type Bot } from "../chat/chat-client";
import { useBots } from "../chat/use-bots";
import { MentionField, MentionTextarea } from "../chat/mention";
import { relativeTime } from "../shared/relative-time";
import { Badge, Empty, Loading, Panel } from "../shared/ui";
import { LabelChip, StatusIcon } from "../tasks/task-badges";
import { TASK_COLUMNS, tasksApi } from "../tasks/tasks-api";
import { HealthBadge, ProjectProgress } from "./project-bits";
import { ProjectBrief, ProjectSettings } from "./project-settings";
import { workByWorker, type WorkGroup, type Worker } from "./project-work";
import {
  projectsApi,
  projectsQueries,
  type NeedsYou,
  type ProjectDetail,
  type ProjectTask,
  type WorkTarget,
} from "./projects-api";

type Bots = ReadonlyMap<string, Bot>;
const statusLabel = (status: ProjectTask["status"]) =>
  translate(TASK_COLUMNS.find((c) => c.status === status)!.labelKey);

/**
 * One project, in the order a manager asks about it: where it stands, what waits on them, who is doing what, what was finished, then
 * asking for something new. The brief and the settings come last. A person who is not the owner reads the same page without the flags
 * and without anything to change.
 */
export function ProjectPage({ id }: { id: string }) {
  const { t } = useTranslation(["projects"]);
  const { data: project, error, isPending } = useQuery(projectsQueries.detail(id));
  const open = useInfiniteQuery(projectsQueries.tasks(id));
  const tasks = flatItems(open.data);
  // The first page of bots and the ones the project names, read by id when no page holds them.
  const { bots: botList, byId: bots } = useBots([
    ...(project?.bots.map((b) => b.id) ?? []),
    ...(project?.needsYou.map((n) => n.botId) ?? []),
    ...tasks.map((x) => x.botId),
    ...(project?.shipped.map((x) => x.botId) ?? []),
  ]);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-6xl min-w-0 flex-col gap-6 p-4 md:p-8">
        <Link
          to="/projects"
          className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-4" />
          {t("title")}
        </Link>
        {(error ?? open.error) && <Alert theme="danger">{errorMessage(error ?? open.error)}</Alert>}
        {isPending && <Loading />}
        {project && (
          <ProjectView
            project={project}
            open={{
              tasks,
              read: open.data ? (open.hasNextPage ? "part" : "all") : "none",
              failed: open.isError,
              loadingMore: open.isFetchingNextPage,
              more: () => void open.fetchNextPage(),
            }}
            bots={bots}
            botList={botList}
          />
        )}
      </div>
    </div>
  );
}

/** The open tasks read so far, and whether that is all of them. */
type OpenWork = {
  tasks: ProjectTask[];
  read: "none" | "part" | "all";
  failed: boolean;
  loadingMore: boolean;
  more: () => void;
};

function ProjectView({
  project,
  open,
  bots,
  botList,
}: {
  project: ProjectDetail;
  open: OpenWork;
  bots: Bots;
  botList: Bot[];
}) {
  const { t } = useTranslation(["projects"]);
  const owner = project.role === "owner";
  const groups =
    open.read === "none" ? [] : workByWorker({ ...project, tasks: open.tasks }, open.read);
  const now = Date.now();
  return (
    <>
      <header className="space-y-2 border-b pb-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="min-w-0 text-2xl text-balance">{project.name}</h1>
          <HealthBadge health={project.health} />
          <ProjectProgress counts={project.counts} />
        </div>
        <p className="text-pretty text-muted-foreground">{project.health.sentence}</p>
        {project.labels.length > 0 && (
          <p className="flex flex-wrap gap-1">
            {project.labels.map((l) => (
              <LabelChip key={l} label={l} />
            ))}
          </p>
        )}
      </header>
      {owner && project.needsYou.length > 0 && (
        <Panel
          title={t("page.needsYou")}
          count={project.needsYou.length}
          description={t("page.needsYouHint")}
        >
          <ul className="divide-y">
            {project.needsYou.map((n) => (
              <NeedsYouRow key={n.taskId} item={n} bots={bots} />
            ))}
          </ul>
        </Panel>
      )}
      <Panel
        title={t("page.inProgress")}
        count={project.counts.total - project.counts.done}
        description={t("page.inProgressHint")}
      >
        {open.read === "none" ? (
          // A read that failed says so at the top of the page.
          !open.failed && <Loading />
        ) : groups.length ? (
          <div className="space-y-5">
            {groups.map((g) => (
              <WorkerGroup key={g.key} group={g} bots={bots} botList={botList} now={now} />
            ))}
            {open.read === "part" && (
              <LoadMore hasMore loading={open.loadingMore} onMore={open.more} />
            )}
          </div>
        ) : (
          <Empty>{owner ? t("page.emptyForOwner") : t("page.emptyForMember")}</Empty>
        )}
      </Panel>
      <Panel title={t("page.doneThisWeek")} count={project.shipped.length}>
        {project.shipped.length ? (
          <ul className="divide-y">
            {project.shipped.map((task) => (
              <li key={task.id} className="flex items-center gap-2 py-2 text-sm">
                <StatusIcon status="done" />
                <TaskTitle task={task} />
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {relativeTime(task.updatedAt, now)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{t("page.nothingDone")}</p>
        )}
      </Panel>
      {owner && <AskBox project={project} bots={bots} botList={botList} />}
      <ProjectBrief project={project} botList={botList} />
      {owner && <MemoryPanel project={project} now={now} />}
      {owner && <ProjectSettings project={project} />}
    </>
  );
}

/** The name of a task: a link for whoever may open it, plain text for a colleague who may not. */
function TaskTitle({ task }: { task: Pick<ProjectTask, "id" | "title" | "canOpen"> }) {
  if (!task.canOpen) return <span className="min-w-0 truncate">{task.title}</span>;
  return (
    <Link
      to="/tasks/$taskId"
      params={{ taskId: task.id }}
      className="min-w-0 truncate font-medium underline-offset-4 hover:underline"
    >
      {task.title}
    </Link>
  );
}

const WHY_KEY = {
  card: "projects:page.waitingForAnswer",
  blocked: "projects:page.blocked",
  review: "projects:page.review",
} as const satisfies Record<NeedsYou["why"], string>;

function NeedsYouRow({ item, bots }: { item: NeedsYou; bots: Bots }) {
  const { t } = useTranslation(["projects"]);
  const bot = item.botId ? bots.get(item.botId) : undefined;
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 text-sm">
      <div className="min-w-0 flex-1 basis-72 space-y-1">
        <p className="flex flex-wrap items-center gap-2">
          <TaskTitle task={{ id: item.taskId, title: item.title, canOpen: true }} />
          <Badge tone="warning">{t(WHY_KEY[item.why])}</Badge>
        </p>
        {item.text && <p className="line-clamp-3 text-pretty text-muted-foreground">{item.text}</p>}
        <p className="text-xs text-muted-foreground">
          {item.assigneeName
            ? t("page.with", { name: item.assigneeName })
            : bot
              ? t("page.with", { name: bot.name })
              : t("page.nobodyOnIt")}
        </p>
      </div>
      {item.cardId ? (
        <Link
          to="/catch-up"
          search={catchUpItemSearch(`card:${item.cardId}`)}
          className="shrink-0 font-medium text-primary underline-offset-4 hover:underline"
        >
          {t("page.answerInInbox")}
        </Link>
      ) : (
        <Link
          to="/tasks/$taskId"
          params={{ taskId: item.taskId }}
          className="shrink-0 font-medium text-primary underline-offset-4 hover:underline"
        >
          {t("page.openTask")}
        </Link>
      )}
    </li>
  );
}

function WorkerFace({ worker, bots }: { worker: Worker; bots: Bots }) {
  const { t } = useTranslation(["projects"]);
  if (worker.kind === "bot")
    return (
      <BotIdentity
        bot={bots.get(worker.id) ?? { id: worker.id, name: worker.name }}
        size={24}
        className="flex-none"
      />
    );
  if (worker.kind === "person")
    return (
      <span className="flex min-w-0 items-center gap-2.5">
        <UserAvatar name={worker.name} size={24} />
        <span className="truncate text-sm font-medium">{worker.name}</span>
      </span>
    );
  return <span className="text-sm font-medium text-muted-foreground">{t("nobodyYet")}</span>;
}

/**
 * "Tell them…": the manager writes about one task to whoever does it, without opening a chat. A bot reads it at once; a person gets
 * it in their Inbox. The box opens under the row and closes when the words are sent.
 */
function TellBox({
  task,
  worker,
  botList,
}: {
  task: Pick<ProjectTask, "id" | "title">;
  worker: Exclude<Worker, { kind: "nobody" }>;
  botList: Bot[];
}) {
  const { t } = useTranslation(["projects", "common"]);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const label =
    worker.kind === "bot"
      ? t("page.tellIt")
      : t("page.tellName", { name: worker.name.split(" ")[0] });
  async function send() {
    const words = text.trim();
    if (!words || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const { done } = await tasksApi.tell(task.id, words);
      setText("");
      setOpen(false);
      toast.success(done);
    } catch (x) {
      setError(errorMessage(x));
    } finally {
      setBusy(false);
    }
  }
  if (!open)
    return (
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>
        {label}
      </Button>
    );
  return (
    <div className="basis-full space-y-2 rounded-lg border bg-muted/30 p-3">
      <MentionField
        aria-label={t("page.tellLabel", { name: worker.name, task: task.title })}
        bots={botList}
        rows={2}
        autoFocus
        maxLength={4000}
        disabled={busy}
        placeholder={worker.kind === "bot" ? t("page.tellBotExample") : t("page.tellPersonExample")}
        wrapperClassName="rounded-lg border bg-background px-3 py-2"
        value={text}
        onChange={setText}
        onKeyDown={(e) => {
          // Ctrl or Cmd with Enter sends; Enter alone adds a line.
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send();
          }
        }}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
          {t("common:cancel")}
        </Button>
        <Button size="sm" disabled={busy || !text.trim()} onClick={() => void send()}>
          {busy ? t("page.sending") : t("page.send")}
        </Button>
      </div>
    </div>
  );
}

function WorkerGroup({
  group,
  bots,
  botList,
  now,
}: {
  group: WorkGroup;
  bots: Bots;
  botList: Bot[];
  now: number;
}) {
  const { t } = useTranslation(["projects"]);
  return (
    <section aria-label={group.worker.kind === "nobody" ? t("nobodyYet") : group.worker.name}>
      <WorkerFace worker={group.worker} bots={bots} />
      {group.tasks.length ? (
        <ul className="mt-2 divide-y border-l-2 pl-3">
          {group.tasks.map((task) => (
            <li key={task.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
              <StatusIcon status={task.status} />
              <TaskTitle task={task} />
              <span className="text-xs text-muted-foreground">{statusLabel(task.status)}</span>
              {task.stepsTotal > 0 && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {t("page.steps", { done: task.stepsDone, count: task.stepsTotal })}
                </span>
              )}
              {task.followUp === "paused" && <Badge tone="warning">{t("page.stopped")}</Badge>}
              <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                {relativeTime(task.updatedAt, now)}
              </span>
              {task.canTell && group.worker.kind !== "nobody" && (
                <TellBox task={task} worker={group.worker} botList={botList} />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 pl-3 text-sm text-muted-foreground">{t("page.nothingOpen")}</p>
      )}
    </section>
  );
}

/** What the bots of the project wrote down for each other. The owner reads it here and corrects it on the Memory page. */
function MemoryPanel({ project, now }: { project: ProjectDetail; now: number }) {
  const { t } = useTranslation(["projects"]);
  const { items, total } = project.memory;
  return (
    <Panel
      title={t("memory.title")}
      count={total}
      description={t("memory.hint")}
      action={
        total > 0 && (
          <Link
            to="/memory"
            search={{ project: project.id }}
            className="text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            {t("memory.seeAll")}
          </Link>
        )
      }
    >
      {items.length ? (
        <ul className="divide-y">
          {items.map((n) => (
            <li key={n.slug} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-sm">
              <Link
                to="/memory/$slug"
                params={{ slug: n.slug }}
                className="font-medium underline-offset-4 hover:underline"
              >
                {n.title}
              </Link>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">{n.howto}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {relativeTime(n.updatedAt, now)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-pretty text-muted-foreground">{t("memory.empty")}</p>
      )}
    </Panel>
  );
}

/**
 * The manager asks for something without leaving the page: who, and what in their own words. The task appears in the list above as soon
 * as it is sent; a bot is told in its chat, a person gets it in their Inbox.
 */
function AskBox({
  project,
  bots,
  botList,
}: {
  project: ProjectDetail;
  bots: Bots;
  botList: Bot[];
}) {
  const { t } = useTranslation(["projects"]);
  const qc = useQueryClient();
  const options = [
    ...project.bots.map((b) => ({ value: `bot:${b.id}`, label: bots.get(b.id)?.name ?? b.name })),
    ...project.people.map((p) => ({ value: `person:${p.userId}`, label: p.name })),
  ];
  const [to, setTo] = useState(options[0]?.value ?? "");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Someone who left the project is no longer a choice: fall back to the first one who is.
  const chosen = options.some((o) => o.value === to) ? to : (options[0]?.value ?? "");
  async function send() {
    const what = text.trim();
    if (!what || !chosen || busy) return;
    const [kind, ...rest] = chosen.split(":");
    const target: WorkTarget = { kind: kind as WorkTarget["kind"], id: rest.join(":") };
    setBusy(true);
    setError(undefined);
    try {
      await projectsApi.ask(project.id, target, what);
      setText("");
      await qc.invalidateQueries({ queryKey: ["projects"] });
      toast.success(target.kind === "bot" ? t("ask.sentToBot") : t("ask.sentToPerson"));
    } catch (x) {
      setError(errorMessage(x));
    } finally {
      setBusy(false);
    }
  }
  if (!options.length)
    return (
      <Panel title={t("ask.title")}>
        <p className="text-sm text-pretty text-muted-foreground">{t("ask.nobody")}</p>
      </Panel>
    );
  return (
    <Panel title={t("ask.title")} description={t("ask.hint")}>
      <div className="flex flex-wrap items-end gap-3">
        <Select
          title={t("ask.who")}
          required={false}
          container="w-56 max-w-full"
          value={chosen}
          options={options}
          onChange={(e) => setTo(e.target.value)}
        />
        <MentionTextarea
          title={t("ask.what")}
          className="min-w-0 flex-1 basis-80"
          bots={botList}
          rows={2}
          maxLength={4000}
          placeholder={t("ask.example")}
          value={text}
          onChange={setText}
          onKeyDown={(e) => {
            // Ctrl or Cmd with Enter sends; Enter alone adds a line.
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <Button disabled={busy || !text.trim()} onClick={() => void send()}>
          <PaperPlaneRightIcon aria-hidden="true" className="size-4" />
          {busy ? t("page.sending") : t("ask.submit")}
        </Button>
      </div>
      {error && <Alert theme="danger">{error}</Alert>}
    </Panel>
  );
}
