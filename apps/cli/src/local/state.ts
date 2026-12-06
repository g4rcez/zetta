// The little state the `zetta` program keeps in `.zetta/`: the supervisor's pid, the update lock and how the last update ended.
import type { LauncherResult } from "@zetta/core/update-check";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** True when a process with this id is running (signal 0 only asks). */
export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists and belongs to somebody else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function readPid(file: string): number | undefined {
  try {
    const pid = Number(readFileSync(file, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** The pid in the file when that process is still running. */
export function runningPid(file: string): number | undefined {
  const pid = readPid(file);
  return pid !== undefined && alive(pid) ? pid : undefined;
}

export function writePid(file: string, pid: number) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${pid}\n`, { mode: 0o600 });
}

/** Removes the file only when it still names `pid`, so a successor's file is never taken away. */
export function releasePid(file: string, pid: number) {
  if (readPid(file) === pid) rmSync(file, { force: true });
}

/**
 * Takes the lock of "one update at a time". A lock whose owner is gone is taken over. Returns false when a running process holds it.
 * Two updates starting in the same instant is not a case: the file is written with the exclusive flag.
 */
export function takeLock(file: string, pid: number): boolean {
  mkdirSync(dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, `${pid}\n`, { flag: "wx", mode: 0o600 });
      return true;
    } catch {
      const holder = readPid(file);
      if (holder !== undefined && alive(holder) && holder !== pid) return false;
      rmSync(file, { force: true });
    }
  }
  return false;
}

export const releaseLock = releasePid;

export function readLast(file: string): LauncherResult | null {
  if (!existsSync(file)) return null;
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Partial<LauncherResult>;
    const ok = value.outcome === "done" || value.outcome === "failed";
    return ok &&
      typeof value.from === "string" &&
      typeof value.to === "string" &&
      typeof value.at === "string" &&
      typeof value.logFile === "string"
      ? (value as LauncherResult)
      : null;
  } catch {
    return null;
  }
}

export function writeLast(file: string, result: LauncherResult) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(result), { mode: 0o600 });
}
