import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SparkleIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { Alert } from "@g4rcez/components/alert";
import type { AvatarValue } from "@/components/bot-avatar";
import { chatClient, errorMessage, type Bot, type OutputStyleKey } from "../chat/chat-client";
import type { Row } from "../chat/chat-rows";
import { Composer } from "../chat/composer";
import { MessageList } from "../chat/message-list";
import {
  FRESH_INTERVIEW,
  interviewLines,
  isFinished,
  nextTemplateStep,
  OPENING,
  shownSuggestions,
  turnsForTemplate,
  UPDATED,
  type InterviewState,
} from "./interview-flow";

type Engine = {
  harness: string;
  model: string | null;
  name: string;
  description: string;
  avatar: AvatarValue | null;
};
type Props = {
  engine: Engine;
  /** Who asks the questions when the new bot cannot write (a decision model): the owner's Chief. */
  interviewer?: Bot;
  state: InterviewState;
  setState: (s: InterviewState | ((s: InterviewState) => InterviewState)) => void;
  /** What is written now; sent along when refining. */
  draft: { personality: string; instructions: string; outputStyle: OutputStyleKey };
  /** Drawn in the chat after the last message: the preview and the answer style, once there is a draft. */
  footer?: ReactNode;
  onDraft: (d: {
    personality?: string;
    instructions: string;
    outputStyle?: Exclude<OutputStyleKey, "custom">;
  }) => void;
};

const TOTAL = 5;
const noop = () => {};
const actions = { onReact: noop, onReply: noop, onSaveToMemory: noop };

/**
 * What the setup interview does, apart from how it is drawn: the engine asks, the person answers, then it writes the draft. Used by the
 * new-bot wizard (`InstructionsInterview`) and by the onboarding chat, which draws the lines in its own thread.
 */
