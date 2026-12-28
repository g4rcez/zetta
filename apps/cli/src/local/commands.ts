// `zetta start`, `stop`, `status` and `update` for the Zetta that install.sh put on this computer, and the updater they keep running: a service
// of the computer (systemd, launchd) so it survives a reboot, or a detached process where there is no service manager.
import { InfraError } from "@zetta/infra";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { compareCommits } from "@zetta/core/update-check";
import { embedded } from "@zetta/infra";
import { composeHost } from "./compose-host";
import type { Exec } from "./exec";
import { buildStamp, requireLocalInstall, type FindOptions, type LocalInstall } from "./install";
import {
  registerService,
  SERVICE_MARK,
  serviceOf,
  serviceRegistered,
  serviceRunning,
  startService,
  stopService,
  type ServiceEnv,
} from "./service";
import {
  findSnapshot,
  listSnapshots,
  restoreSnapshot,
  sizeLabel,
  whenLabel,
  type SnapshotEntry,
} from "./snapshot";
import { alive, readPid, releasePid, runningPid, writePid } from "./state";
import { createSupervisor } from "./supervisor";
import { ensureToken, readToken } from "./token";
import { headOf, pullBlocker, remoteHeadOf, runUpdate } from "./update";

export type Say = (line: string) => void;
export type LocalDeps = FindOptions & { say: Say; service?: ServiceEnv };

/** Where the service manager looks for this computer's files: the home the deps name (tests), else the real one. */
const serviceEnv = (deps: LocalDeps): ServiceEnv => ({
  ...(deps.home ? { home: deps.home } : {}),
  ...deps.service,
});

export type StartOptions = {
  /** `build`: `compose up -d --build`, what the installer does after it pulled new code. */
  images: "reuse" | "build";
  /** `keep`: the updater that runs the installer is still running and takes the new program by itself; do not touch it. */
  updater: "start" | "keep";
};

