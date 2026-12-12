// How an update is recorded, whatever kind of install it is for: one at a time (a lock), its output in a log file and on screen, and how it
// ended in a file the next heartbeat reads: the outcome, why when nothing was installed, each step with its time, and the end of the log.
// The work itself is what differs between a Docker install and a VPS.
import { redactLogLine } from "@zetta/core/redact-log";
import {
  isUpdateReasonCode,
  type LauncherResult,
  type UpdateOutcome,
  type UpdateProgress,
  type UpdateReason,
  sameCommit,
  type UpdateStep,
  UPDATE_RESULT_LIMITS,
} from "@zetta/core/update-check";
import type { StepEvent } from "@zetta/infra";
import { appendFileSync, closeSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { alive, readLast, readPid, releaseLock, takeLock, writeLast } from "./state";

export type UpdateFiles = {
  /** The folder that holds the others; made when it is missing. */
  state: string;
  lock: string;
  last: string;
  log: string;
};

export type RecordDeps = {
  now?: () => Date;
  pid?: number;
  /** Each line of the update, besides the log file: a terminal shows them. */
  say?: (line: string) => void;
  /**
   * Where an update that runs is: told when it starts (nothing done yet), at each step event, and with null when it ends. Each call gets its
   * own copy. A callback that throws is ignored: it must never break the update.
   */
  onProgress?: (progress: UpdateProgress | null) => void;
};

/** What the work of an update reports back. `reason` says why when nothing was installed; a failure without one is recorded as unknown. */
export type UpdateWorkResult = { outcome: UpdateOutcome; to: string; reason?: UpdateReason };

/** The work of an update: it writes its lines through `log` and tells `step` where it is. A throw is a failed update. */
export type UpdateWork = (
  log: (line: string) => void,
  step: (event: StepEvent) => void,
) => Promise<UpdateWorkResult>;

const short = (commit: string) => commit.trim().slice(0, 12);

const CUT = " [cut]";

/** The end of what an update printed, as it may leave the host: lines split, secrets out, long ones cut, the last 60. */
export function logTailOf(lines: string[]): string[] {
  const { logLines, logLineChars } = UPDATE_RESULT_LIMITS;
  return lines
    .flatMap((line) => line.split(/\r\n|\r|\n/))
    .map((line) => line.trimEnd())
    .filter((line) => line !== "")
    .slice(-logLines)
    .map((line) => {
      const safe = redactLogLine(line);
      return safe.length > logLineChars
        ? `${safe.slice(0, logLineChars - CUT.length)}${CUT}`
        : safe;
    });
}

/**
 * The reason of a result as one short line that may leave the host: a message of several lines (a failed command and the end of its
 * output) is its first line and its last one; secrets are out before the cut.
 */
export function reasonTextOf(text: string): string {
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const one = lines.length > 1 ? `${lines[0]}: ${lines.at(-1)}` : (lines[0] ?? "");
  return redactLogLine(one).slice(0, UPDATE_RESULT_LIMITS.reasonText);
}

const cutText = reasonTextOf;

const INTERRUPTED_TEXT =
  "The previous update stopped before it finished (the process was killed or the server restarted).";

/** The last lines of the log file, for an update that never got to say how it ended. */
function tailOfFile(file: string): string[] {
  try {
    const size = statSync(file).size;
    const length = Math.min(size, 64 * 1024);
    const buffer = Buffer.alloc(length);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buffer, 0, length, size - length);
    } finally {
      closeSync(fd);
    }
    return logTailOf(buffer.toString("utf8").split("\n"));
  } catch {
    return [];
  }
}

/**
 * An update that was killed (the process, or the whole server) leaves its lock behind and never writes how it ended, so the page would go
 * on showing the update before it. When the lock's owner is gone and no result is newer than the lock, this writes that result: failed,
 * INTERRUPTED. The lock stays (the next update takes it over). Saying it twice says it once. Returns what it wrote, or null.
 */
export function recoverInterrupted(
  files: UpdateFiles,
  from: string,
  now: () => Date = () => new Date(),
): LauncherResult | null {
  let lockedAt: number;
  try {
    lockedAt = statSync(files.lock).mtimeMs;
  } catch {
    return null;
  }
  const holder = readPid(files.lock);
  if (holder !== undefined && alive(holder)) return null;
  const last = readLast(files.last);
  if (last && Date.parse(last.finishedAt) > lockedAt) return null;
  const at = now().toISOString();
  const result: LauncherResult = {
    outcome: "failed",
    from: short(from),
    to: short(from),
    at,
    logFile: files.log,
    reason: { code: "INTERRUPTED", text: INTERRUPTED_TEXT },
    startedAt: new Date(lockedAt).toISOString(),
    finishedAt: at,
    steps: [],
    logTail: tailOfFile(files.log),
  };
  try {
    mkdirSync(files.state, { recursive: true });
    writeLast(files.last, result);
  } catch {
    // The page learns it from the next report from memory.
  }
  return result;
}

/**
 * A release made from somebody's computer (`zetta infra deploy`, or `zetta update --env` which builds there and uploads) never goes
 * through the recorder, so the page would keep showing an older result while the server runs new code. When the updater starts (a
 * deploy restarts it) and the code that runs is not the one the last result ended on, this writes a result that says so: done, from the
 * commit the last result ended on to the running one. With no last result nothing is written (a first deploy is not an update), nor
 * while an update is running, nor for a commit the last result already ends on, so saying it twice says it once. Returns what it wrote,
 * or null.
 */
