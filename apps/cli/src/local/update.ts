// The update of an installation: the method install.sh uses. Dump the database, pull the newest commit, then run the installer that was just pulled, which keeps
// the .env files, rebuilds the images, restarts the containers and waits until Zetta answers. A build that fails leaves the old containers running
// (compose builds before it replaces them). Migrations only go forward, so the database is dumped first (./snapshot.ts) and `zetta restore`
// puts the dump back; a snapshot that fails, or a disk too short for one, stops the update before the pull, so nothing has moved.
import type { LauncherResult } from "@zetta/core/update-check";
import { join } from "node:path";
import type { Exec } from "./exec";
import { type LocalInstall } from "./install";
import { recordUpdate, type RecordDeps } from "./record";
import { sizeLabel, takeSnapshot, type SnapshotDeps } from "./snapshot";
import { ensureToken } from "./token";

export type UpdateDeps = RecordDeps & {
  exec: Exec;
  /** What a test changes about the snapshot: the container, the free disk. */
  snapshot?: Pick<SnapshotDeps, "container" | "freeBytes" | "keep">;
};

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
 * Why a pull has nothing to pull from, with the command that repairs it; null when it can go on. A branch without an upstream, a branch deleted
 * on GitHub, or a bare commit (`zetta restore` leaves one). It never switches by itself: somebody may have chosen that code. Being offline is not
 * a reason here, the pull says it.
 */
export async function pullBlocker(dir: string, exec: Exec): Promise<string | null> {
  const upstream = await exec(["git", "-C", dir, "rev-parse", "--abbrev-ref", "@{upstream}"]);
  if (upstream.code === 0) {
    const name = upstream.out.trim();
    if (!name.startsWith("origin/")) return null;
    const ref = `refs/heads/${name.slice("origin/".length)}`;
    const found = await exec(["git", "-C", dir, "ls-remote", "--exit-code", "origin", ref]);
    // 2 is git's "no such branch"; any other failure is the network or the access.
    if (found.code !== 2) return null;
  }
  const branch = await exec(["git", "-C", dir, "symbolic-ref", "--short", "-q", "HEAD"]);
  const where = branch.code === 0 ? `the branch ${branch.out.trim()}` : "a commit without a branch";
  return `The Zetta folder is on ${where}, which follows no branch on GitHub, so there is nothing to update from. On the computer that runs Zetta, run: cd "${dir}" && git switch main && git branch -u origin/main. Then update again.`;
}

/**
 * Runs the update and says how it ended. One at a time: a second one while another runs (the supervisor's, or somebody's terminal) ends as
 * failed with that reason. The output goes to `.zetta/update.log` and to `say`. Never throws.
 */
export async function runUpdate(install: LocalInstall, deps: UpdateDeps): Promise<LauncherResult> {
  const { paths, dir } = install;
  const from = (await headOf(dir, deps.exec)) ?? "";
  const files = { state: paths.state, lock: paths.lock, last: paths.last, log: paths.updateLog };
  return recordUpdate(files, from, deps, async (log, step) => {
    // A folder with nothing to pull from is refused before the snapshot, which would push an older one out for an update that cannot happen.
    const blocked = from ? await pullBlocker(dir, deps.exec) : null;
    if (blocked) {
      step({ name: "pull", state: "failed" });
      log(blocked);
      return { outcome: "failed", to: from, reason: { code: "PULL", text: blocked } };
    }
    // Then, before anything moves: the data as it is before a migration can touch it, tied to the code that runs now (`from`). A first install
    // has no database: skipped. A failed or refused one stops the update with the folder still on the code that ran until now.
    step({ name: "snapshot", state: "start" });
    const snapshot = await takeSnapshot(install, {
      exec: deps.exec,
      from,
      ...(deps.now ? { now: deps.now } : {}),
      ...deps.snapshot,
    });
    if (snapshot.outcome === "done") {
      step({ name: "snapshot", state: "done" });
      log(
        `Database snapshot saved (${sizeLabel(snapshot.bytes)}): zetta restore --last --yes puts it back`,
      );
    } else if (snapshot.outcome === "skipped") {
      step({ name: "snapshot", state: "skipped" });
      log(`No database snapshot: ${snapshot.reason}`);
    } else {
      step({ name: "snapshot", state: "failed" });
      log(`The update was stopped before anything changed: ${snapshot.reason}`);
      return {
        outcome: "failed",
        to: from,
        reason: {
          code: "SNAPSHOT",
          text: `The update was stopped before anything changed: ${snapshot.reason}`,
        },
      };
    }
    log("Pulling the newest code");
    step({ name: "pull", state: "start" });
    const pull = await deps.exec(["git", "-C", dir, "pull", "--ff-only"], { onLine: log });
    if (pull.code !== 0) {
      step({ name: "pull", state: "failed" });
      const text =
        "git could not fast-forward this folder. GitHub did not answer, or the folder has changes of its own. The end of the log says which.";
      log(text);
      return { outcome: "failed", to: from, reason: { code: "PULL", text } };
    }
    step({ name: "pull", state: "done" });
    const to = (await headOf(dir, deps.exec)) ?? from;
    // Before the containers are replaced, so the new server has the token the supervisor reports with (an install older than this feature has none).
    ensureToken(paths);
    // The installer of the code just pulled: it keeps the .env files, stamps the version, rebuilds, restarts and waits.
    log("Running the installer");
    step({ name: "installer", state: "start" });
    const script = await deps.exec(["bash", join(dir, "install.sh")], {
      cwd: dir,
      env: { ZETTA_DIR: dir, ZETTA_INSTALL_FROM_CLI: "1" },
      onLine: log,
    });
    if (script.code !== 0) {
      step({ name: "installer", state: "failed" });
      return {
        outcome: "failed",
        to,
        reason: {
          code: "INSTALLER",
          text: `The installer ended with status ${script.code}. The end of the log says which part failed.`,
        },
      };
    }
    step({ name: "installer", state: "done" });
    return { outcome: "done", to };
  });
}
