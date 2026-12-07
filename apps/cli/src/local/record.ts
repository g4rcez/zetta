// How an update is recorded, whatever kind of install it is for: one at a time (a lock), its output in a log file and on screen, and how it
// ended in a file the next heartbeat reads. The work itself is what differs between a Docker install and a VPS.
import type { LauncherResult } from "@zetta/core/update-check";
import { appendFileSync, mkdirSync } from "node:fs";
import { releaseLock, takeLock, writeLast } from "./state";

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
};

const short = (commit: string) => commit.trim().slice(0, 12);

/**
 * Runs `work` as the one update that runs now and says how it ended. A second one while another runs ends as failed with that reason.
 * `work` returns how it went and the commit it ended on, and writes its own lines through `log`. Never throws: a throw in `work` is a
 * failed update that says so.
 */
export async function recordUpdate(
  files: UpdateFiles,
  from: string,
  deps: RecordDeps,
  work: (
    log: (line: string) => void,
  ) => Promise<{ outcome: LauncherResult["outcome"]; to: string }>,
): Promise<LauncherResult> {
  const now = deps.now ?? (() => new Date());
  const pid = deps.pid ?? process.pid;
  mkdirSync(files.state, { recursive: true });
  const log = (line: string) => {
    try {
      appendFileSync(files.log, `${line}\n`);
    } catch {
      // The log is a convenience; the update goes on without it.
    }
    deps.say?.(line);
  };
  const finish = (outcome: LauncherResult["outcome"], to: string): LauncherResult => {
    const result: LauncherResult = {
      outcome,
      from: short(from),
      to: short(to),
      at: now().toISOString(),
      logFile: files.log,
    };
    try {
      writeLast(files.last, result);
    } catch {
      // The result is also reported by the next heartbeat from memory.
    }
    log(
      `${outcome === "done" ? "Updated" : "The update failed"} (${result.from || "?"} -> ${result.to || "?"})`,
    );
    return result;
  };

  if (!takeLock(files.lock, pid)) {
    log("Another update is running.");
    return finish("failed", from);
  }
  try {
    log(`--- Update started ${now().toISOString()} ---`);
    const done = await work(log);
    return finish(done.outcome, done.to);
  } catch (error) {
    log(`error: ${(error as Error).message}`);
    return finish("failed", from);
  } finally {
    releaseLock(files.lock, pid);
  }
}
