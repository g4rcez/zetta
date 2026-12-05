import { t } from "@/i18n";
import { bots as english } from "@/i18n/locales/en/bots";
import { composeInstructions, type Brief } from "./instruction-review";

/** The fixed questions used when the engine can't write the draft: each answer fills one slot of the template. */
export const TEMPLATE_QUESTIONS = [
  { key: "job", questionKey: "bots:basic.job", suggestionKeys: ["bots:basic.jobSuggestion"] },
  { key: "steps", questionKey: "bots:basic.steps", suggestionKeys: [] },
  {
    key: "output",
    questionKey: "bots:basic.output",
    suggestionKeys: ["bots:basic.outputSuggestion"],
  },
  { key: "never", questionKey: "bots:basic.never", suggestionKeys: ["bots:basic.neverSuggestion"] },
  { key: "ask", questionKey: "bots:basic.ask", suggestionKeys: ["bots:basic.askSuggestion"] },
] as const satisfies readonly {
  key: keyof Brief;
  questionKey: string;
  suggestionKeys: string[] | readonly string[];
}[];

/**
 * The first question is fixed text, so the engine runs only after the person sends an answer. It is kept in English in the state and in
 * the transcript the engine reads; `shownQuestion` and `shownSuggestions` give what the person sees.
 */
export const OPENING = {
  question: english.interview.opening as string,
  suggestions: [english.interview.openingSuggestion as string],
};

export const shownQuestion = (question: string) =>
  question === OPENING.question ? t("bots:interview.opening") : question;

export const shownSuggestions = (current: { question: string; suggestions: string[] }) =>
  current.question === OPENING.question
    ? [t("bots:interview.openingSuggestion")]
    : current.suggestions;

export type Turn = { question: string; answer: string };
export type InterviewState = {
  turns: Turn[];
  current: { question: string; suggestions: string[] } | null;
  source: "engine" | "template";
  /** Why the engine was skipped, shown once above the basic questions. */
  notice: string | null;
  status: "idle" | "thinking";
  error: string | null;
  /** The person chose to write it by hand: the interview never starts. */
  manual: boolean;
  /** A draft is in place; the conversation moves on to refining it. */
  drafted: boolean;
  /** What the person asked to change after the draft, in order. `reply` is null while the engine works or after it failed. */
  changes: { ask: string; reply: string | null }[];
  /** The engine's plain-language list of what the bot will do. */
  summary: string[];
};
export const FRESH_INTERVIEW: InterviewState = {
  turns: [],
  current: null,
  source: "engine",
  notice: null,
  status: "idle",
  error: null,
  manual: false,
  drafted: false,
  changes: [],
  summary: [],
};

export function briefFromTurns(turns: Turn[]): Brief {
  const brief: Brief = { job: "", steps: "", output: "", never: "", ask: "" };
  turns.forEach((turn, i) => {
    const slot = TEMPLATE_QUESTIONS[i];
    if (slot) brief[slot.key] = turn.answer;
  });
  return brief;
}

/** The next basic question, or the finished template text once all five are answered. */
export function nextTemplateStep(
  turns: Turn[],
): { done: false; question: string; suggestions: string[] } | { done: true; instructions: string } {
  const slot = TEMPLATE_QUESTIONS[turns.length];
  return slot
    ? {
        done: false,
        question: t(slot.questionKey),
        suggestions: slot.suggestionKeys.map((key) => t(key)),
      }
    : { done: true, instructions: composeInstructions(briefFromTurns(turns)) };
}

/**
 * When the engine is unavailable, the person's first answer (to "What is this bot for?") still answers the template's job
 * question, so it is kept. Later answers belong to engine questions the template does not ask, so they are dropped.
 */
export function turnsForTemplate(turns: Turn[]): Turn[] {
  const first = turns[0];
  return first ? [{ question: t(TEMPLATE_QUESTIONS[0].questionKey), answer: first.answer }] : [];
}

// The English of the lines the setup chat says by itself. `UPDATED` is also how a reply is stored: `interviewLines` shows it translated.
export const STARTED: string = english.interview.started;
export const READY_ENGINE: string = english.interview.readyEngine;
export const READY_BASIC: string = english.interview.readyBasic;
export const UPDATED: string = english.interview.updated;

/** The draft exists and the chat now refines it. A pending change counts, so it stays on screen while the engine works. */
export function isFinished(state: InterviewState, hasDraft: boolean): boolean {
  return (
    state.drafted ||
    state.changes.length > 0 ||
    (hasDraft && !state.current && state.status !== "thinking")
  );
}

export type Line = { role: "assistant" | "user"; content: string; streaming?: boolean };

/** What the setup chat shows, in order. `hasDraft` is true when instructions are already written (a template or a copy). */
export function interviewLines(state: InterviewState, hasDraft: boolean): Line[] {
  const out: Line[] = [];
  state.turns.forEach((turn) => {
    out.push(
      { role: "assistant", content: shownQuestion(turn.question) },
      { role: "user", content: turn.answer },
    );
  });
  const thinking = state.status === "thinking";
  if (isFinished(state, hasDraft)) {
    const opening =
      state.source === "template"
        ? t("bots:interview.readyBasic")
        : state.drafted || state.turns.length
          ? t("bots:interview.readyEngine")
          : t("bots:interview.started");
    out.push({ role: "assistant", content: opening });
    state.changes.forEach((c) => {
      out.push({ role: "user", content: c.ask });
      if (c.reply)
        out.push({
          role: "assistant",
          content: c.reply === UPDATED ? t("bots:interview.updated") : c.reply,
        });
    });
  } else if (state.current && !thinking)
    out.push({ role: "assistant", content: shownQuestion(state.current.question) });
  if (thinking) out.push({ role: "assistant", content: "", streaming: true });
  return out;
}
