// The personality step inside the onboarding chat. The interview's messages are part of the thread (chat-flow.ts) and its answers are
// typed in the chat's text box, like every other answer. Here are the draft the interview writes and the button that saves it.
import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";

import type { AvatarValue } from "@/components/bot-avatar";
import { useTranslation } from "@/i18n";

import { ConfigPreview, type Draft } from "../bots/bot-onboarding";
import type { reviewInstructions } from "../bots/instruction-review";
import {
  InterviewManual,
  InterviewNotice,
  useInstructionsInterview,
  type Interview,
} from "../bots/instructions-interview";
import type { InterviewState } from "../bots/interview-flow";
import { ActionCard } from "./onboarding-cards";

export function InstructionsChapter({
  draft,
  set,
  avatar,
  interview: state,
  setInterview,
  checks,
  handle,
  onStatus,
  onSave,
  saveLabel,
  busy,
}: {
  draft: Draft;
  set: (p: Partial<Draft>) => void;
  avatar: AvatarValue | null;
  interview: InterviewState;
  setInterview: Dispatch<SetStateAction<InterviewState>>;
  checks: ReturnType<typeof reviewInstructions>;
  /** Where the page finds the interview, to send it what is typed in the chat's text box. */
  handle: RefObject<Interview | null>;
  /** Told what the text box should say about the interview: how far it is, and what to type. */
  onStatus: (status: { progress: string; placeholder: string }) => void;
  onSave: () => void;
  saveLabel: string;
  busy: "idle" | "busy";
}) {
  const { t } = useTranslation(["onboarding", "common"]);
  const interview = useInstructionsInterview({
    engine: {
      harness: draft.harness,
      model: draft.model || null,
      name: draft.name,
      description: draft.description,
      avatar,
    },
    state,
    setState: setInterview,
    draft: {
      personality: draft.personality,
      instructions: draft.instructions,
      outputStyle: draft.outputStyle,
    },
    onDraft: (d) =>
      set({
        instructions: d.instructions,
        ...(d.personality !== undefined ? { personality: d.personality } : {}),
        ...(d.outputStyle ? { outputStyle: d.outputStyle, outputStyleId: null } : {}),
      }),
  });
  handle.current = interview;
  const { progress, placeholder } = interview;
  useEffect(() => onStatus({ progress, placeholder }), [progress, placeholder, onStatus]);
  const drafted = interview.hasDraft || state.manual;
  return (
    <>
      {/* Said while the questions it announces are still to be answered. */}
      {state.notice && !interview.finished && <InterviewNotice notice={state.notice} />}
      {state.manual && <InterviewManual onRestart={interview.restart} />}
      {drafted && (
        <div className="-mx-4">
          <ConfigPreview
            draft={draft}
            set={set}
            avatar={avatar}
            interview={state}
            checks={checks}
          />
        </div>
      )}
      {/* The way on is there from the start: the questions can be skipped, and the instructions written later in the bot's settings. */}
      <ActionCard
        title={t(drafted ? "instructions.ready" : "instructions.hurry")}
        action={busy === "busy" ? t("common:saving") : saveLabel}
        busy={busy === "busy" || !draft.name.trim() ? "busy" : "idle"}
        onAction={onSave}
      >
        <p className="text-muted-foreground">
          {t(drafted ? "instructions.saveToGoOn" : "instructions.saveNow")}
        </p>
      </ActionCard>
    </>
  );
}
