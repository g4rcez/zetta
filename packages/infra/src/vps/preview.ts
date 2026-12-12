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

// ---- What the terminal says -------------------------------------------------------------------------------------------------------
// The English text of `zetta update`, `zetta update --check` and `zetta status`. The app's page has its own translated strings (apps/web,
// `updates:preview.*`) that must keep the same meaning: a new case in `planUpdate` needs a sentence here and a title there.

/** A commit as its first seven characters and, when the date is known, its UTC day: `abc1234 (2026-12-10)`. */
function commitText(commit: string, date: string | null): string {
  const time = timeOf(date ?? undefined);
  const short = commit.slice(0, 7);
  return time === undefined ? short : `${short} (${new Date(time).toISOString().slice(0, 10)})`;
}

export type DescribeOptions = {
  /** What the newest code is called in the sentence. `GitHub main` when it is the public repository's main, which is what updates follow. */
  target?: string;
  /** The environment the commands are about, named in them unless it is `production`. */
  environment?: string;
};

/**
 * What an update would do, in one plain sentence per case. `program` is how a person types the infra commands on their own computer
 * (`zetta infra`): the refusal says which of them gets past it. `update()` (commands.ts) uses it for its check output and for the
 * message of the refusal, so the terminal and the app say the same thing.
 */
export function describeUpdatePreview(
  preview: UpdatePreview,
  program: string,
  options: DescribeOptions = {},
): string {
  const target = options.target ?? "GitHub main";
  const env =
    options.environment && options.environment !== "production"
      ? ` --env ${options.environment}`
      : "";
  const remote = commitText(preview.remote.commit, preview.remote.date);
  const running = preview.running
    ? commitText(preview.running.commit, preview.running.date)
    : "an unknown commit";
  if (preview.action === "none")
    return `Up to date: this server runs the newest commit of ${target} (${remote}).`;
  if (preview.action === "install")
    return preview.running
      ? `Update now installs commit ${remote} of ${target}. This server runs ${running}.`
      : `Update now installs commit ${remote} of ${target}.`;
  if (preview.running?.source === "clone")
    return `This server runs a build of your own clone (${running}), newer than ${target} (${remote}). An update would go back in time, so it is refused. Push your commits to ${target} and update, or deploy your clone again: ${program} deploy${env}`;
  return `This server runs newer code (${running}) than ${target} (${remote}). An update would go back in time, so it is refused. To install older code on purpose: ${program} deploy${env} --ref <git ref>`;
}

/** How long, for people: `0.4s`, `12s`, `1m 05s`, `2h 03m`. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  if (total < 1000) return `${(total / 1000).toFixed(1)}s`;
  const seconds = Math.round(total / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  if (minutes < 60) return `${minutes}m ${rest}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** How long ago, in one unit: `just now`, `5m ago`, `3h ago`, `2d ago`. */
function ago(then: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 172_800) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

/**
 * How the last update ended, as the updater wrote it to `last-update.json`. This is a minimal copy of `LauncherResult`
 * (`@zetta/core/update-check`), which this package does not import; the reader below accepts the older five-field file too.
 */
export type LastUpdate = {
  outcome: "done" | "failed" | "unchanged";
  from: string;
  to: string;
  startedAt: string;
  finishedAt: string;
  logFile: string;
  reason: { code: string; text: string } | null;
  steps: { name: string; state: string; ms: number }[];
};

const isText = (value: unknown): value is string => typeof value === "string";

/** The last update from the text of its file, or null when the text is empty or is not a result. Never throws. */
export function readLastUpdateText(text: string): LastUpdate | null {
  try {
    const v = JSON.parse(text) as Record<string, unknown> | null;
    if (typeof v !== "object" || v === null) return null;
    if (v.outcome !== "done" && v.outcome !== "failed" && v.outcome !== "unchanged") return null;
    if (!isText(v.from) || !isText(v.to) || !isText(v.at)) return null;
    const found = v.reason as { code?: unknown; text?: unknown } | null | undefined;
    const reason =
      found && typeof found === "object"
        ? {
            code: isText(found.code) ? found.code : "UNKNOWN",
            text: isText(found.text) ? found.text : "",
          }
        : v.outcome === "failed"
          ? { code: "UNKNOWN", text: "No reason was recorded for this update." }
          : null;
    const steps = Array.isArray(v.steps)
      ? v.steps.flatMap((step: unknown) => {
          const s = step as Record<string, unknown> | null;
          return s && isText(s.name) && isText(s.state) && typeof s.ms === "number"
            ? [{ name: s.name, state: s.state, ms: s.ms }]
            : [];
        })
      : [];
    return {
      outcome: v.outcome,
      from: v.from,
      to: v.to,
      startedAt: isText(v.startedAt) ? v.startedAt : v.at,
      finishedAt: isText(v.finishedAt) ? v.finishedAt : v.at,
      logFile: isText(v.logFile) ? v.logFile : "",
      reason,
      steps,
    };
  } catch {
    return null;
  }
}

/** The `== Last update` block of `status`: `null` is no update yet, `undefined` is a record that could not be read. */
export function formatLastUpdate(result: LastUpdate | null | undefined, now: Date): string[] {
  const head = "\n== Last update";
  if (result === undefined) return [head, "The record of the last update could not be read."];
  if (result === null) return [head, "No update has run through the updater yet."];
  const finished = Date.parse(result.finishedAt);
  const started = Date.parse(result.startedAt);
  const when = Number.isNaN(finished)
    ? result.finishedAt
    : `${new Date(finished).toISOString()} (${ago(finished, now.getTime())})`;
  const lines = [head, `Outcome:  ${result.outcome}`];
  if (result.reason)
    lines.push(
      `Reason:   ${result.reason.text || "(no text)"}${result.reason.code ? ` (${result.reason.code})` : ""}`,
    );
  lines.push(`Commits:  ${result.from.slice(0, 12) || "?"} -> ${result.to.slice(0, 12) || "?"}`);
  lines.push(`Finished: ${when}`);
  if (!Number.isNaN(started) && !Number.isNaN(finished) && finished > started)
    lines.push(`Took:     ${formatDuration(finished - started)}`);
  if (result.steps.length > 0) {
    lines.push("Steps:");
    for (const step of result.steps)
      lines.push(`  ${step.name.padEnd(12)} ${step.state.padEnd(8)} ${formatDuration(step.ms)}`);
  }
  if (result.logFile) lines.push(`Log:      ${result.logFile}`);
  return lines;
}
