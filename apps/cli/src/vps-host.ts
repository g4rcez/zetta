// A server that bootstrap prepared, as the supervisor and `zetta update` see it. The updater there is a systemd unit (templates/app.ts in
// packages/infra) that runs `zetta supervise --vps`: it reports to Zetta on the same machine and, when the Update button asks, builds the newest
// code on this server and installs it the way `zetta update --env` does over SSH.
import { compareCommits, type LauncherResult } from "@zetta/core/update-check";
import {
  InfraError,
  latestHead,
  previewUpdate,
  readLauncherToken,
  restartUpdater,
  SERVER_PATHS,
  serverHead,
  statusServer,
  updateServer,
} from "@zetta/infra";
import { join } from "node:path";
import {
  recordUpdate,
  recoverInterrupted,
  type RecordDeps,
  type UpdateFiles,
} from "./local/record";
import { readLast } from "./local/state";
import { createSupervisor, type SupervisedHost } from "./local/supervisor";

type Say = (line: string) => void;

export const serverFiles = (state: string = SERVER_PATHS.updater): UpdateFiles => ({
  state,
  lock: join(state, "update.lock"),
  last: join(state, "last-update.json"),
  log: join(state, "updater.log"),
});

/** The update, recorded like the Docker one: one at a time, a log, and how it ended in a file. Never throws. */
export async function runServerUpdate(
  say: Say,
  deps: RecordDeps = {},
  files: UpdateFiles = serverFiles(),
  /** The file bootstrap wrote; a test names another, so it never touches the machine it runs on. */
  environmentFile?: string,
  /** The update itself; a test gives another, so no server is needed. */
  run: typeof updateServer = updateServer,
): Promise<LauncherResult> {
  const where = environmentFile ? { environmentFile } : {};
  const from = (await serverHead({ say: () => {}, ...where })) ?? "";
  return recordUpdate(files, from, { ...deps, say: deps.say ?? say }, async (log, step) => {
    const done = await run({ say: log, onStep: step, ...where });
    return {
      outcome: done.outcome,
      to: done.to,
      ...(done.reason ? { reason: done.reason } : {}),
    };
  });
}

export function serverHost(
  token: string,
  say: Say,
  files: UpdateFiles = serverFiles(),
  /** The file bootstrap wrote; a test names another, so it never updates the machine it runs on. */
  environmentFile?: string,
): SupervisedHost {
  return {
    apiUrl: `http://127.0.0.1:${SERVER_PATHS.port}`,
    token,
    head: () => serverHead({ say: () => {} }),
    remoteHead: () => latestHead(),
    preview: () => previewUpdate({ say: () => {} }),
    update: (onProgress) =>
      runServerUpdate(say, onProgress ? { onProgress } : {}, files, environmentFile),
    readLast: () => readLast(files.last),
    recover: async () => recoverInterrupted(files, (await serverHead({ say: () => {} })) ?? ""),
  };
}

/** `zetta supervise --vps` (started by the systemd unit; not for people). Exits after an update, and systemd starts the new program. */
export async function superviseServer(say: Say): Promise<number> {
  const token = await readLauncherToken({ say });
  if (!token)
    throw new InfraError(
      "There is no launcher token in /etc/zetta/secrets.env. Run bootstrap from your computer, then deploy.",
    );
  const log: Say = (line) => console.log(`${new Date().toISOString()} ${line}`);
  const supervisor = createSupervisor({
    host: serverHost(token, log),
    log,
    onUpdated: () => {
      supervisor.stop();
      process.exit(0);
    },
  });
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      supervisor.stop();
      process.exit(0);
    });
  log(`Supervisor on (pid ${process.pid}), reporting to Zetta on this server`);
  supervisor.start();
  await new Promise<never>(() => {});
  return 0;
}

/** `zetta update [--check]` typed on the server itself: the same method as the button in the app, in the foreground. */
export async function updateOnServer(say: Say, checkOnly: boolean): Promise<number> {
  if (checkOnly) {
    const [head, remote] = await Promise.all([serverHead({ say }), latestHead()]);
    const verdict = compareCommits(head, remote);
    if (!verdict) throw new InfraError("Could not compare with GitHub. Are you online?");
    say(
      verdict === "current"
        ? `Up to date (${head!.slice(0, 12)}).`
        : `A newer version exists: ${head!.slice(0, 12)} -> ${remote!.slice(0, 12)}. Run: zetta update`,
    );
    return 0;
  }
  const result = await runServerUpdate(say);
  if (result.outcome === "failed") {
    if (result.reason) say(`The update did not finish: ${result.reason.text}`);
    say(`The whole output is in ${result.logFile}`);
    return 1;
  }
  if (result.outcome === "unchanged") {
    say("Zetta is already up to date.");
    return 0;
  }
  // This program and the updater that runs are the old ones; the unit starts the new one.
  await restartUpdater({ say });
  say("Zetta is updated.");
  return 0;
}

/** `zetta status` typed on the server itself. */
export async function statusOnServer(say: Say): Promise<number> {
  await statusServer({ say });
  return 0;
}
