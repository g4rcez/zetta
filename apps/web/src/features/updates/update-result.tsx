import { Alert } from "@g4rcez/components/alert";
import type { LauncherResult, UpdateReasonCode, UpdateStep } from "@zetta/core/update-check";
import type { ReactNode } from "react";

import { Button } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { formatDateTime } from "../preferences/time-format";
import { useTimeFormat } from "../preferences/preferences";
import { relativeTime } from "../shared/relative-time";
import { Badge } from "../shared/ui";
import { Fold } from "../memory/fold";
import { formatDuration } from "../server-monitor/format";
import { StepName, StepState, stepTime } from "./update-progress";

/** The title of a reason. A code without a line here fails the build, and the test of this file reads every code. */
export const REASON_KEY = {
  UP_TO_DATE: "updates:result.reason.UP_TO_DATE",
  NEVER_BACK: "updates:result.reason.NEVER_BACK",
  DISK: "updates:result.reason.DISK",
  MEMORY: "updates:result.reason.MEMORY",
  BUILD: "updates:result.reason.BUILD",
  BUILD_TIMEOUT: "updates:result.reason.BUILD_TIMEOUT",
  INSTALL: "updates:result.reason.INSTALL",
  MIGRATE: "updates:result.reason.MIGRATE",
  NOT_READY_ROLLED_BACK: "updates:result.reason.NOT_READY_ROLLED_BACK",
  BUSY: "updates:result.reason.BUSY",
  INTERRUPTED: "updates:result.reason.INTERRUPTED",
  SNAPSHOT: "updates:result.reason.SNAPSHOT",
  PULL: "updates:result.reason.PULL",
  INSTALLER: "updates:result.reason.INSTALLER",
  UNKNOWN: "updates:result.reason.UNKNOWN",
} as const satisfies Record<UpdateReasonCode, string>;

/** A moment as "5m ago" with the exact date and time as its tooltip. */
function Moment({ iso, children }: { iso: string; children?: ReactNode }) {
  const f = useTimeFormat();
  return (
    <time dateTime={iso} title={formatDateTime(iso, f)}>
      {children}
    </time>
  );
}

/** When the update started and finished and how long it took. An older result has one moment only: it says when it finished. */
function Times({ result }: { result: LauncherResult }) {
  const { t } = useTranslation(["updates"]);
  const started = new Date(result.startedAt).getTime();
  const finished = new Date(result.finishedAt).getTime();
  const known = !Number.isNaN(started) && !Number.isNaN(finished) && finished > started;
  return (
    <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
      {known && (
        <span>
          <Trans
            t={t}
            i18nKey="result.started"
            values={{ when: relativeTime(result.startedAt) }}
            components={{ when: <Moment iso={result.startedAt} /> }}
          />
        </span>
      )}
      <span>
        <Trans
          t={t}
          i18nKey="result.finished"
          values={{ when: relativeTime(result.finishedAt) }}
          components={{ when: <Moment iso={result.finishedAt} /> }}
        />
      </span>
      {known && (
        <span className="tabular-nums">
          {t("result.took", { time: formatDuration(Math.round((finished - started) / 1000)) })}
        </span>
      )}
    </p>
  );
}

function StepRow({ step }: { step: UpdateStep }) {
  return (
    <tr className="border-t">
      <td className="px-3 py-2">
        <StepName name={step.name} />
      </td>
      <td className="px-3 py-2">
        <StepState state={step.state} />
      </td>
      <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
        {stepTime(step.ms)}
      </td>
    </tr>
  );
}

function StepTable({ steps }: { steps: readonly UpdateStep[] }) {
  const { t } = useTranslation(["updates"]);
  return (
    <div className="max-w-full overflow-x-auto rounded-lg border">
      <table aria-label={t("result.stepsLabel")} className="w-full border-collapse text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 text-left font-medium">
              {t("result.step")}
            </th>
            <th scope="col" className="px-3 py-2 text-left font-medium">
              {t("result.state")}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {t("result.time")}
            </th>
          </tr>
        </thead>
        <tbody>
          {steps.map((step, i) => (
            <StepRow key={`${step.name}-${i}`} step={step} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The end of what the update printed, already cleaned of secrets by the program that ran it. */
function LogTail({ lines }: { lines: readonly string[] }) {
  const { t } = useTranslation(["updates"]);
  return (
    <Fold title={t("result.log")}>
      {/* Not translated: the output of the update, as the program printed it. */}
      <pre
        tabIndex={0}
        aria-label={t("result.logLabel")}
        className="max-h-64 overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap"
      >
        {lines.join("\n")}
      </pre>
    </Fold>
  );
}

/** What a result says apart from its outcome: the times, the steps, the end of the log and where the whole log is. Old results lack some of it. */
function ResultDetails({ result }: { result: LauncherResult }) {
  const { t } = useTranslation(["updates"]);
  return (
    <div className="space-y-3">
      <Times result={result} />
      {result.steps.length > 0 && <StepTable steps={result.steps} />}
      {result.logTail.length > 0 && <LogTail lines={result.logTail} />}
      {result.logFile && (
        <p className="text-xs text-pretty text-muted-foreground">
          <Trans
            t={t}
            i18nKey="result.logFile"
            values={{ file: result.logFile }}
            components={{ file: <code className="font-mono" /> }}
          />
        </p>
      )}
    </div>
  );
}

/**
 * How the last update ended, by its outcome, and what came with it. A success that finished while this page was open asks for a reload
 * (the page is the old version). A failure names why in a title and says the old version keeps running.
 */
export function LastResult({ result, fresh }: { result: LauncherResult; fresh: boolean }) {
  const { t } = useTranslation(["updates"]);
  const values = {
    from: result.from || "?",
    to: result.to || "?",
    when: relativeTime(result.at),
  };
  return (
    <div className="space-y-3">
      {result.outcome === "failed" ? (
        <Alert theme="danger" role="status">
          <p className="font-medium">{t(REASON_KEY[result.reason?.code ?? "UNKNOWN"])}</p>
          {result.reason?.text ? <p className="text-pretty">{result.reason.text}</p> : null}
          <p className="text-pretty">{t("update.failed", values)}</p>
        </Alert>
      ) : result.outcome === "unchanged" ? (
        <div role="status" className="space-y-1">
          <p className="flex items-center gap-2 text-sm font-medium">
            <Badge tone="neutral">{t("result.unchangedTitle")}</Badge>
          </p>
          {result.reason?.text && result.reason.code !== "UP_TO_DATE" ? (
            <p className="text-sm text-pretty">{result.reason.text}</p>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-sm text-pretty">
            {t("update.done", values)}
            {fresh ? ` ${t("update.reloadHint")}` : ""}
          </p>
          {fresh && (
            <Button type="button" variant="outline" onClick={() => window.location.reload()}>
              {t("update.reload")}
            </Button>
          )}
        </div>
      )}
      <ResultDetails result={result} />
    </div>
  );
}
