import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { LoadMore } from "@/components/load-more";
import { Button } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { flatItems, pageInfiniteOptions } from "@/lib/page";

import { call, errorMessage } from "../chat/chat-client";
import { useBotsById } from "../chat/use-bots";
import { Empty, list, listItem, when } from "../shared/ui";
import { ACTIVITY_OUTCOMES, type ActivityOutcome, type ActivityView } from "./activity-view";
import { useLoadError } from "./studio-queries";
import { useTimeFormat } from "@/features/preferences/preferences";

type Event = {
  id: string;
  kind: string;
  outcome: string;
  botId: string | null;
  subjectId: string | null;
  detail: string | null;
  /** A workspace rule refused the action or held it for approval: its description as it read then. */
  ruleDescription?: string | null;
  createdAt: string;
};

const KIND_KEY = {
  harness_run: "studio:activity.kind.harness_run",
  tool_call: "studio:activity.kind.tool_call",
  approval: "studio:activity.kind.approval",
  browser_action: "studio:activity.kind.browser_action",
  routine_run: "studio:activity.kind.routine_run",
  workflow_run: "studio:activity.kind.workflow_run",
  decision: "studio:activity.kind.decision",
  connection: "studio:activity.kind.connection",
  learning_run: "studio:activity.kind.learning_run",
  voice_call: "studio:activity.kind.voice_call",
  setting: "studio:activity.kind.setting",
  workspace: "studio:activity.kind.workspace",
  workspace_rule: "studio:activity.kind.workspace_rule",
} as const;
const OUTCOME_KEY = {
  ok: "studio:activity.outcome.ok",
  failed: "studio:activity.outcome.failed",
  denied: "studio:activity.outcome.denied",
  cancelled: "studio:activity.outcome.cancelled",
  timeout: "studio:activity.outcome.timeout",
  busy: "studio:activity.outcome.busy",
  auth_required: "studio:activity.outcome.auth_required",
  not_installed: "studio:activity.outcome.not_installed",
  quota: "studio:activity.outcome.quota",
  held: "studio:activity.outcome.held",
} as const;
const OUTCOME_FILTER_KEY = {
  all: "studio:activity.outcomeAll",
  problems: "studio:activity.outcomeProblems",
  quota: "studio:activity.outcomeQuota",
} as const satisfies Record<ActivityOutcome, string>;
const isKind = (kind: string): kind is keyof typeof KIND_KEY => Object.hasOwn(KIND_KEY, kind);
const isOutcome = (outcome: string): outcome is keyof typeof OUTCOME_KEY =>
  Object.hasOwn(OUTCOME_KEY, outcome);
export const describeEvent = (e: Pick<Event, "kind" | "outcome">) =>
  t("studio:activity.event", {
    what: isKind(e.kind) ? t(KIND_KEY[e.kind]) : e.kind.replace(/_/g, " "),
    outcome: isOutcome(e.outcome) ? t(OUTCOME_KEY[e.outcome]) : e.outcome.replace(/_/g, " "),
  });

type UpdateCard = {
  id: string;
  title: string;
  detail: string;
  resultLink: string | null;
  botId: string | null;
  occurrences: number;
  updatedAt: string;
};
const UPDATES_PAGE = 50;

