import {
  CaretDownIcon,
  CaretRightIcon,
  CheckCircleIcon,
  CircleIcon,
  RecordIcon,
} from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";

import { Logo } from "@/components/logo";
import { useTranslation } from "@/i18n";

import { canReopen, type Question } from "./chat-flow";
import type { OnboardingStep } from "./steps";

type ProgressProps = {
  questions: readonly Question[];
  current: OnboardingStep;
  /** Every step is finished, the current one too. */
  finished?: "yes" | "no";
  /** Opens a finished step again. */
  onOpen: (step: OnboardingStep) => void;
  busy: "idle" | "busy";
  /** The page's own controls (theme, account), at the end of the bar. This bar is the only header of the page. */
  actions?: ReactNode;
};

/** The header of the onboarding chat: where the person is, how much is done, and the finished steps that can be changed. */
export function OnboardingProgress({
  questions,
  current,
  finished = "no",
  onOpen,
  busy,
  actions,
}: ProgressProps) {
  const { t } = useTranslation(["onboarding"]);
  const [list, setList] = useState<"closed" | "open">("closed");
  const index = questions.findIndex((q) => q.id === current);
  const shown = questions[index];
  // Only what is finished counts: the bar is full when the setup is, not when its last step opens.
  const done = finished === "yes" ? questions.length : index;
  const stateOf = (i: number) =>
    i < done ? ("done" as const) : i === index ? ("current" as const) : ("upcoming" as const);
  return (
    // The header of a chat (the same bar a bot's chat has): who you talk to, then the setup's own part, the step and its checklist.
    <div className="shrink-0 border-b bg-background">
      <header className="chat-gutter-header flex h-12 items-center gap-1">
        <div className="flex shrink-0 items-center gap-2 px-1.5 py-1">
          <Logo size={24} />
          <h2 className="truncate text-sm font-medium text-muted-foreground">Zetta</h2>
        </div>
        <CaretRightIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
        <button
          type="button"
          aria-expanded={list === "open"}
          aria-controls="onboarding-steps"
          onClick={() => setList((l) => (l === "open" ? "closed" : "open"))}
          className="flex min-h-8 min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="font-medium">{t("progress.setup")}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {t("progress.step", {
              step: Math.min(index + 1, questions.length),
              total: questions.length,
            })}
          </span>
          <span className="min-w-0 truncate text-muted-foreground max-sm:hidden">
            {shown && t(`step.${shown.id}.title`)}
          </span>
          <CaretDownIcon
            aria-hidden="true"
            className={`size-4 shrink-0 text-muted-foreground ${list === "open" ? "rotate-180" : ""}`}
          />
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>
      </header>
      <div className="chat-gutter space-y-2 pb-2">
        <div
          role="progressbar"
          aria-label={t("progress.label")}
          aria-valuemin={0}
          aria-valuemax={questions.length}
          aria-valuenow={done}
          aria-valuetext={t("progress.done", { done, total: questions.length })}
          className="flex gap-1"
        >
          {questions.map((q, i) => (
            <span
              key={q.id}
              data-state={stateOf(i)}
              className={`h-1 flex-1 rounded-full ${BAR[stateOf(i)]}`}
            />
          ))}
        </div>
        {list === "open" && (
          <ol id="onboarding-steps" className="grid gap-1 pt-1 text-sm sm:grid-cols-2">
            {questions.map((q, i) => (
              <ProgressStep
                key={q.id}
                title={t(`step.${q.id}.title`)}
                state={stateOf(i)}
                onOpen={
                  busy === "idle" && finished === "no" && canReopen(questions, q.id, current)
                    ? () => {
                        setList("closed");
                        onOpen(q.id);
                      }
                    : undefined
                }
              />
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

const BAR = {
  done: "bg-primary",
  current: "bg-primary/40",
  upcoming: "bg-muted",
};
const STEP_ICON = { done: CheckCircleIcon, current: RecordIcon, upcoming: CircleIcon };
const STEP_TONE = { done: "text-success", current: "text-primary", upcoming: "" };

function ProgressStep({
  title,
  state,
  onOpen,
}: {
  title: string;
  state: "done" | "current" | "upcoming";
  onOpen: (() => void) | undefined;
}) {
  const { t } = useTranslation(["onboarding"]);
  const Icon = STEP_ICON[state];
  const body = (
    <>
      <Icon
        aria-hidden="true"
        weight={state === "upcoming" ? "regular" : "fill"}
        className={`size-4 shrink-0 ${STEP_TONE[state]}`}
      />
      <span className={state === "upcoming" ? "text-muted-foreground" : ""}>{title}</span>
      <span className="sr-only">, {t(`progress.state.${state}`)}</span>
      {onOpen && (
        <span className="ml-auto text-xs text-muted-foreground underline">
          {t("progress.change")}
        </span>
      )}
    </>
  );
  return (
    <li aria-current={state === "current" ? "step" : undefined}>
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        >
          {body}
        </button>
      ) : (
        <span className="flex min-h-9 items-center gap-2 px-2 py-1">{body}</span>
      )}
    </li>
  );
}