export function recordExternalChange(
  files: UpdateFiles,
  head: string,
  now: () => Date = () => new Date(),
): LauncherResult | null {
  if (head.trim().length === 0) return null;
  const holder = readPid(files.lock);
  if (holder !== undefined && alive(holder)) return null;
  const last = readLast(files.last);
  if (!last || sameCommit(last.to, head)) return null;
  const at = now().toISOString();
  const result: LauncherResult = {
    outcome: "done",
    from: short(last.to),
    to: short(head),
    at,
    logFile: files.log,
    reason: null,
    startedAt: at,
    finishedAt: at,
    steps: [{ name: "deployed from a computer", state: "done", ms: 0 }],
    logTail: [],
  };
  try {
    mkdirSync(files.state, { recursive: true });
    writeLast(files.last, result);
  } catch {
    // The page learns the new commit from the heartbeat anyway.
  }
  return result;
}

/**
 * Runs `work` as the one update that runs now and says how it ended. A second one while another runs ends as failed with that reason.
 * `work` returns how it went and the commit it ended on, and writes its own lines through `log`. Never throws: a throw in `work` is a
 * failed update that says so, with the code when it was a refusal the program can name.
 */
export async function recordUpdate(
  files: UpdateFiles,
  from: string,
  deps: RecordDeps,
  work: UpdateWork,
): Promise<LauncherResult> {
  const now = deps.now ?? (() => new Date());
  const pid = deps.pid ?? process.pid;
  mkdirSync(files.state, { recursive: true });
  const startedAt = now();
  const printed: string[] = [];
  const log = (line: string) => {
    printed.push(line);
    try {
      appendFileSync(files.log, `${line}\n`);
    } catch {
      // The log is a convenience; the update goes on without it.
    }
    deps.say?.(line);
  };

  const steps: UpdateStep[] = [];
  const running = new Map<string, number>();
  const tell = (progress: UpdateProgress | null) => {
    try {
      deps.onProgress?.(progress);
    } catch {
      // Whoever listens is not part of the update.
    }
  };
  /** Where the update is now, as a copy nobody else holds: the step that started last and has not ended, and the ones that ended. */
  const snapshot = (): UpdateProgress => ({
    startedAt: startedAt.toISOString(),
    current: [...running.keys()].at(-1) ?? null,
    steps: steps.map((s) => ({ ...s })),
  });
  const addStep = (step: UpdateStep) => {
    if (steps.length < UPDATE_RESULT_LIMITS.steps) steps.push(step);
  };
  const step = (event: StepEvent) => {
    const at = now().getTime();
    const name = event.name.slice(0, UPDATE_RESULT_LIMITS.stepName);
    if (event.state === "start") running.set(name, at);
    else if (event.state === "skipped") {
      running.delete(name);
      addStep({ name, state: "skipped", ms: 0 });
    } else {
      addStep({ name, state: event.state, ms: Math.max(0, at - (running.get(name) ?? at)) });
      running.delete(name);
    }
    tell(snapshot());
  };
  /** A step that was running when the work ended badly did not finish. */
  const closeSteps = () => {
    const at = now().getTime();
    for (const [name, began] of running)
      addStep({ name, state: "failed", ms: Math.max(0, at - began) });
    running.clear();
  };

  const finish = (
    outcome: UpdateOutcome,
    to: string,
    reason: UpdateReason | undefined,
  ): LauncherResult => {
    closeSteps();
    tell(null);
    const summary =
      outcome === "done"
        ? "Updated"
        : outcome === "unchanged"
          ? "Already up to date"
          : "The update failed";
    log(`${summary} (${short(from) || "?"} -> ${short(to) || "?"})`);
    const finishedAt = now().toISOString();
    const result: LauncherResult = {
      outcome,
      from: short(from),
      to: short(to),
      at: finishedAt,
      logFile: files.log,
      reason:
        outcome === "done"
          ? null
          : {
              code: reason?.code ?? (outcome === "unchanged" ? "UP_TO_DATE" : "UNKNOWN"),
              text: cutText(
                reason?.text ||
                  (outcome === "unchanged"
                    ? "Already on the newest version."
                    : "The update failed and did not say why; the end of the log may."),
              ),
            },
      startedAt: startedAt.toISOString(),
      finishedAt,
      steps,
      logTail: logTailOf(printed),
    };
    try {
      writeLast(files.last, result);
    } catch {
      // The result is also reported by the next heartbeat from memory.
    }
    return result;
  };

  recoverInterrupted(files, from, now);
  if (!takeLock(files.lock, pid)) {
    log("Another update is running.");
    return finish("failed", from, {
      code: "BUSY",
      text: "Another update is running. Wait for it to end, then try again.",
    });
  }
  try {
    tell(snapshot());
    log(`--- Update started ${startedAt.toISOString()} ---`);
    const done = await work(log, step);
    return finish(done.outcome, done.to, done.reason);
  } catch (error) {
    const message = (error as Error).message;
    log(`error: ${message}`);
    const code = (error as { code?: unknown }).code;
    return finish("failed", from, {
      code: isUpdateReasonCode(code) ? code : "UNKNOWN",
      text: message,
    });
  } finally {
    releaseLock(files.lock, pid);
  }
}