export function useInstructionsInterview({
  engine,
  state,
  setState,
  draft,
  onDraft,
}: Omit<Props, "footer" | "interviewer">) {
  const { t } = useTranslation(["bots"]);
  const [answer, setAnswer] = useState("");
  const [composerError, setComposerError] = useState<string | null>(null);
  const latest = useRef(0);
  const started = useRef(false);
  const hasDraft = draft.instructions.trim().length > 0;

  const patch = (p: Partial<InterviewState>) => setState((s) => ({ ...s, ...p }));

  /** Basic mode: the five fixed questions, no engine involved. */
  function basic(turns: InterviewState["turns"], notice: string | null) {
    const step = nextTemplateStep(turns);
    if (step.done) {
      onDraft({ instructions: step.instructions });
      setState((s) => ({
        ...s,
        turns,
        current: null,
        source: "template",
        notice: s.notice ?? notice,
        status: "idle",
        drafted: true,
      }));
    } else
      setState((s) => ({
        ...s,
        turns,
        current: { question: step.question, suggestions: step.suggestions },
        source: "template",
        notice: s.notice ?? notice,
        status: "idle",
        error: null,
      }));
  }

  async function ask(turns: InterviewState["turns"], refine?: { change: string }) {
    const id = ++latest.current;
    // Show the answer at once: the turn joins the log and the old question leaves it while the engine thinks.
    patch({ turns, current: null, status: "thinking", error: null });
    try {
      const r = await chatClient.interviewBot({
        harness: engine.harness,
        model: engine.model,
        // Not translated: sent to the model.
        name: engine.name.trim() || "New bot",
        description: engine.description,
        transcript: turns,
        outputStyle: draft.outputStyle,
        ...(refine
          ? {
              refine: {
                ...refine,
                personality: draft.personality,
                instructions: draft.instructions,
              },
            }
          : {}),
      });
      if (id !== latest.current) return;
      if (r.kind === "unavailable") {
        if (refine) return patch({ status: "idle", error: r.reason });
        return basic(turnsForTemplate(turns), r.reason);
      }
      if (r.kind === "question")
        return setState((s) => ({
          ...s,
          turns,
          current: { question: r.question, suggestions: r.suggestions },
          status: "idle",
        }));
      onDraft({
        personality: r.personality,
        instructions: r.instructions,
        ...(r.outputStyle ? { outputStyle: r.outputStyle } : {}),
      });
      setState((s) => ({
        ...s,
        turns,
        current: null,
        status: "idle",
        drafted: true,
        summary: r.summary,
        changes: refine
          ? s.changes.map((c, i) => (i === s.changes.length - 1 ? { ...c, reply: UPDATED } : c))
          : s.changes,
      }));
    } catch (e) {
      if (id !== latest.current) return;
      patch({ status: "idle", error: errorMessage(e) });
    }
  }

  // First visit with nothing written: show the opening question. Nothing runs until the person sends. Coming back shows what exists instead.
  useEffect(() => {
    if (
      started.current ||
      hasDraft ||
      state.manual ||
      state.current ||
      state.drafted ||
      state.turns.length
    )
      return;
    started.current = true;
    patch({ current: OPENING });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function send(text: string) {
    if (state.status === "thinking") return false;
    if (state.drafted || (hasDraft && !state.current)) {
      if (state.source === "template") return false;
      patch({ changes: [...state.changes, { ask: text, reply: null }] });
      void ask(state.turns, { change: text });
      return true;
    }
    if (!state.current) return false;
    const turns = [...state.turns, { question: state.current.question, answer: text }];
    if (state.source === "template") basic(turns, null);
    else void ask(turns);
    return true;
  }

  function restart() {
    latest.current++;
    started.current = true;
    setAnswer("");
    setState({ ...FRESH_INTERVIEW, current: OPENING });
  }

  const thinking = state.status === "thinking";
  const finished = isFinished(state, hasDraft);
  const refining = finished && state.source === "engine";
  const placeholder = finished
    ? refining
      ? t("interview.askChange")
      : t("interview.editBasic")
    : t("interview.typeAnswer");

  return {
    state,
    hasDraft,
    thinking,
    finished,
    refining,
    placeholder,
    suggestions: !finished && !thinking && state.current ? shownSuggestions(state.current) : [],
    progress: finished
      ? t("interview.draftReady")
      : state.current || thinking
        ? t("interview.question", {
            number: Math.min(state.turns.length + 1, TOTAL),
            total: TOTAL,
          })
        : t("interview.gettingReady"),
    answer,
    setAnswer,
    error: state.error ?? composerError,
    setComposerError,
    send,
    restart,
    retry: () => void ask(state.turns),
    writeMyself: () => patch({ manual: true }),
  };
}
export type Interview = ReturnType<typeof useInstructionsInterview>;

/** The answer box of the interview: example answers, what went wrong, and the chat's text box. */
export function InterviewComposer({ interview }: { interview: Interview }) {
  const { t } = useTranslation(["bots", "common"]);
  const { state, thinking, finished, refining, suggestions, error, answer, setAnswer } = interview;
  return (
    <div className="space-y-2">
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("interview.examples")}>
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setAnswer(s)}
              className="min-h-6 rounded-full border px-3 py-1 text-left text-xs hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              {s}
            </button>
          ))}
        </div>
      )}
      {error && (
        <Alert theme="danger">
          {state.error ? `${t("interview.unreachable")} ` : ""}
          {error}{" "}
          {state.error && !finished && (
            <button type="button" className="underline" onClick={interview.retry}>
              {t("common:tryAgain")}
            </button>
          )}
        </Alert>
      )}
      <Composer
        minimal
        autoFocus
        value={answer}
        onChange={setAnswer}
        placeholder={interview.placeholder}
        bots={[]}
        busy={thinking}
        disabled={(!state.current && !finished) || (finished && !refining)}
        onError={(e) => interview.setComposerError(errorMessage(e))}
        onSubmit={(out) => {
          interview.setComposerError(null);
          const ok = interview.send(out.text.slice(0, 600));
          if (ok) setAnswer("");
          return ok;
        }}
      />
      <p className="px-1 text-xs text-muted-foreground">
        <button
          type="button"
          onClick={interview.writeMyself}
          className="underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          {t("interview.writeMyself")}
        </button>
      </p>
    </div>
  );
}

