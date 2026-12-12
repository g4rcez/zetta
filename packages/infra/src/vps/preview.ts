// What an update would do, decided in one place. `update()` (commands.ts) asks it before it installs, and the updater asks it ahead of
// time so the app can say what pressing "Update now" does. Both read the same rule, so they cannot disagree.
import type { Running } from "./commands";

export type PreviewAction = "install" | "none" | "refuse";

/**
 * `code` is null for `install`. `NEVER_BACK` is an update that would go back in time, which is refused (migrations are not undone).
 * The same shape is mirrored in `@zetta/core/update-check` (a type test in apps/cli keeps them equal): this package does not import it.
 */
export type UpdatePreview = {
  action: PreviewAction;
  code: "UP_TO_DATE" | "NEVER_BACK" | null;
  running: {
    commit: string;
    date: string | null;
    source: "github" | "clone" | "other" | "unknown";
  } | null;
  remote: { commit: string; date: string | null };
};

/** The date as a time, or nothing when it is missing or not a date: then the date rule does not apply. */
const timeOf = (date: string | undefined) => {
  const time = date ? Date.parse(date) : Number.NaN;
  return Number.isNaN(time) ? undefined : time;
};

/**
 * What installing `remote` on a server that runs `running` would do. Nothing deployed yet: install. The same commit (the running one is
 * known by its first characters): nothing to do. Both dates known and the remote one older: refused, because an update never goes back.
 * Anything else installs.
 */
export function planUpdate(
  running: Running | undefined,
  remote: { commit: string; date: string | undefined },
): UpdatePreview {
  const runningTime = timeOf(running?.date);
  const remoteTime = timeOf(remote.date);
  const shown = {
    running: running
      ? {
          commit: running.commit,
          date: runningTime === undefined ? null : (running.date ?? null),
          source: running.source,
        }
      : null,
    remote: {
      commit: remote.commit,
      date: remoteTime === undefined ? null : (remote.date ?? null),
    },
  };
  if (!running) return { action: "install", code: null, ...shown };
  if (remote.commit.startsWith(running.commit))
    return { action: "none", code: "UP_TO_DATE", ...shown };
  if (runningTime !== undefined && remoteTime !== undefined && remoteTime < runningTime)
    return { action: "refuse", code: "NEVER_BACK", ...shown };
  return { action: "install", code: null, ...shown };
}
