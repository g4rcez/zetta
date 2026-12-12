import { Alert } from "@g4rcez/components/alert";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";

import { BotAvatar } from "@/components/bot-avatar";
import { BotIdentity } from "@/components/bot-identity";
import { Button } from "@/components/ui";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";
import { useTranslation } from "@/i18n";
import { relativeTime } from "../shared/relative-time";
import { ApiError, call } from "../chat/chat-client";
import { Badge, ConfirmButton, Empty, Loading } from "../shared/ui";
import { Fold } from "./fold";
import { useAction } from "./use-action";
import { useBotsById, useChief } from "../chat/use-bots";
import { path, memoryQueries, type Bot, type Brief, type Checks, type Problem } from "./memory-api";
import { savedSlugs } from "./memory-health";

const SHOWN = 6;
type Deleted = { slug: string; title: string; status: "current" | "stale" };
/** What a review job is called in "Background work". */
const JOB_KEY = {
  all: "memory:health.job.all",
  brokenLinks: "memory:health.job.brokenLinks",
  unlinked: "memory:health.job.unlinked",
  old: "memory:health.job.old",
  stale: "memory:health.job.stale",
  unsourced: "memory:health.job.unsourced",
} as const satisfies Record<Problem, string>;
const ACTIVE = ["pending", "running"];
const POLL_MS = 5000;

