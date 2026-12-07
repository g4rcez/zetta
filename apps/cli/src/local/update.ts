// The update of an installation: the method install.sh uses. Pull the newest commit, then run the installer that was just pulled, which keeps
// the .env files, rebuilds the images, restarts the containers and waits until Zetta answers. A build that fails leaves the old containers running
// (compose builds before it replaces them); there is no rollback, because migrations may already have run.
import type { LauncherResult } from "@zetta/core/update-check";
import { join } from "node:path";
import type { Exec } from "./exec";
import { type LocalInstall } from "./install";
import { recordUpdate, type RecordDeps } from "./record";
import { readLast } from "./state";
import { ensureToken } from "./token";

export type UpdateDeps = RecordDeps & { exec: Exec };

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
  const { paths, dir } = install;
  const from = (await headOf(dir, deps.exec)) ?? "";
  const files = { state: paths.state, lock: paths.lock, last: paths.last, log: paths.updateLog };
  return recordUpdate(files, from, deps, async (log) => {
    log("Pulling the newest code");
    const pull = await deps.exec(["git", "-C", dir, "pull", "--ff-only"], { onLine: log });
    if (pull.code !== 0) {
      log(
        "git could not fast-forward this folder. It has changes of its own or follows a branch that moved. Fix that in the folder, or run the installer again.",
      );
      return { outcome: "failed", to: from };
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
    return { outcome: script.code === 0 ? "done" : "failed", to };
  });
}

/** How the last update ended, from the file the update wrote. */
export const lastUpdate = (install: LocalInstall) => readLast(install.paths.last);
