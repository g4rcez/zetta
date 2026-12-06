// `zetta start`, `stop`, `status` and `update` for the Zetta that install.sh put on this computer, and the supervisor they leave running.
import { InfraError } from "@zetta/infra";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { compareCommits } from "@zetta/core/update-check";
import { embedded } from "@zetta/infra";
import type { Exec } from "./exec";
import { buildStamp, requireLocalInstall, type FindOptions, type LocalInstall } from "./install";
import { alive, readPid, releasePid, runningPid, writePid } from "./state";
import { createSupervisor } from "./supervisor";
import { ensureToken, readToken } from "./token";
import { headOf, remoteHeadOf, runUpdate } from "./update";

export type Say = (line: string) => void;
export type LocalDeps = FindOptions & { say: Say };

/** How this program runs itself again: the compiled one install.sh built, else whatever started this one. */
function programFor(install: LocalInstall): string[] {
  if (existsSync(install.paths.bin)) return [install.paths.bin];
  return embedded() ? [process.execPath] : [process.execPath, process.argv[1]!];
}

/** Starts the supervisor detached, with its output in `.zetta/supervisor.log`. Does nothing when one runs already. */
export function launchSupervisor(install: LocalInstall): { pid: number; started: boolean } {
  const running = runningPid(install.paths.pid);
  if (running) return { pid: running, started: false };
  mkdirSync(install.paths.state, { recursive: true });
  const out = openSync(install.paths.log, "a", 0o600);
  const [command, ...args] = programFor(install);
  const child = spawn(command!, [...args, "supervise"], {
    cwd: install.dir,
    detached: true,
    stdio: ["ignore", out, out],
    env: { ...process.env, ZETTA_DIR: install.dir },
  });
  child.unref();
  if (!child.pid)
    throw new InfraError("The supervisor could not start. See .zetta/supervisor.log.");
  return { pid: child.pid, started: true };
}

/** Stops the supervisor when one runs. */
export function stopSupervisor(install: LocalInstall): boolean {
  const pid = runningPid(install.paths.pid);
  if (!pid) return false;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Gone between the check and the signal.
  }
  releasePid(install.paths.pid, pid);
  return true;
}

async function waitReady(install: LocalInstall, say: Say): Promise<boolean> {
  say("Waiting for Zetta to answer");
  for (let attempt = 0; attempt < 90; attempt++) {
    try {
      const res = await fetch(`${install.apiUrl}/api/meta`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return true;
    } catch {
      // Not up yet.
    }
    await new Promise((done) => setTimeout(done, 2000));
  }
  return false;
}

/**
 * `zetta start`: the containers, then the updater. `--updater-only` is for install.sh, which has just started the containers itself.
 */
export async function start(deps: LocalDeps, exec: Exec, updaterOnly = false): Promise<number> {
  const install = await requireLocalInstall({ ...deps, exec });
  const { created } = ensureToken(install.paths);
  if (created) deps.say("Wrote the token the app uses to update this server (.env)");
  if (updaterOnly) {
    const { pid, started } = launchSupervisor(install);
    deps.say(
      started
        ? `The updater the app's Update button uses is on (pid ${pid}).`
        : `The updater was already on (pid ${pid}).`,
    );
    return 0;
  }
  deps.say("Starting the containers");
  const up = await exec([install.runtime, "compose", "up", "-d"], {
    cwd: install.dir,
    env: await buildStamp(install.dir, exec),
    onLine: deps.say,
  });
  if (up.code !== 0)
    throw new InfraError("The containers did not start. The output above says why.");
  if (!(await waitReady(install, deps.say)))
    throw new InfraError(
      `The containers started, but Zetta did not answer. Look: cd "${install.dir}" && ${install.runtime} compose logs --tail 60 server`,
    );
  const { pid, started } = launchSupervisor(install);
  deps.say(
    started
      ? `Zetta is running, and the program that updates it from the app is on (pid ${pid}).`
      : `Zetta is running. The program that updates it from the app was already on (pid ${pid}).`,
  );
  return 0;
}

export async function stop(deps: LocalDeps, exec: Exec): Promise<number> {
  const install = await requireLocalInstall({ ...deps, exec });
  if (stopSupervisor(install)) deps.say("Stopped the program that updates Zetta from the app.");
  const done = await exec([install.runtime, "compose", "stop"], {
    cwd: install.dir,
    onLine: deps.say,
  });
  if (done.code !== 0)
    throw new InfraError("The containers did not stop. The output above says why.");
  deps.say("Zetta is stopped. Your data is kept. Start it again with: zetta start");
  return 0;
}

export async function status(deps: LocalDeps, exec: Exec): Promise<number> {
  const install = await requireLocalInstall({ ...deps, exec });
  const head = await headOf(install.dir, exec);
  const supervisor = runningPid(install.paths.pid);
  deps.say(`Folder      ${install.dir}`);
  deps.say(`Version     ${head ? head.slice(0, 12) : "unknown"}`);
  deps.say(
    `Updater     ${supervisor ? `on (pid ${supervisor})` : "off: the app cannot update this server. Run: zetta start"}`,
  );
  deps.say("");
  await exec([install.runtime, "compose", "ps"], { cwd: install.dir, onLine: deps.say });
  return 0;
}

/** `zetta update [--check]` on this computer: the same method as the button in the app, in the foreground. */
export async function updateHere(deps: LocalDeps, exec: Exec, checkOnly: boolean): Promise<number> {
  const install = await requireLocalInstall({ ...deps, exec });
  if (checkOnly) {
    const [head, remote] = await Promise.all([
      headOf(install.dir, exec),
      remoteHeadOf(install.dir, exec),
    ]);
    const verdict = compareCommits(head, remote);
    if (!verdict) throw new InfraError("Could not compare with GitHub. Are you online?");
    deps.say(
      verdict === "current"
        ? `Up to date (${head!.slice(0, 12)}).`
        : `A newer version exists: ${head!.slice(0, 12)} -> ${remote!.slice(0, 12)}. Run: zetta update`,
    );
    return 0;
  }
  const result = await runUpdate(install, { exec, say: deps.say });
  if (result.outcome === "failed") {
    deps.say(`The update did not finish. The whole output is in ${result.logFile}`);
    return 1;
  }
  // The code and the program may be new: the supervisor that runs now is the old one. Start the new one in its place.
  stopSupervisor(install);
  const { pid } = launchSupervisor(install);
  deps.say(`Zetta is updated, and the updater is on again (pid ${pid}).`);
  return 0;
}

/** `zetta supervise` (started by `zetta start`; not for people): the loop of ./supervisor.ts. Never returns until it is told to stop. */
export async function supervise(deps: LocalDeps, exec: Exec): Promise<number> {
  const install = await requireLocalInstall({ ...deps, exec });
  const other = readPid(install.paths.pid);
  if (other !== undefined && other !== process.pid && alive(other)) return 0;
  writePid(install.paths.pid, process.pid);
  const token = readToken(install.paths);
  if (!token) throw new InfraError("There is no launcher token in .env. Run: zetta start");
  const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
  const done = () => {
    supervisor.stop();
    releasePid(install.paths.pid, process.pid);
  };
  const supervisor = createSupervisor({
    install,
    token,
    exec,
    log,
    onUpdated: () => {
      // The update may have brought a newer program: free the pid, start it, and leave.
      done();
      launchSupervisor(install);
      process.exit(0);
    },
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      done();
      process.exit(0);
    });
  log(`Supervisor on (pid ${process.pid}), reporting to ${install.apiUrl}`);
  supervisor.start();
  await new Promise<never>(() => {});
  return 0;
}
