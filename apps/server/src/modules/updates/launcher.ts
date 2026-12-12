import {
  LAUNCHER_PRESENT_MS,
  type InstallKind,
  type LauncherPhase,
  type LauncherRequest,
  type LauncherResult,
  type LauncherState,
  type LauncherStatus,
  type UpdatePreview,
  type UpdateProgress,
} from "@zetta/core/update-check";

/** What the supervisor of the `zetta` program says about itself on every report (`POST /api/launcher/heartbeat`). */
export type LauncherReport = {
  phase: LauncherPhase;
  head: string | null;
  remoteHead: string | null;
  lastResult: LauncherResult | null;
  /** What an update would do, as the updater worked it out. An updater older than this field omits it. */
  preview?: UpdatePreview | null | undefined;
  /** The steps of the update that runs now. An updater older than this field omits it. */
  progress?: UpdateProgress | null | undefined;
};

export type LauncherDeps = {
  kind: InstallKind;
  now?: () => number;
  /** After the state an administrator can see changed (it went away, came back, started or ended an update). The server tells their open pages. */
  onChange?: () => void;
};

/** How long an update just handed to the supervisor counts as running, while it has not yet said so. */
const HAND_OVER_MS = 30_000;

/** `ABSENT`: the server is not running under the `zetta` program. `BUSY`: an update is already running or asked for. */
export class LauncherError extends Error {
  constructor(readonly code: "ABSENT" | "BUSY") {
    super(code);
  }
}

/**
 * What the server knows about the `zetta` program that runs it on the host. The server cannot start a build or restart itself (it runs in
 * a container), so the program does it: it reports every few seconds, the server answers with at most one request ("check" or
 * "update"), and the program does it on the host. Nothing is stored: the state lives in memory and a restart of the server learns it
 * again from the next report, because the supervisor keeps the last result and sends it every time.
 */
export function createLauncher(deps: LauncherDeps) {
  const now = deps.now ?? Date.now;
  let beatAt: number | undefined;
  let report: LauncherReport | undefined;
  let pending: LauncherRequest = "none";
  /** When an update was handed to the supervisor. Until it reports `updating` (it does at once) a second one is refused. */
  let handedAt: number | undefined;
  /** The state the last `onChange` was for, so a quiet report does not wake every open page. */
  let announced = "";

  const present = () => beatAt !== undefined && now() - beatAt < LAUNCHER_PRESENT_MS;

  function state(): LauncherState {
    if (!present() || !report) return "absent";
    const handing = handedAt !== undefined && now() - handedAt < HAND_OVER_MS;
    if (report.phase === "updating" || pending === "update" || handing) return "updating";
    if (report.phase === "checking" || pending === "check") return "checking";
    return "ready";
  }

  function status(): LauncherStatus {
    const known = present() ? report : undefined;
    return {
      state: state(),
      kind: deps.kind,
      head: known?.head ?? null,
      remoteHead: known?.remoteHead ?? null,
      // A result outlives the supervisor's absence: the page says how the last update ended even while it restarts.
      lastResult: report?.lastResult ?? null,
      // Like head and remoteHead, it is what the program said while it is there; an updater without the field says nothing.
      preview: known?.preview ?? null,
      // Only while the program says it is updating: a report that is stale, or one that is idle, has no update to show steps of.
      progress: known?.phase === "updating" ? (known.progress ?? null) : null,
    };
  }

  function changed() {
    const s = status();
    const key = `${s.state}|${s.head}|${s.remoteHead}|${s.lastResult?.at ?? ""}|${s.preview?.action ?? ""}|${s.preview?.remote.commit ?? ""}|${s.progress ? `${s.progress.startedAt}/${s.progress.current ?? ""}/${s.progress.steps.length}` : ""}`;
    if (key === announced) return;
    announced = key;
    try {
      deps.onChange?.();
    } catch {
      // A page that is not told now reads the new state the next time it asks.
    }
  }

  return {
    present,
    status,
    /** Asks the supervisor for something on its next report. An update wins over a check that is waiting. */
    request(kind: Exclude<LauncherRequest, "none">) {
      if (!present()) throw new LauncherError("ABSENT");
      if (state() === "updating") throw new LauncherError("BUSY");
      if (pending !== "update") pending = kind;
      changed();
    },
    /** One report of the supervisor. The answer is what it should do next: nothing while it is already updating. */
    heartbeat(next: LauncherReport): { request: LauncherRequest } {
      const wasPresent = present();
      beatAt = now();
      report = next;
      let answer: LauncherRequest = "none";
      if (next.phase === "idle") {
        answer = pending;
        pending = "none";
        if (answer === "update") handedAt = now();
      } else if (next.phase === "updating") {
        pending = "none";
        handedAt = undefined;
      }
      // Absent to present, or any change in what it says, reaches the open pages.
      if (!wasPresent) announced = "";
      changed();
      return { request: answer };
    },
    /** Called by a timer: the program that stopped reporting is gone, which an open page should learn without being asked. */
    sweep() {
      changed();
    },
  };
}
export type Launcher = ReturnType<typeof createLauncher>;