/** How this program runs itself again: the compiled one install.sh built, else whatever started this one. */
export function programFor(install: LocalInstall): string[] {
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
 * Puts the updater where the computer keeps it: a registered service that starts at boot and runs now. Where that is not possible it is
 * a detached process, which a reboot ends; the answer says so. With `keep` the updater that is running is not touched: it is the one that
 * runs the installer which calls this, and it takes the new program by itself when the installer ends.
 */
async function bringUpUpdater(
  install: LocalInstall,
  deps: LocalDeps,
  exec: Exec,
  mode: StartOptions["updater"],
) {
  const env = serviceEnv(deps);
  const registered = await registerService(install, programFor(install), exec, env);
  if (registered.note) deps.say(registered.note);
  if (registered.state === "done") {
    if (mode === "keep") return;
    // A detached updater of an earlier start would fight the service for the pid file; the service's own process is left alone.
    if ((await serviceRunning(install, exec, env)) !== true) stopSupervisor(install);
    const started = await startService(install, exec, env);
    if (started.state === "done") {
      deps.say("The program that updates it from the app is on, and starts again after a reboot.");
      return;
    }
    deps.say(started.note);
  }
  if (mode === "keep") return;
  const { pid, started } = launchSupervisor(install);
  deps.say(
    started
      ? `The program that updates it from the app is on (pid ${pid}), until the computer restarts. Run zetta start again after that.`
      : `The program that updates it from the app was already on (pid ${pid}).`,
  );
}

/** `zetta start`: the containers, then the updater. */
export async function start(deps: LocalDeps, exec: Exec, options: StartOptions): Promise<number> {
  const install = await requireLocalInstall({ ...deps, exec });
  const { created } = ensureToken(install.paths);
  if (created) deps.say("Wrote the token the app uses to update this server (.env)");
  deps.say(
    options.images === "build" ? "Building and starting the containers" : "Starting the containers",
  );
  const up = await exec(
    [install.runtime, "compose", "up", "-d", ...(options.images === "build" ? ["--build"] : [])],
    { cwd: install.dir, env: await buildStamp(install.dir, exec), onLine: deps.say },
  );
  if (up.code !== 0)
    throw new InfraError("The containers did not start. The output above says why.");
  if (!(await waitReady(install, deps.say)))
    throw new InfraError(
      `The containers started, but Zetta did not answer. Look: cd "${install.dir}" && ${install.runtime} compose logs --tail 60 server`,
    );
  await bringUpUpdater(install, deps, exec, options.updater);
  deps.say("Zetta is running.");
  return 0;
}

export async function stop(deps: LocalDeps, exec: Exec): Promise<number> {
  const install = await requireLocalInstall({ ...deps, exec });
  // The service first: its manager would start the updater again the moment it is stopped, and again at the next boot.
  const forgot = await stopService(install, exec, serviceEnv(deps));
  if (stopSupervisor(install) || forgot)
    deps.say("Stopped the program that updates Zetta from the app.");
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
  const unit = serviceOf(install, serviceEnv(deps));
  deps.say(
    `Reboot      ${serviceRegistered(install, serviceEnv(deps)) ? `the updater starts again (${unit?.kind})` : "the updater does not start again by itself. Run: zetta start"}`,
  );
  const [latest] = listSnapshots(install.paths);
  deps.say(
    latest
      ? `Last snapshot: ${whenLabel(latest)} (${sizeLabel(latest.bytes)}), before ${latest.commit ? latest.commit.slice(0, 12) : "an unknown commit"}`
      : "Last snapshot: none",
  );
  deps.say("");
  await exec([install.runtime, "compose", "ps"], { cwd: install.dir, onLine: deps.say });
  return 0;
}

/** `zetta update [--check]` on this computer: the same method as the button in the app, in the foreground. */
export async function updateHere(deps: LocalDeps, exec: Exec, checkOnly: boolean): Promise<number> {
  const install = await requireLocalInstall({ ...deps, exec });
  if (checkOnly) {
    const blocked = await pullBlocker(install.dir, exec);
    if (blocked) throw new InfraError(blocked);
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
  const env = serviceEnv(deps);
  if (serviceRegistered(install, env)) {
    const again = await startService(install, exec, env, "restart");
    if (again.state === "done") {
      deps.say("Zetta is updated, and the updater is on again.");
      return 0;
    }
    deps.say(again.note);
  }
  stopSupervisor(install);
  const { pid } = launchSupervisor(install);
  deps.say(`Zetta is updated, and the updater is on again (pid ${pid}).`);
  return 0;
}

const describeSnapshot = (entry: SnapshotEntry) =>
  [
    entry.name,
    whenLabel(entry),
    sizeLabel(entry.bytes),
    `before ${entry.commit ? entry.commit.slice(0, 12) : "an unknown commit"}`,
    ...(entry.migrations === null ? [] : [`${entry.migrations} migrations`]),
  ].join("  ");

/**
 * `zetta restore [--last | <file>] [--yes]`. With no argument it lists the snapshots and restores nothing. Without `--yes` it says what it would
 * do and exits 2, having changed nothing: a restore replaces the database and writes made after the snapshot are lost.
 */
export async function restore(deps: LocalDeps, exec: Exec, args: string[]): Promise<number> {
  const install = await requireLocalInstall({ ...deps, exec });
  const named = args.find((arg) => !arg.startsWith("--"));
  const which = args.includes("--last") ? "last" : named;
  const all = listSnapshots(install.paths);
  if (!which) {
    if (all.length === 0) {
      deps.say("There are no snapshots yet. One is taken before every zetta update.");
      return 0;
    }
    deps.say("Snapshots, newest first (kept: the last 3, in .zetta/backups):");
    for (const entry of all) deps.say(`  ${describeSnapshot(entry)}`);
    deps.say("Restore the newest with: zetta restore --last --yes");
    return 0;
  }
  const entry = findSnapshot(install.paths, which);
  if (!args.includes("--yes")) {
    if (!entry) {
      deps.say(
        which === "last"
          ? "There are no snapshots to restore. Run: zetta restore"
          : `No snapshot is named ${which}. Run: zetta restore, to see the list.`,
      );
      return 1;
    }
    deps.say(`This would restore ${describeSnapshot(entry)}:`);
    deps.say("  1. stop the server and web containers (the database keeps running)");
    deps.say(
      "  2. replace the database with the snapshot: anything written after the snapshot is lost",
    );
    deps.say(
      `  3. check out the code that ran then (${entry.commit ? entry.commit.slice(0, 12) : "unknown"}); the installer is not run`,
    );
    deps.say("Nothing was changed. To do it, run the same command with --yes.");
    return 2;
  }
  const done = await restoreSnapshot(install, which, { exec, say: deps.say });
  return done.outcome === "done" ? 0 : 1;
}

/** Brings the containers up when the computer has just started: the engine may take a while, and a stopped install never gets here. */
async function ensureContainers(install: LocalInstall, exec: Exec, log: Say) {
  const up = await exec([install.runtime, "compose", "up", "-d"], {
    cwd: install.dir,
    env: await buildStamp(install.dir, exec),
    onLine: log,
  });
  if (up.code !== 0) log("The containers did not start; the updater goes on.");
}

/**
 * `zetta supervise` (started by the service or by `zetta start`; not for people): the loop of ./supervisor.ts. Never returns until it is
 * told to stop. Under a service it exits after an update, and the manager starts the new program; without one it starts it itself.
 */
export async function supervise(deps: LocalDeps, exec: Exec): Promise<number> {
  const install = await requireLocalInstall({ ...deps, exec });
  const env = serviceEnv(deps);
  const managed = process.env[SERVICE_MARK] === "1";
  const other = readPid(install.paths.pid);
  if (other !== undefined && other !== process.pid && alive(other)) return 0;
  // A detached updater (an earlier `zetta start`, or the one an old program relaunched) gives way to the registered service.
  if (
    !managed &&
    serviceRegistered(install, env) &&
    (await startService(install, exec, env)).state === "done"
  )
    return 0;
  writePid(install.paths.pid, process.pid);
  const token = readToken(install.paths);
  if (!token) throw new InfraError("There is no launcher token in .env. Run: zetta start");
  const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
  const done = () => {
    supervisor.stop();
    releasePid(install.paths.pid, process.pid);
  };
  const supervisor = createSupervisor({
    host: composeHost(install, token, exec),
    log,
    onUpdated: () => {
      // The update may have brought a newer program: free the pid and leave. A service manager starts the new one; else this does.
      done();
      if (!managed) launchSupervisor(install);
      process.exit(0);
    },
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      done();
      process.exit(0);
    });
  log(`Supervisor on (pid ${process.pid}), reporting to ${install.apiUrl}`);
  if (managed) void ensureContainers(install, exec, log);
  supervisor.start();
  await new Promise<never>(() => {});
  return 0;
}

/** `zetta service remove`: the updater is no longer a service, and no longer runs. The containers are left as they are. */
export async function removeService(deps: LocalDeps, exec: Exec): Promise<number> {
  const install = await requireLocalInstall({ ...deps, exec });
  const had = await stopService(install, exec, serviceEnv(deps));
  const ran = stopSupervisor(install);
  deps.say(
    had || ran
      ? "The updater is stopped and will not start again. Zetta itself keeps running. Run zetta start to bring it back."
      : "There was no updater service to remove.",
  );
  return 0;
}