/** Things that happened and ask nothing of the person: a background task's result, a room gone quiet, a memory change. */
function Updates({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio"]);
  const tf = useTimeFormat();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string>();
  const { data, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery(
    pageInfiniteOptions<UpdateCard>(["attention-updates"], "/api/attention", {
      category: "fyi",
      state: "live",
      limit: UPDATES_PAGE,
    }),
  );
  useLoadError(error, onError);
  const items = data && flatItems(data);
  const bots = useBotsById(items?.map((u) => u.botId) ?? []);
  async function dismiss(id: string) {
    setBusy(id);
    try {
      await call(`/api/attention/${id}/action`, "POST", { action: "cancel" });
      await qc.invalidateQueries({ queryKey: ["attention-updates"] });
    } catch (e) {
      onError(errorMessage(e, t("activity.dismissError")));
    } finally {
      setBusy(undefined);
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("activity.updatesIntro")}</p>
      {items?.length === 0 && <Empty>{t("activity.noUpdates")}</Empty>}
      <ul className={list}>
        {items?.map((u) => (
          <li key={u.id} className={`${listItem} flex items-start gap-3`}>
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="break-words">
                {u.title}
                {u.botId ? ` · ${bots.byId.get(u.botId)?.name ?? t("activity.aBot")}` : ""}
              </p>
              {u.detail && (
                <p className="line-clamp-3 break-words text-xs text-muted-foreground">{u.detail}</p>
              )}
              {u.resultLink && (
                <Link to={u.resultLink as never} className="text-xs underline underline-offset-2">
                  {t("activity.open")}
                </Link>
              )}
            </div>
            <time
              dateTime={u.updatedAt}
              className="shrink-0 text-xs tabular-nums text-muted-foreground"
            >
              {when(u.updatedAt, tf)}
            </time>
            <Button
              size="sm"
              variant="outline"
              disabled={busy === u.id}
              onClick={() => void dismiss(u.id)}
            >
              {t("activity.dismiss")}
            </Button>
          </li>
        ))}
      </ul>
      {hasNextPage && (
        <LoadMore
          hasMore
          label={t("activity.loadOlder")}
          loading={isFetchingNextPage}
          onMore={() => void fetchNextPage()}
        />
      )}
    </div>
  );
}

function ViewSwitch({ view, onView }: { view: ActivityView; onView: (v: ActivityView) => void }) {
  const { t } = useTranslation(["studio"]);
  return (
    <div role="group" aria-label={t("activity.view")} className="flex gap-2">
      <Button
        size="sm"
        variant={view === "trail" ? "default" : "outline"}
        aria-pressed={view === "trail"}
        onClick={() => onView("trail")}
      >
        {t("activity.trail")}
      </Button>
      <Button
        size="sm"
        variant={view === "updates" ? "default" : "outline"}
        aria-pressed={view === "updates"}
        onClick={() => onView("updates")}
      >
        {t("activity.updates")}
      </Button>
    </div>
  );
}

export function Activity({
  onError,
  view,
  onView,
  outcome,
  onOutcome,
}: {
  onError: (m: string) => void;
  view: ActivityView;
  onView: (v: ActivityView) => void;
  outcome: ActivityOutcome;
  onOutcome: (o: ActivityOutcome) => void;
}) {
  const { t } = useTranslation(["studio"]);
  return (
    <section aria-label={t("activity.region")} className="space-y-4">
      <ViewSwitch view={view} onView={onView} />
      {view === "updates" ? (
        <Updates onError={onError} />
      ) : (
        <Trail onError={onError} outcome={outcome} onOutcome={onOutcome} />
      )}
    </section>
  );
}

function OutcomeFilter({
  outcome,
  onOutcome,
}: {
  outcome: ActivityOutcome;
  onOutcome: (o: ActivityOutcome) => void;
}) {
  const { t } = useTranslation(["studio"]);
  return (
    <div role="group" aria-label={t("activity.outcomeFilter")} className="flex flex-wrap gap-2">
      {ACTIVITY_OUTCOMES.map((o) => (
        <Button
          key={o}
          size="sm"
          variant={outcome === o ? "default" : "outline"}
          aria-pressed={outcome === o}
          onClick={() => onOutcome(o)}
        >
          {t(OUTCOME_FILTER_KEY[o])}
        </Button>
      ))}
    </div>
  );
}

type TrailProps = {
  onError: (m: string) => void;
  outcome: ActivityOutcome;
  onOutcome: (o: ActivityOutcome) => void;
};

function Trail({ onError, outcome, onOutcome }: TrailProps) {
  const { t } = useTranslation(["studio"]);
  const tf = useTimeFormat();
  const { data, error, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery(
    pageInfiniteOptions<Event>(
      ["activity", outcome],
      "/api/activity",
      outcome === "all" ? {} : { outcome },
    ),
  );
  useLoadError(error, onError);
  const events = data && flatItems(data);
  const bots = useBotsById(events?.map((e) => e.botId) ?? []);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("activity.trailIntro")}</p>
      <OutcomeFilter outcome={outcome} onOutcome={onOutcome} />
      {events?.length === 0 && <Empty>{t("activity.empty")}</Empty>}
      <ul className={list}>
        {events?.map((e) => (
          <li key={e.id} className={`${listItem} flex items-start gap-3`}>
            <span
              aria-hidden
              className={`mt-1.5 size-2 shrink-0 rounded-full ${e.outcome === "ok" ? "bg-success" : "bg-destructive"}`}
            />
            <div className="min-w-0 flex-1">
              <p className={`break-words ${e.outcome === "ok" ? "" : "text-destructive"}`}>
                {describeEvent(e)}
                {e.botId ? ` · ${bots.byId.get(e.botId)?.name ?? t("activity.aBot")}` : ""}
              </p>
              {e.ruleDescription && (
                <p className="break-words text-xs">
                  {t("activity.byRule", { rule: e.ruleDescription })}
                </p>
              )}
              {e.detail && <p className="break-words text-xs text-muted-foreground">{e.detail}</p>}
            </div>
            <time
              dateTime={e.createdAt}
              className="shrink-0 text-xs tabular-nums text-muted-foreground"
            >
              {when(e.createdAt, tf)}
            </time>
          </li>
        ))}
      </ul>
      {hasNextPage && (
        <LoadMore
          hasMore
          label={t("activity.loadOlder")}
          loading={isFetchingNextPage}
          onMore={() => void fetchNextPage()}
        />
      )}
    </div>
  );
}
