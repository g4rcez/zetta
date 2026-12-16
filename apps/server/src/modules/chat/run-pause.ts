/**
 * A run nobody is watching (a routine run, a task follow-up, a goal loop step, a bot asked by another bot in a room) is paused when it
 * reaches a step ceiling or its spending limit, and the person gets one card: Keep going, or Stop here.
 *
 * This file holds what the pieces share: the bound a run carries (`RunBound`, read by `streamCli` through the turn's signal, like the
 * live output and the poke are), what kind of pause it was (`classifyPause`), and every text the bot or the person reads about it. The
 * harness counts and stops (harness.ts), the chat service saves the pause on the reply and raises the card (service.ts), and the card's
 * two answers live in catch-up/act.ts.
 */

/** Why the run stopped. `time` is the only bound for an engine that does not show its tool calls. */
export type PauseReason = "steps" | "budget" | "time" | "repeat";
/** What the card says: it was getting somewhere, it has something to show, or it was going round in circles. */
export type PauseKind = "progress" | "results" | "stuck";
/** `pending`: the card waits. `continue` / `stop`: the person answered. `stopped`: the final answer was written. */
export type PauseAnswer = "pending" | "continue" | "stop" | "stopped";

export type RunBound = {
  /** `final`: the person chose Stop here, so the bot writes its answer and the first tool call ends the run. */
  mode: "work" | "final";
  /** Tool steps allowed in one reply, over every process the reply starts. */
  maxSteps: number;
  /** Wall-clock limit, in ms, for an engine that prints plain text (its steps cannot be counted). 0: none. */
  maxMs: number;
  /** Steps taken so far. */
  steps: number;
  /** A turn a person started: true while they still follow it, and then nothing is paused. Absent: nobody watches. */
  watched?: () => boolean;
  /** The label of the step the bot kept repeating (see repeat-guard.ts). */
  repeated?: string;
  /** Set by the harness when it stopped the run. */
  paused?: { reason: PauseReason };
};

const bounds = new WeakMap<AbortSignal, RunBound>();
/** Every process started under this turn's signal is counted against `bound`. */
export const bindRun = (signal: AbortSignal, bound: RunBound) => void bounds.set(signal, bound);
export const boundOf = (signal: AbortSignal | undefined) =>
  signal ? bounds.get(signal) : undefined;

export const newBound = (
  v: Pick<RunBound, "mode" | "maxSteps" | "maxMs"> & { watched?: () => boolean },
): RunBound => ({ ...v, steps: 0 });

/** Tool calls still allowed after the bot was asked to report, for one that needs a last step to write it. */
export const PAUSE_GRACE = 2;

/** What the bot reads at the ceiling when it can be written to: its answer is the report the card shows. */
export const PAUSE_ASK =
  "[Zetta] You have reached the step limit for work that nobody is watching. Stop calling tools now and write a short report for the person who will decide whether you carry on. Start with one line: `Status: results` if you already have something they can use, or `Status: in progress` if you do not. Then say what you did so far, what you found, and what is left.";

/** What the bot gets when the person chose Keep going. */
export const KEEP_GOING_PROMPT =
  "The person read your report and chose Keep going. Carry on from where you stopped: do not start over, and do not repeat steps you already finished.";
/** What the bot gets when the person chose Stop here. */
export const STOP_HERE_PROMPT =
  "The person read your report and chose Stop here. Do not call any tool. Write your final answer now from what you already have, and say plainly what you did not finish.";
export const KEEP_GOING_LABEL = "▶ Keep going";
export const STOP_HERE_LABEL = "⏹ Stop here";
/** The reason a loop or a task follow-up carries while its run waits for the card, so the card's answer finds it again. */
export const PAUSE_WAIT_REASON = "paused at a limit, waiting for your answer";

/** What a driver's turn reports as its `error` when the run was paused at a limit (the turn itself is complete). */
export const PAUSED_RUN = "paused_at_limit";

export const PAUSE_TITLE = {
  progress: "Keep going?",
  results: "Here's what I found",
  stuck: "Something's wrong",
} as const satisfies Record<PauseKind, string>;

const STATUS_LINE = /^\s*status:\s*(results|in progress)\s*\.?\s*(?:\n|$)/i;
/** A report this long without a status line is taken as something to read. */
const RESULTS_MIN = 200;
const LINE_MAX = 300;

const oneLine = (s: string) => {
  const line = s.split("\n").find((l) => l.trim()) ?? "";
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line.trim();
};

/** The report without its status line. */
export const reportBody = (report: string) => report.replace(STATUS_LINE, "").trim();

/**
 * Says which card the pause is. A bot that repeated itself is stuck, whatever it reports. A report marked as results (or long enough
 * to be one) is shown whole. Anything else is progress: one line, from the report or from the last steps.
 */
export function classifyPause(v: {
  reason: PauseReason;
  repeated?: string | undefined;
  /** What the bot wrote before it stopped. */
  report: string;
  /** The labels of its last steps, oldest first. */
  labels: readonly string[];
}): { kind: PauseKind; summary: string } {
  if (v.reason === "repeat" || v.repeated)
    return {
      kind: "stuck",
      summary: v.repeated
        ? `It kept doing the same step and got the same result each time: ${v.repeated}`
        : "It kept doing the same step and got the same result each time.",
    };
  const marked = v.report.match(STATUS_LINE)?.[1]?.toLowerCase();
  const body = reportBody(v.report);
  if (body && (marked === "results" || (!marked && body.length >= RESULTS_MIN)))
    return { kind: "results", summary: body };
  const last = v.labels.slice(-3);
  return {
    kind: "progress",
    summary:
      oneLine(body) ||
      (last.length ? `Last steps: ${last.join(", ")}` : "It has not reported anything yet."),
  };
}

const stepsText = (n: number) => `${n} step${n === 1 ? "" : "s"}`;

/** "Paused after 100 steps", with the limit it stopped at. */
export function pauseStatus(reason: PauseReason, steps: number) {
  switch (reason) {
    case "budget":
      return `Stopped at its spending limit after ${stepsText(steps)}`;
    case "time":
      return "Paused at the time limit for work nobody is watching (this engine does not show its steps)";
    case "repeat":
      return `Paused after ${stepsText(steps)}: it was repeating itself`;
    case "steps":
      return `Paused after ${stepsText(steps)} (the step limit for work nobody is watching)`;
  }
}

/** The line under the paused reply in the chat or the room. */
export const pauseNote = (reason: PauseReason, steps: number) =>
  `_${pauseStatus(reason, steps)}. Answer the card in your Inbox: Keep going, or Stop here._`;

/** The reply of a Stop here run that was ended at its first tool call before it wrote anything. */
export const STOPPED_EMPTY =
  "Stopped here, as you asked. The bot did not write a final answer; what it did is in the steps above.";

/** What is kept on the paused reply (`meta.pause`). */
export type PauseMeta = {
  kind: PauseKind;
  reason: PauseReason;
  steps: number;
  summary: string;
  answer: PauseAnswer;
  /** The Claude Code session of the run, when it has one that can be continued. */
  session?: string;
  /** The goal loop whose step this was. */
  loopId?: string;
  /** The room the run was in. */
  discussionId?: string;
};

export const pauseOf = (meta: unknown): PauseMeta | undefined => {
  const p = (meta as { pause?: unknown } | null)?.pause;
  return p && typeof p === "object" && typeof (p as PauseMeta).kind === "string"
    ? (p as PauseMeta)
    : undefined;
};

/** One live card per conversation and bot: a second pause of the same work updates it. */
export const pauseKey = (conversationId: string, botId: string) =>
  `run-paused:${conversationId}:${botId}`;