/** A group of items with the same problem; each row carries the one action that fixes it. */
function Group({
  title,
  hint,
  count,
  action,
  children,
}: {
  title: string;
  hint: string;
  count: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation(["memory"]);
  if (!count) return null;
  return (
    <section aria-label={title} className="space-y-1.5 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h3 className="flex items-center gap-2 text-sm">
          {title} <Badge tone="warning">{count}</Badge>
        </h3>
        {action}
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
      <ul className="space-y-3">{children}</ul>
      {count > SHOWN && (
        <p className="text-xs text-muted-foreground">{t("health.more", { rest: count - SHOWN })}</p>
      )}
    </section>
  );
}

const Row = ({ children }: { children: ReactNode }) => (
  <li className="space-y-1 text-sm">{children}</li>
);
function ItemLink({ brief }: { brief: Brief }) {
  return (
    <Link
      to="/memory/$slug"
      params={{ slug: brief.slug }}
      className="line-clamp-2 break-words hover:underline"
    >
      {brief.title}
    </Link>
  );
}

/** Deleting is archiving: bots stop reading the item and the checks skip it, and the item page can restore it. */
function DeleteItem({ title, onConfirm }: { title: string; onConfirm: () => Promise<void> }) {
  const { t } = useTranslation(["memory", "common"]);
  return (
    <span className="ms-auto">
      <ConfirmButton
        size="xs"
        label={t("common:delete")}
        question={t("health.deleteQuestion", { title })}
        confirmLabel={t("common:delete")}
        onConfirm={onConfirm}
      />
    </span>
  );
}

/** What the last delete removed, with the way back. */
function UndoBar({ title, onUndo }: { title: string; onUndo: () => void }) {
  const { t } = useTranslation(["memory"]);
  return (
    <p role="status" className="flex flex-wrap items-center gap-2 text-sm">
      <span className="line-clamp-1 break-words">{t("health.deleted", { title })}</span>
      <Button size="xs" variant="outline" onClick={onUndo}>
        {t("health.undo")}
      </Button>
    </p>
  );
}

/** The row of actions of one item; the delete sits at the far end. */
function RowActions({ children }: { children: ReactNode }) {
  return <span className="flex flex-wrap items-center gap-x-3 gap-y-1">{children}</span>;
}

const JOB_STATUS = {
  pending: { key: "memory:jobStatus.working", tone: "neutral" },
  running: { key: "memory:jobStatus.working", tone: "neutral" },
  done: { key: "memory:jobStatus.done", tone: "success" },
  failed: { key: "memory:jobStatus.failed", tone: "danger" },
  skipped: { key: "memory:jobStatus.skipped", tone: "neutral" },
  blocked: { key: "memory:jobStatus.blocked", tone: "warning" },
} as const;

/** One background job: what it does, which bot did it, and where to read the chat of a review. */
function JobRow({ job: j, bots }: { job: Checks["jobs"][number]; bots: Bot[] }) {
  const { t } = useTranslation(["memory"]);
  const tf = useTimeFormat();
  const status = JOB_STATUS[j.status as keyof typeof JOB_STATUS] ?? JOB_STATUS.skipped;
  const who =
    bots.find((b) => b.id === j.botId) ??
    (j.botId ? { id: j.botId, name: j.botName ?? t("general.aBot") } : undefined);
  const slugs = savedSlugs(j.result);
  const note = j.status === "done" && !slugs.length ? j.result : undefined;
  return (
    <li className="space-y-1 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <Badge tone={status.tone}>{t(status.key)}</Badge>
        {j.kind === "review"
          ? t(JOB_KEY[j.problem])
          : j.kind === "ingest"
            ? t("health.addedSource", { title: j.sourceTitle ?? t("health.aSource") })
            : j.source === "loop"
              ? t("health.learnedGoal")
              : t("health.learnedTask")}
      </p>
      {who ? (
        <BotIdentity
          bot={who}
          size={20}
          sub={
            <time dateTime={j.createdAt} title={formatDateTime(j.createdAt, tf)}>
              {relativeTime(j.createdAt)}
            </time>
          }
        />
      ) : (
        <p className="text-xs text-muted-foreground">{relativeTime(j.createdAt)}</p>
      )}
      {slugs.length > 0 && (
        <p className="text-xs break-words text-muted-foreground">
          {t("health.savedItems")}{" "}
          {slugs.map((s, i) => (
            <span key={s}>
              {i > 0 && ", "}
              <Link to="/memory/$slug" params={{ slug: s }} className="hover:underline">
                {s}
              </Link>
            </span>
          ))}
        </p>
      )}
      {note && <p className="text-xs break-words text-muted-foreground">{note}</p>}
      {j.status === "failed" && (
        <p className="text-xs text-muted-foreground">{t("health.stopped")}</p>
      )}
      {j.conversationId && (
        <Link
          to="/chat/{-$chatId}"
          params={{ chatId: j.conversationId }}
          className="inline-block text-xs underline"
        >
          {t("general.openChat")}
        </Link>
      )}
    </li>
  );
}

/** The button of a group: the chief's avatar and name, so it is clear who does the work. */
function FixButton({
  chief,
  working,
  label,
  onAsk,
}: {
  chief: Bot | undefined;
  working: boolean;
  label: string;
  onAsk: () => void;
}) {
  const { t } = useTranslation(["memory"]);
  return (
    <Button size="xs" variant="outline" disabled={working} onClick={onAsk} className="shrink-0">
      {chief && <BotAvatar bot={chief} size={16} />}
      {working ? t("health.working") : label}
    </Button>
  );
}

/** What needs work in the memory, grouped by problem, with a button for each fix, and what the background jobs changed. */
export function HealthPanel() {
  const { chief } = useChief();
  const { t } = useTranslation(["memory", "common"]);
  // While the chief works the panel follows: the groups shrink as items are fixed, and the job ends here.
  const working = (d: Checks | undefined) =>
    d?.jobs.some((j) => j.kind === "review" && ACTIVE.includes(j.status)) ?? false;
  const checks = useQuery({
    ...memoryQueries.checks(),
    refetchInterval: (q) => (working(q.state.data) ? POLL_MS : false),
  });
  const data = checks.data;
  const failed = checks.isError;
  const { run, feedback } = useAction();
  const [deleted, setDeleted] = useState<Deleted>();
  // The bots the background jobs ran on, for their pictures and names.
  const jobBots = useBotsById(data?.jobs.map((j) => j.botId) ?? []).bots;
  if (failed && !data)
    return (
      <Fold title={t("health.title")}>
        <Alert theme="danger">
          {t("health.checksFailed")}{" "}
          <Button size="xs" variant="outline" onClick={() => void checks.refetch()}>
            {t("common:tryAgain")}
          </Button>
        </Alert>
      </Fold>
    );
  if (!data)
    return (
      <Fold title={t("health.title")}>
        <Loading />
      </Fold>
    );
  const c = data.checks;
  const total =
    c.brokenLinks.length + c.stale.length + c.old.length + c.unlinked.length + c.unsourced.length;
  const workingOn = (p: Problem) =>
    data.jobs.some((j) => j.kind === "review" && j.problem === p && ACTIVE.includes(j.status));
  const ask = (problem: Problem) =>
    run(
      async () => {
        try {
          await call("/api/memory-review", "POST", { problem });
        } catch (e) {
          throw e instanceof ApiError && e.status === 404 ? new Error(t("health.needsChief")) : e;
        }
      },
      t("health.workingOnIt", { name: chief?.name ?? t("general.yourChief") }),
    );
  const chiefName = chief?.name ?? t("health.theChief");
  const fixLabel = t("health.askToFix", { name: chiefName });
  const setStatus = (slug: string, status: string, done: string) =>
    run(() => call(path(slug), "PATCH", { status }), done);
  const small = "shrink-0";
  const confirmItem = (slug: string) =>
    run(() => call(`${path(slug)}/confirm`, "POST"), t("health.markedCurrent"));
  const remove = (b: Brief) =>
    run(async () => {
      await call(path(b.slug), "PATCH", { status: "archived" });
      setDeleted({
        slug: b.slug,
        title: b.title,
        status: b.status === "stale" ? "stale" : "current",
      });
    }, "");
  const undo = (d: Deleted) =>
    run(async () => {
      await call(path(d.slug), "PATCH", { status: d.status });
      setDeleted(undefined);
    }, t("health.restored"));
  return (
    <Fold title={t("health.title")} count={total}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-pretty text-muted-foreground">{t("health.intro")}</p>
        {total > 0 && (
          <FixButton
            chief={chief}
            working={workingOn("all")}
            label={t("health.askToFixAll", { name: chiefName })}
            onAsk={() => void ask("all")}
          />
        )}
      </div>
      {deleted && <UndoBar title={deleted.title} onUndo={() => void undo(deleted)} />}
      {total === 0 && <Empty>{t("health.nothing")}</Empty>}
      <Group
        title={t("health.brokenLinks")}
        action={
          <FixButton
            chief={chief}
            working={workingOn("brokenLinks")}
            label={fixLabel}
            onAsk={() => void ask("brokenLinks")}
          />
        }
        hint={t("health.brokenLinksHint")}
        count={c.brokenLinks.length}
      >
        {c.brokenLinks.slice(0, SHOWN).map((l) => (
          <Row key={`${l.slug}:${l.target}`}>
            <span className="line-clamp-2 break-words">
              <Link to="/memory/$slug" params={{ slug: l.slug }} className="hover:underline">
                {l.slug}
              </Link>{" "}
              → [[{l.target}]]
            </span>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Link
                to="/memory"
                search={{ create: l.target } as never}
                className={`${small} text-xs underline`}
              >
                {t("general.createIt")}
              </Link>
              <Link
                to="/memory/$slug"
                params={{ slug: l.slug }}
                search={{ edit: "1", assist: "links" } as never}
                className={`${small} text-xs underline`}
              >
                {t("health.fixLink")}
              </Link>
            </span>
          </Row>
        ))}
      </Group>
      <Group
        title={t("health.stale")}
        action={
          <FixButton
            chief={chief}
            working={workingOn("stale")}
            label={fixLabel}
            onAsk={() => void ask("stale")}
          />
        }
        hint={t("health.staleHint")}
        count={c.stale.length}
      >
        {c.stale.slice(0, SHOWN).map((b) => (
          <Row key={b.slug}>
            <ItemLink brief={b} />
            <RowActions>
              <Button size="xs" variant="outline" onClick={() => void confirmItem(b.slug)}>
                {t("health.stillTrue")}
              </Button>
              <Link
                to="/memory/$slug"
                params={{ slug: b.slug }}
                search={{ edit: "1", assist: "tidy" } as never}
                className={`${small} text-xs underline`}
              >
                {t("health.tidyWithHelp")}
              </Link>
              <DeleteItem title={b.title} onConfirm={() => remove(b)} />
            </RowActions>
          </Row>
        ))}
      </Group>
      <Group
        title={t("health.old")}
        action={
          <FixButton
            chief={chief}
            working={workingOn("old")}
            label={fixLabel}
            onAsk={() => void ask("old")}
          />
        }
        hint={t("health.oldHint")}
        count={c.old.length}
      >
        {c.old.slice(0, SHOWN).map((b) => (
          <Row key={b.slug}>
            <ItemLink brief={b} />
            <RowActions>
              <Button size="xs" variant="outline" onClick={() => void confirmItem(b.slug)}>
                {t("health.stillTrue")}
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => void setStatus(b.slug, "stale", t("general.markedStale"))}
              >
                {t("general.markStale")}
              </Button>
              <Link
                to="/memory/$slug"
                params={{ slug: b.slug }}
                search={{ edit: "1", assist: "tidy" } as never}
                className={`${small} text-xs underline`}
              >
                {t("health.review")}
              </Link>
              <DeleteItem title={b.title} onConfirm={() => remove(b)} />
            </RowActions>
          </Row>
        ))}
      </Group>
      <Group
        title={t("health.unlinked")}
        action={
          <FixButton
            chief={chief}
            working={workingOn("unlinked")}
            label={fixLabel}
            onAsk={() => void ask("unlinked")}
          />
        }
        hint={t("health.unlinkedHint")}
        count={c.unlinked.length}
      >
        {c.unlinked.slice(0, SHOWN).map((b) => (
          <Row key={b.slug}>
            <ItemLink brief={b} />
            <RowActions>
              <Link
                to="/memory/$slug"
                params={{ slug: b.slug }}
                search={{ edit: "1", assist: "links" } as never}
                className={`${small} text-xs underline`}
              >
                {t("health.suggestLinks")}
              </Link>
              <DeleteItem title={b.title} onConfirm={() => remove(b)} />
            </RowActions>
          </Row>
        ))}
      </Group>
      <Group
        title={t("health.unsourced")}
        action={
          <FixButton
            chief={chief}
            working={workingOn("unsourced")}
            label={fixLabel}
            onAsk={() => void ask("unsourced")}
          />
        }
        hint={t("health.unsourcedHint")}
        count={c.unsourced.length}
      >
        {c.unsourced.slice(0, SHOWN).map((b) => (
          <Row key={b.slug}>
            <ItemLink brief={b} />
            <RowActions>
              <DeleteItem title={b.title} onConfirm={() => remove(b)} />
            </RowActions>
          </Row>
        ))}
      </Group>
      {data.jobs.length > 0 && (
        <section aria-label={t("health.background")} className="space-y-1.5 border-t pt-3">
          <h3 className="text-sm">{t("health.background")}</h3>
          <ul className="space-y-3">
            {data.jobs.map((j) => (
              <JobRow key={j.id} job={j} bots={jobBots} />
            ))}
          </ul>
        </section>
      )}
      {c.openSuggestions > 0 && (
        <p className="text-sm text-muted-foreground">
          {t("health.openSuggestions", { count: c.openSuggestions })}
        </p>
      )}
      {feedback}
    </Fold>
  );
}