/** Said instead of the engine's questions when it cannot write: the basic ones fill a template. */
export function InterviewNotice({ notice }: { notice: string }) {
  const { t } = useTranslation(["bots"]);
  return (
    <Alert theme="warn">
      <strong>{t("interview.basicDraft")}</strong> {notice} {t("interview.basicNotice")}
    </Alert>
  );
}

/** Shown in place of the interview once the person chose to write it themselves. */
export function InterviewManual({ onRestart }: { onRestart: () => void }) {
  const { t } = useTranslation(["bots"]);
  return (
    <section
      aria-label={t("interview.writeYourself")}
      className="rounded-lg border bg-card p-4 text-sm"
    >
      <p className="text-muted-foreground">{t("interview.writing")}</p>
      <Button type="button" size="sm" variant="outline" className="mt-3" onClick={onRestart}>
        <SparkleIcon className="size-4" aria-hidden="true" /> {t("interview.interviewMe")}
      </Button>
    </section>
  );
}

/** The setup interview, drawn with the same list, rows and composer as a chat. */
export function InstructionsInterview({ interviewer, footer, ...props }: Props) {
  const { t } = useTranslation(["bots"]);
  const interview = useInstructionsInterview(props);
  const { engine, state } = props;
  const { hasDraft, thinking, finished } = interview;
  // When each line first showed, so "Thinking · 5s" counts from the send and not from when the page opened.
  const stamps = useRef(new Map<string, number>());
  const asker = useMemo(
    () =>
      interviewer ??
      ({
        id: "new-bot",
        name: engine.name.trim() || t("newBot"),
        avatar: engine.avatar,
      } as unknown as Bot),
    [interviewer, engine.name, engine.avatar, t],
  );

  const rows = useMemo(
    () =>
      interviewLines(state, hasDraft).map(({ role, content, streaming }, i): Row => {
        const key = `${i}|${role}|${streaming ? "s" : ""}|${content}`;
        const seen = stamps.current.get(key) ?? Date.now();
        stamps.current.set(key, seen);
        return {
          id: `i${i}`,
          seq: i,
          role,
          content,
          status: "complete",
          botId: role === "assistant" ? asker.id : null,
          createdAt: new Date(seen).toISOString(),
          ...(streaming ? { streaming } : {}),
        };
      }),
    // `t`: the fixed lines are in the language shown.
    [state, hasDraft, asker.id, t],
  );

  const authorOf = (r: Row) =>
    r.role === "assistant" ? { name: asker.name, bot: asker } : { name: t("interview.you") };
  const restart = () => {
    stamps.current.clear();
    interview.restart();
  };

  if (state.manual) return <InterviewManual onRestart={restart} />;

  return (
    <section aria-label={t("interview.label")} className="flex h-full min-h-0 flex-col gap-3">
      {state.notice && <InterviewNotice notice={state.notice} />}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-background">
        <div className="flex items-center justify-between gap-3 border-b px-4 py-2 text-xs text-muted-foreground">
          <span>{interview.progress}</span>
          {state.turns.length > 0 || finished ? (
            <button
              type="button"
              onClick={restart}
              className="underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              {t("interview.startOver")}
            </button>
          ) : null}
        </div>
        <MessageList
          rows={rows}
          bots={[]}
          authorOf={authorOf}
          fallbackBotId="new-bot"
          inThread
          readOnly
          busy={thinking}
          label={t("interview.label")}
          footer={footer}
          actions={actions}
        />
        <div className="border-t p-3">
          <InterviewComposer interview={interview} />
        </div>
      </div>
    </section>
  );
}
