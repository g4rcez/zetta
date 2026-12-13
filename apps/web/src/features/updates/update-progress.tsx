import type { UpdateProgress, UpdateStep } from "@zetta/core/update-check";

import { useTranslation } from "@/i18n";
import { Badge } from "../shared/ui";
import { formatDuration } from "../server-monitor/format";
import { useNow } from "./use-now";

/** The steps the programs report, as the key of their text. A name that is not here is shown as the program wrote it. */
const STEP_KEY = {
  snapshot: "updates:step.snapshot",
  pull: "updates:step.pull",
  installer: "updates:step.installer",
  preflight: "updates:step.preflight",
  capacity: "updates:step.capacity",
  upload: "updates:step.upload",
  build: "updates:step.build",
  prepare: "updates:step.prepare",
  install: "updates:step.install",
  backup: "updates:step.backup",
  migrate: "updates:step.migrate",
  activate: "updates:step.activate",
  prune: "updates:step.prune",
  updater: "updates:step.updater",
} as const satisfies Record<string, string>;

const STATE_KEY = {
  done: "updates:stepState.done",
  failed: "updates:stepState.failed",
  skipped: "updates:stepState.skipped",
} as const satisfies Record<UpdateStep["state"], string>;

const STATE_TONE = {
  done: "success",
  failed: "danger",
  skipped: "neutral",
} as const satisfies Record<UpdateStep["state"], "success" | "danger" | "neutral">;

const isKnownStep = (name: string): name is keyof typeof STEP_KEY => Object.hasOwn(STEP_KEY, name);

/** What a step is called: the words for the ones this page knows, else the name the program gave. */
export function StepName({ name }: { name: string }) {
  const { t } = useTranslation(["updates"]);
  return <>{isKnownStep(name) ? t(STEP_KEY[name]) : name}</>;
}

/** What a step ended with, as a tag. */
export function StepState({ state }: { state: UpdateStep["state"] }) {
  const { t } = useTranslation(["updates"]);
  return <Badge tone={STATE_TONE[state]}>{t(STATE_KEY[state])}</Badge>;
}

/** How long a step took, from the milliseconds the program measured. */
export const stepTime = (ms: number) => formatDuration(Math.round(ms / 1000));

function ProgressRow({ step }: { step: UpdateStep }) {
  return (
    <li className="flex items-start justify-between gap-3 py-1.5 text-sm">
      <span className="min-w-0 break-words">
        <StepName name={step.name} />
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <StepState state={step.state} />
        <span className="w-14 text-right tabular-nums text-muted-foreground">
          {stepTime(step.ms)}
        </span>
      </span>
    </li>
  );
}

function CurrentRow({ name }: { name: string }) {
  const { t } = useTranslation(["updates"]);
  return (
    <li aria-current="step" className="flex items-start justify-between gap-3 py-1.5 text-sm">
      <span className="min-w-0 break-words font-medium">
        <StepName name={name} />
      </span>
      <Badge tone="info">{t("update.current")}</Badge>
    </li>
  );
}

/**
 * The steps of the update that runs now: the ones that ended with how long each took, the one that runs, and how long the whole update has
 * run, counted again every second. The start is the clock of the computer that runs Zetta, so a clock that is far off shows a wrong time.
 */
export function UpdateProgressList({ progress }: { progress: UpdateProgress }) {
  const { t } = useTranslation(["updates"]);
  const now = useNow(1000);
  const started = new Date(progress.startedAt).getTime();
  const seconds = Number.isNaN(started) ? 0 : Math.max(0, Math.round((now - started) / 1000));
  return (
    <div className="space-y-2">
      <p className="text-sm tabular-nums text-muted-foreground">
        {t("update.elapsed", { time: formatDuration(seconds) })}
      </p>
      {(progress.steps.length > 0 || progress.current !== null) && (
        <ol aria-label={t("update.stepsLabel")} className="divide-y rounded-lg border px-3">
          {progress.steps.map((step, i) => (
            <ProgressRow key={`${step.name}-${i}`} step={step} />
          ))}
          {progress.current !== null && <CurrentRow name={progress.current} />}
        </ol>
      )}
    </div>
  );
}
