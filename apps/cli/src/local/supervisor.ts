// The supervisor: a small process the host's service manager keeps running (or `zetta start` leaves running, when there is no manager). The
// server cannot pull code or rebuild itself, so this process reports to it every few seconds (POST /api/launcher/heartbeat, with the launcher
// token) and receives at most one request: "check" (ask git whether the branch has a newer commit) or "update" (the method of the install it
// supervises). It also checks once a day by itself, unless the server says the check is off. It only ever talks to the server on this
// computer and to git. What differs between a Docker install and a VPS is behind `SupervisedHost`.
import {
  LAUNCHER_REQUESTS,
  type LauncherPhase,
  type LauncherRequest,
  type LauncherResult,
  type UpdatePreview,
  type UpdateProgress,
} from "@zetta/core/update-check";

/** What the supervisor needs to know about the install it looks after. Each kind of install gives its own. */
export type SupervisedHost = {
  /** Where the server answers on this computer. */
  apiUrl: string;
  /** The launcher token the server was started with. */
  token: string;
  /** The commit that runs, in full, or null when unknown. */
  head(): Promise<string | null>;
  /** The newest commit of the branch that updates follow, or null when it cannot be read. */
  remoteHead(): Promise<string | null>;
  /**
   * Runs the update. It never throws: a failure is a result. `onProgress` is told where the update is as it goes (a copy each time) and
   * with null when it ends.
   */
  update(onProgress?: (progress: UpdateProgress | null) => void): Promise<LauncherResult>;
  /** How the last update ended, from the file the update wrote; null before any. */
  readLast(): LauncherResult | null;
  /**
   * Once, when the supervisor starts: an update that was killed never wrote how it ended, so the page would keep showing the one before.
   * This records it as interrupted and returns what it wrote, or null when there was nothing to record.
   */
  recover?(): Promise<LauncherResult | null>;
  /**
   * What an update would do, worked out ahead of time (the VPS host does; Docker has no such rule and sends nothing). It asks the network
   * a little, so the supervisor calls it after a check and after an update, never on each report. It never throws: unknown is null.
   */
  preview?(): Promise<UpdatePreview | null>;
};

export const BEAT_MS = 10_000;
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** After a check that could not read GitHub the next one waits this long. */
export const CHECK_RETRY_MS = 60 * 60 * 1000;
const POST_TIMEOUT_MS = 5000;

export type SupervisorDeps = {
  host: SupervisedHost;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
  /** After an update that worked: start the new program, which replaces this one. */
  onUpdated?: () => void | Promise<void>;
};

/** What the server answers to a report. */
type Reply = { request: LauncherRequest; check: "on" | "off" };

export function createSupervisor(deps: SupervisorDeps) {
  const now = deps.now ?? Date.now;
  const doFetch = deps.fetch ?? fetch;
  const log = deps.log ?? (() => {});
  const { host } = deps;
  let phase: LauncherPhase = "idle";
  let head: string | null = null;
  let remoteHead: string | null = null;
  let preview: UpdatePreview | null = null;
  /** The steps of the update that runs now; null at rest. */
  let progress: UpdateProgress | null = null;
  let lastResult: LauncherResult | null = host.readLast();
  let nextCheckAt = 0;
  let beating = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function post(): Promise<Reply | undefined> {
    try {
      const res = await doFetch(`${host.apiUrl}/api/launcher/heartbeat`, {
        method: "POST",
        headers: { authorization: `Bearer ${host.token}`, "content-type": "application/json" },
        body: JSON.stringify({ phase, head, remoteHead, lastResult, preview, progress }),
        signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      });
      if (!res.ok) return undefined;
      const body = (await res.json()) as Partial<Reply>;
      const request = (LAUNCHER_REQUESTS as readonly string[]).includes(body.request ?? "")
        ? (body.request as LauncherRequest)
        : "none";
      return { request, check: body.check === "off" ? "off" : "on" };
    } catch {
      // The server is starting, restarting (an update replaces its container) or down: the next report tries again.
      return undefined;
    }
  }

  /** What an update would do now; null when the host cannot say or could not find out. */
  async function refreshPreview() {
    try {
      preview = (await host.preview?.()) ?? null;
    } catch {
      preview = null;
    }
  }

  /** Asks git, the cheap way: the newest commit of the branch, nothing downloaded. */
  async function check() {
    phase = "checking";
    await post();
    head = (await host.head()) ?? head;
    const found = await host.remoteHead();
    if (found) {
      remoteHead = found;
      nextCheckAt = now() + CHECK_EVERY_MS;
      await refreshPreview();
    } else {
      log("Could not read the newest commit from GitHub; trying again later.");
      nextCheckAt = now() + CHECK_RETRY_MS;
      preview = null;
    }
    phase = "idle";
    await post();
  }

  /** An update killed before it said how it ended is reported as interrupted, even when no new one is started. */
  async function recover() {
    try {
      const found = await host.recover?.();
      if (found) lastResult = found;
    } catch {
      // The page keeps the result it had; the next update records the abandoned one first anyway.
    }
  }

  async function updateNow() {
    phase = "updating";
    await post();
    log("Update asked from the app");
    const result = await host.update((next) => {
      progress = next;
      // A step reaches the page at once. The end of the update (null) is carried by the report with its result, a moment later.
      if (next) void post();
    });
    progress = null;
    lastResult = result;
    head = (await host.head()) ?? head;
    // What an update would do is not what it was before this one: a failed or unchanged one leaves the server where it was.
    await refreshPreview();
    phase = "idle";
    log(`Update ${result.outcome}`);
    await post();
    // The pulled code may include a newer program (install.sh compiled it): this process hands over to it.
    if (result.outcome === "done") await deps.onUpdated?.();
  }

  /**
   * One report, and what it asks for. While a check or an update runs it only reports, so the server keeps seeing the program (it counts
   * it gone after 45 seconds, and an update takes minutes); it never starts a second job.
   */
  async function beat(): Promise<void> {
    if (phase !== "idle") {
      await post();
      return;
    }
    if (beating) return;
    beating = true;
    try {
      head ??= await host.head();
      const reply = await post();
      if (!reply) return;
      if (reply.request === "update") await updateNow();
      else if (reply.request === "check") await check();
      else if (reply.check === "on" && now() >= nextCheckAt) await check();
    } finally {
      beating = false;
    }
  }

  return {
    beat,
    start() {
      if (host.recover) void recover().then(() => beat());
      else void beat();
      timer = setInterval(() => void beat(), BEAT_MS);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    /** For tests and `zetta status`. */
    snapshot: () => ({ phase, head, remoteHead, lastResult, preview, progress }),
  };
}
export type Supervisor = ReturnType<typeof createSupervisor>;
