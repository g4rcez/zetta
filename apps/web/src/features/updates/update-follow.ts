import type { LauncherResult } from "@zetta/core/update-check";
import { useEffect, useSyncExternalStore } from "react";

import type { VersionStatus } from "./updates-api";

/**
 * What this page remembers about the update it started: the last result and the build it saw before, and when it started. The restarted
 * server answers `absent` until its first report, so without this the page would stop following and warn that the program is not there.
 */
export type StartedHere = { atBefore: string | null; commitBefore: string | null; since: number };

/** How long the page keeps following an update it started. An update that takes longer is shown by what the server reports. */
export const FOLLOW_MAX_MS = 30 * 60_000;

let record: StartedHere | null = null;
const listeners = new Set<() => void>();
const publish = (next: StartedHere | null) => {
  record = next;
  for (const listener of listeners) listener();
};

/** Starts following: the status the page showed when the person pressed Update now. */
export function beginFollow(status: VersionStatus | undefined, now = Date.now()) {
  publish({
    atBefore: status?.launcher?.lastResult?.at ?? null,
    commitBefore: status?.build?.commit ?? null,
    since: now,
  });
}

export const clearFollow = () => publish(null);

/** The record while it is younger than the limit, else null. */
export function currentFollow(now = Date.now()): StartedHere | null {
  return record && now - record.since < FOLLOW_MAX_MS ? record : null;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/**
 * The result that ended the update this page started, or null while it has not ended. It ended when the program reports a result other than
 * the one seen before and is not updating (or away: a restarted server says `absent` before its first report, and has no result yet).
 */
export function endedResult(started: StartedHere, status: VersionStatus): LauncherResult | null {
  const launcher = status.launcher;
  const result = launcher?.lastResult ?? null;
  if (!launcher || !result) return null;
  if (launcher.state === "updating" || launcher.state === "absent") return null;
  return result.at === started.atBefore ? null : result;
}

/**
 * Follows the update this page started. While it runs and while the server restarts it says `following`, and `restarting` when the server is
 * away. When it ends it stops; if it installed a new build (the commit this server runs changed) the page reloads once into the new
 * version. A failed or unchanged update does not reload: the result is shown. The record is in memory, so a reload starts clean.
 */
export function useFollowUpdate(status: VersionStatus | undefined, refetchFailed: boolean) {
  const started = useSyncExternalStore(subscribe, () => record);
  const active = started && currentFollow() === started ? started : null;
  const ended = active && status ? endedResult(active, status) : null;
  const newCommit = status?.build?.commit ?? null;
  useEffect(() => {
    if (!active || !ended) return;
    clearFollow();
    if (ended.outcome === "done" && newCommit !== null && newCommit !== active.commitBefore)
      window.location.reload();
  }, [active, ended, newCommit]);
  const following = active !== null && ended === null;
  const away = refetchFailed || status?.launcher?.state === "absent";
  return { following, restarting: following && away };
}
