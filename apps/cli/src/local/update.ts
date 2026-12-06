// The update of an installation: the method install.sh uses. Pull the newest commit, then run the installer that was just pulled, which keeps
// the .env files, rebuilds the images, restarts the containers and waits until Zetta answers. A build that fails leaves the old containers running
// (compose builds before it replaces them); there is no rollback, because migrations may already have run.
import type { LauncherResult } from "@zetta/core/update-check";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Exec } from "./exec";
import { type LocalInstall } from "./install";
import { readLast, releaseLock, takeLock, writeLast } from "./state";
import { ensureToken } from "./token";

export type UpdateDeps = {
  exec: Exec;
  now?: () => Date;
  pid?: number;
  /** Each line of the update, besides the log file: a terminal shows them. */
  say?: (line: string) => void;
};

const short = (commit: string) => commit.trim().slice(0, 12);

/** The commit the checkout is on, in full. */
export async function headOf(dir: string, exec: Exec): Promise<string | null> {
  const done = await exec(["git", "-C", dir, "rev-parse", "HEAD"]);
  const commit = done.out.trim();
  return done.code === 0 && /^[0-9a-f]{7,64}$/i.test(commit) ? commit : null;
}

/** The branch the checkout follows (`main` when it follows none), so a check asks about the code a pull would bring. */
async function branchOf(dir: string, exec: Exec): Promise<string> {
  const upstream = await exec(["git", "-C", dir, "rev-parse", "--abbrev-ref", "@{upstream}"]);
  const name = upstream.out.trim();
  return upstream.code === 0 && name.startsWith("origin/") ? name.slice("origin/".length) : "main";
}

/** The newest commit of the branch on GitHub, without downloading anything (`git ls-remote`). */
export async function remoteHeadOf(dir: string, exec: Exec): Promise<string | null> {
  const branch = await branchOf(dir, exec);
  const done = await exec(["git", "-C", dir, "ls-remote", "origin", `refs/heads/${branch}`]);
  const commit = done.out.trim().split(/\s+/)[0] ?? "";
  return done.code === 0 && /^[0-9a-f]{40}$/i.test(commit) ? commit : null;
}

/**
 * Runs the update and says how it ended. One at a time: a second one while another runs (the supervisor's, or somebody's terminal) ends as
 * failed with that reason. The output goes to `.zetta/update.log` and to `say`. Never throws.
 */
export async function runUpdate(install: LocalInstall, deps: UpdateDeps): Promise<LauncherResult> {
  const now = deps.now ?? (() => new Date());
  const pid = deps.pid ?? process.pid;
  const { paths, dir } = install;
  mkdirSync(paths.state, { recursive: true });
  const log = (line: string) => {
    try {
      appendFileSync(paths.updateLog, `${line}\n`);
    } catch {
      // The log is a convenience; the update goes on without it.
    }
    deps.say?.(line);
  };
  const from = (await headOf(dir, deps.exec)) ?? "";
  const finish = (outcome: LauncherResult["outcome"], to: string): LauncherResult => {
    const result: LauncherResult = {
      outcome,
      from: short(from),
      to: short(to),
      at: now().toISOString(),
      logFile: paths.updateLog,
    };
    try {
      writeLast(paths.last, result);
    } catch {
      // The result is also reported by the next heartbeat from memory.
    }
    log(
      `${outcome === "done" ? "Updated" : "The update failed"} (${result.from || "?"} -> ${result.to || "?"})`,
    );
    return result;
  };

  if (!takeLock(paths.lock, pid)) {
    log("Another update is running.");
    return finish("failed", from);
  }
  try {
    log(`--- Update started ${now().toISOString()} ---`);
    log("Pulling the newest code");
    const pull = await deps.exec(["git", "-C", dir, "pull", "--ff-only"], { onLine: log });
    if (pull.code !== 0) {
      log(
        "git could not fast-forward this folder. It has changes of its own or follows a branch that moved. Fix that in the folder, or run the installer again.",
      );
      return finish("failed", from);
    }
    const to = (await headOf(dir, deps.exec)) ?? from;
    // Before the containers are replaced, so the new server has the token the supervisor reports with (an install older than this feature has none).
    ensureToken(paths);
    // The installer of the code just pulled: it keeps the .env files, stamps the version, rebuilds, restarts and waits.
    log("Running the installer");
    const script = await deps.exec(["bash", join(dir, "install.sh")], {
      cwd: dir,
      env: { ZETTA_DIR: dir, ZETTA_INSTALL_FROM_CLI: "1" },
      onLine: log,
    });
    if (script.code !== 0) return finish("failed", to);
    return finish("done", to);
  } finally {
    releaseLock(paths.lock, pid);
  }
}

/** How the last update ended, from the file the update wrote. */
export const lastUpdate = (install: LocalInstall) => readLast(install.paths.last);
