// The supervisor: a small process `zetta start` leaves running on the host. The server runs in a container and cannot pull code or rebuild
// itself, so this process reports to it every few seconds (POST /api/launcher/heartbeat, with the launcher token) and receives at most
// one request: "check" (ask git whether the branch has a newer commit) or "update" (the method of install.sh). It also checks once a day by
// itself, unless the server says the check is off. It only ever talks to the server on this computer and to git.
import {
  LAUNCHER_REQUESTS,
  type LauncherPhase,
  type LauncherRequest,
  type LauncherResult,
} from "@zetta/core/update-check";
import type { Exec } from "./exec";
import { type LocalInstall } from "./install";
import { readLast } from "./state";
import { headOf, remoteHeadOf, runUpdate } from "./update";

export const BEAT_MS = 10_000;
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** After a check that could not read GitHub the next one waits this long. */
export const CHECK_RETRY_MS = 60 * 60 * 1000;
const POST_TIMEOUT_MS = 5000;

export type SupervisorDeps = {
  install: LocalInstall;
  token: string;
  exec: Exec;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
  /** Runs the update. Replaceable so a test needs no git. */
  update?: typeof runUpdate;
  /** After an update that worked: start the new program, which replaces this one. */
  onUpdated?: () => void | Promise<void>;
};

/** What the server answers to a report. */
type Reply = { request: LauncherRequest; check: "on" | "off" };

export function createSupervisor(deps: SupervisorDeps) {
  const now = deps.now ?? Date.now;
  const doFetch = deps.fetch ?? fetch;
  const log = deps.log ?? (() => {});
  const update = deps.update ?? runUpdate;
  const { install } = deps;
  let phase: LauncherPhase = "idle";
  let head: string | null = null;
  let remoteHead: string | null = null;
  let lastResult: LauncherResult | null = readLast(install.paths.last);
  let nextCheckAt = 0;
  let beating = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function post(): Promise<Reply | undefined> {
    try {
      const res = await doFetch(`${install.apiUrl}/api/launcher/heartbeat`, {
        method: "POST",
        headers: { authorization: `Bearer ${deps.token}`, "content-type": "application/json" },
        body: JSON.stringify({ phase, head, remoteHead, lastResult }),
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

  /** Asks git, the cheap way: the newest commit of the branch, nothing downloaded. */
  async function check() {
    phase = "checking";
    await post();
    head = (await headOf(install.dir, deps.exec)) ?? head;
    const found = await remoteHeadOf(install.dir, deps.exec);
    if (found) {
      remoteHead = found;
      nextCheckAt = now() + CHECK_EVERY_MS;
    } else {
      log("Could not read the newest commit from GitHub; trying again later.");
      nextCheckAt = now() + CHECK_RETRY_MS;
    }
    phase = "idle";
    await post();
  }

  async function updateNow() {
    phase = "updating";
    await post();
    log("Update asked from the app");
    const result = await update(install, { exec: deps.exec, now: () => new Date(now()) });
    lastResult = result;
    head = (await headOf(install.dir, deps.exec)) ?? head;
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
      head ??= await headOf(install.dir, deps.exec);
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
      void beat();
      timer = setInterval(() => void beat(), BEAT_MS);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    /** For tests and `zetta status`. */
    snapshot: () => ({ phase, head, remoteHead, lastResult }),
  };
}
export type Supervisor = ReturnType<typeof createSupervisor>;
