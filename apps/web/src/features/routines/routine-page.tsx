import { ArrowLeftIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { uuidv7 } from "@zetta/core/uuid";
import { useState, type FormEvent } from "react";

import { AdvancedSection } from "@/components/advanced-section";
import { BotIdentity } from "@/components/bot-identity";
import { Button, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { shownBotRole } from "@/lib/bot-role";
import { pollEvery } from "@/lib/query-policy";
import { useTimeFormat } from "@/features/preferences/preferences";
import { ApiError, call, errorMessage } from "../chat/chat-client";
import { useBot } from "../chat/use-bots";
import { Badge, Loading, when } from "../shared/ui";
import { describeSchedule } from "../studio/routine-schedule";
import { useLoadError } from "../studio/studio-queries";
import { RoutineTriggers } from "./routine-triggers";
import { RoutineForm } from "./routine-form";
import { History, NextRuns, ROUTINE_STATUS, statusOf, type Routine } from "./routines";
import { routinesQueries } from "./routines-api";

const OVERLAP = [
  { value: "skip", labelKey: "routines:detail.overlap.skip" },
  { value: "queue", labelKey: "routines:detail.overlap.queue" },
  { value: "replace", labelKey: "routines:detail.overlap.replace" },
] as const;
const CATCH_UP = [
  { value: "run_once", labelKey: "routines:detail.catchUp.runOnce" },
  { value: "skip", labelKey: "routines:detail.catchUp.skip" },
] as const;
const MODES = [
  { value: "task", labelKey: "routines:detail.mode.task" },
  { value: "goal", labelKey: "routines:detail.mode.goal" },
] as const;
const FAILURES = [1, 3, 5, 10];

/** How the routine behaves when runs overlap, after downtime, and after failures. */
function BehaviorForm({ r, onSaved }: { r: Routine; onSaved: () => void }) {
  const { t } = useTranslation(["routines", "common"]);
  const [error, setError] = useState<string>();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await call(`/api/routines/${r.id}`, "PATCH", {
        expectedVersion: r.version,
        overlapPolicy: f.get("overlapPolicy"),
        catchUp: f.get("catchUp"),
        maxFailures: Number(f.get("maxFailures")),
        mode: f.get("mode"),
      });
      onSaved();
    } catch (x) {
      setError(errorMessage(x));
    }
  }
  return (
    <form
      key={r.version}
      onSubmit={(e) => void submit(e)}
      className="grid gap-3 text-sm sm:grid-cols-3"
    >
      <div className="sm:col-span-3">
        <Select
          title={t("detail.eachRun")}
          name="mode"
          required={false}
          defaultValue={r.mode ?? "task"}
          options={MODES.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
        />
        {(r.mode ?? "task") === "goal" && (
          <p className="mt-1 text-xs text-muted-foreground">{t("detail.goalHint")}</p>
        )}
      </div>
      <Select
        title={t("detail.whenRunning")}
        name="overlapPolicy"
        required={false}
        defaultValue={r.overlapPolicy ?? "skip"}
        options={OVERLAP.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
      />
      <Select
        title={t("detail.afterOff")}
        name="catchUp"
        required={false}
        defaultValue={r.catchUp ?? "run_once"}
        options={CATCH_UP.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
      />
      <Select
        title={t("detail.pauseAfter")}
        name="maxFailures"
        required={false}
        defaultValue={String(r.maxFailures ?? 5)}
        options={FAILURES.map((n) => ({
          value: String(n),
          label: t("detail.failures", { count: n }),
        }))}
      />
      {error && (
        <p role="alert" className="text-destructive sm:col-span-3">
          {error}
        </p>
      )}
      <div className="flex justify-end sm:col-span-3">
        <Button type="submit" size="sm">
          {t("common:save")}
        </Button>
      </div>
    </form>
  );
}

/**
 * One routine on a page of its own: what it does and when, its controls (run now, pause, skip next), what runs next, every run with
 * its status, duration and chat (a running one can be stopped), how it behaves on overlap, downtime and failures, and its triggers.
 */
export function RoutinePage({ routineId, edit }: { routineId: string; edit?: "on" }) {
  const { t } = useTranslation(["routines", "common"]);
  const tf = useTimeFormat();
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState(edit === "on");
  const flowsQuery = useQuery(routinesQueries.flows());
  useLoadError(flowsQuery.error, setError);
  const flows = flowsQuery.data;
  const query = useQuery({
    ...routinesQueries.one(routineId),
    // The server says when a routine changes: with the live channel open the poll is only a safety net.
    refetchInterval: () => pollEvery(10_000, 10_000, false),
  });
  // A routine deleted while the page is open still has its last answer at hand: the server's "not found" wins.
  const gone = query.error instanceof ApiError && query.error.status === 404;
  const r = gone ? undefined : query.data;
  const { bot } = useBot(r?.botId);
  const summary = useQuery({
    queryKey: ["routines", routineId, "summary", r?.version],
    queryFn: () =>
      call<{ summary: { nextRuns: string[]; missing: string[] } }>(
        `/api/routines/${routineId}/summary`,
      ).then((x) => x.summary),
    enabled: Boolean(r),
  }).data;
  const reload = () => void qc.invalidateQueries({ queryKey: ["routines"] });
  const act = (work: () => Promise<unknown>, done: string) =>
    work()
      .then(() => {
        setError(undefined);
        setStatus(done);
        reload();
      })
      .catch((e) => setError(errorMessage(e)));
  if (query.isPending) return <Loading />;
  if (!r)
    return (
      <div className="mx-auto max-w-3xl p-8">
        <Alert theme="danger">{t("detail.missing")}</Alert>
      </div>
    );
  const st = statusOf(r);
  const skipping = Boolean(r.skipUntil && r.nextRunAt && r.skipUntil >= r.nextRunAt);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-4xl min-w-0 space-y-6 p-4 md:p-8">
        <Link
          to="/routines"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-4" />
          {t("page.title")}
        </Link>
        <header className="space-y-2 border-b pb-5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl text-balance">{r.title}</h1>
            <Badge tone={ROUTINE_STATUS[st].tone}>{t(ROUTINE_STATUS[st].labelKey)}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {describeSchedule(r, tf)}
            {r.dailyAt ? "" : ` (${r.timezone})`}
            {r.statusReason ? ` · ${r.statusReason.replace(/_/g, " ")}` : ""}
          </p>
          {bot && <BotIdentity bot={bot} size={24} sub={shownBotRole(bot)} className="max-w-sm" />}
          <p className="text-sm whitespace-pre-wrap">{r.prompt}</p>
          <div className="flex flex-wrap gap-2 pt-2">
            <Button
              size="sm"
              onClick={() =>
                void act(
                  () =>
                    call(`/api/routines/${r.id}/run`, "POST", {
                      requestKey: uuidv7(),
                      wait: "start",
                    }),
                  t("detail.runStarted"),
                )
              }
            >
              {t("detail.runNow")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void act(
                  () => call(`/api/routines/${r.id}/paused`, "POST", { paused: !r.paused }),
                  t(r.paused ? "detail.switchedOn" : "detail.paused"),
                )
              }
            >
              {t(r.paused ? "detail.activate" : "detail.pause")}
            </Button>
            {!r.paused && r.nextRunAt && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void act(
                    () => call(`/api/routines/${r.id}/skip-next`, skipping ? "DELETE" : "POST"),
                    t(skipping ? "detail.willHappen" : "detail.willSkip"),
                  )
                }
              >
                {t(skipping ? "detail.dontSkip" : "detail.skip")}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setEditing((v) => !v)}>
              {editing ? t("detail.closeEditing") : t("common:edit")}
            </Button>
          </div>
          {status && (
            <p role="status" className="text-sm text-muted-foreground">
              {status}
            </p>
          )}
          {error && <Alert theme="danger">{error}</Alert>}
          {summary?.missing.length ? <Alert theme="warn">{summary.missing.join(" ")}</Alert> : null}
        </header>
        {editing && (
          <RoutineForm
            key={r.version}
            routine={r}
            flows={flows ?? []}
            onSaved={() => {
              setEditing(false);
              setStatus(t("detail.saved"));
              reload();
            }}
            onCancel={() => setEditing(false)}
          />
        )}
        <section aria-label={t("detail.upcoming")} className="space-y-2">
          <h2 className="text-base font-semibold">{t("detail.upcoming")}</h2>
          {r.paused ? (
            <p className="text-sm text-muted-foreground">{t("detail.nothingScheduled")}</p>
          ) : (
            <>
              {skipping && r.nextRunAt && (
                <p className="text-sm text-muted-foreground">
                  {t("detail.skippedRun", { date: when(r.nextRunAt, tf) })}
                </p>
              )}
              <NextRuns runs={summary?.nextRuns ?? []} />
            </>
          )}
        </section>
        <section id="routine-runs" aria-label={t("detail.runs")} className="scroll-mt-4 space-y-2">
          <h2 className="text-base font-semibold">{t("detail.runs")}</h2>
          <History routineId={r.id} />
        </section>
        <section
          id="routine-triggers"
          aria-label={t("detail.triggers")}
          className="scroll-mt-4 space-y-2"
        >
          <h2 className="text-base font-semibold">{t("detail.triggers")}</h2>
          <RoutineTriggers routineId={r.id} paused={r.paused} />
        </section>
        <section aria-label={t("detail.behavior")}>
          <AdvancedSection title={t("detail.advanced")}>
            <BehaviorForm r={r} onSaved={reload} />
          </AdvancedSection>
        </section>
      </div>
    </div>
  );
}
