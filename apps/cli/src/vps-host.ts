// A server that bootstrap prepared, as the supervisor and `zetta update` see it. The updater there is a systemd unit (templates/app.ts in
// packages/infra) that runs `zetta supervise --vps`: it reports to Zetta on the same machine and, when the Update button asks, builds the newest
// code on this server and installs it the way `zetta update --env` does over SSH.
import type { LauncherResult, UpdateProgress } from "@zetta/core/update-check";
import {
  describeUpdatePreview,
  formatDuration,
  InfraError,
  latestHead,
  previewUpdate,
  readLauncherToken,
  readServerEnvironment,
  restartUpdater,
  SERVER_PATHS,
  serverHead,
  statusServer,
  type UpdatePreview,
  updateServer,
} from "@zetta/infra";
import { join } from "node:path";
import {
  recordExternalChange,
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
    // An update that was killed is recorded first. Then a release that somebody made from their computer: it restarted this updater, and
    // the result on file still ends on the commit before it.
    recover: async () => {
      const head =
        (await serverHead({ say: () => {}, ...(environmentFile ? { environmentFile } : {}) })) ??
        "";
      return recoverInterrupted(files, head) ?? recordExternalChange(files, head);
    },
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
export async function updateOnServer(
  say: Say,
  checkOnly: boolean,
  deps: UpdateOnServerDeps = {},
): Promise<number> {
  const files = deps.files ?? serverFiles();
  // The deploy hint of a refusal names the environment unless it is production, as `zetta status` does.
  const described = { environment: environmentName(deps.environmentFile) };
  const preview = await (deps.preview ?? (() => previewUpdate({ say: () => {} })))();
  if (checkOnly) {
    if (!preview) throw new InfraError("Could not compare with GitHub. Are you online?");
    say(describeUpdatePreview(preview, PROGRAM, described));
    // A refusal is information, not an error.
    if (preview.action === "install") say("Run: zetta update");
    return 0;
  }
  // The rule the button follows: nothing is built when there is nothing to install or the update would go back in time. Without a
  // preview (GitHub cannot be read) the update runs and records why it could not.
  if (preview && preview.action !== "install") {
    say(describeUpdatePreview(preview, PROGRAM, described));
    return preview.action === "none" ? 0 : 1;
  }
  // The time of each step is told as the step ends.
  let told = 0;
  const onProgress = (progress: UpdateProgress | null) => {
    if (!progress) return;
    for (const step of progress.steps.slice(told))
      say(`  ${step.name}: ${step.state} (${formatDuration(step.ms)})`);
    told = progress.steps.length;
  };
  const result = await runServerUpdate(
    say,
    { ...deps.record, onProgress },
    files,
    deps.environmentFile,
    deps.run,
  );
  if (result.outcome === "failed") {
    say(
      `The update did not finish: ${result.reason?.text ?? "no reason was recorded"} (${result.reason?.code ?? "UNKNOWN"}). The whole output is in ${result.logFile}`,
    );
    for (const line of result.logTail.slice(-FAILED_TAIL_LINES)) say(`  ${line}`);
    return 1;
  }
  if (result.outcome === "unchanged") {
    say(result.reason?.text ?? "Zetta is already up to date.");
    return 0;
  }
  // This program and the updater that runs are the old ones; the unit starts the new one.
  await (deps.restart ?? (() => restartUpdater({ say })))();
  const took = formatDuration(Date.parse(result.finishedAt) - Date.parse(result.startedAt));
  say(`Zetta is updated: ${result.from || "?"} -> ${result.to || "?"} (${took}).`);
  return 0;
}

/** The name of this server's environment, or nothing when its file cannot be read (the hint then says nothing about it). */
function environmentName(file?: string): string | undefined {
  try {
    return readServerEnvironment(file).name;
  } catch {
    return undefined;
  }
}

/** The program a person types on their own computer for the commands a refusal points to. */
const PROGRAM = "zetta infra";

/** How many of the last lines of the log a failed update prints. The file has the rest. */
const FAILED_TAIL_LINES = 10;

/** What `updateOnServer` reads and does from the outside; a test gives its own so it never touches the machine or the network. */
export type UpdateOnServerDeps = {
  preview?: () => Promise<UpdatePreview | null>;
  files?: UpdateFiles;
  record?: RecordDeps;
  /** The file bootstrap wrote; a test names another, so it never updates the machine it runs on. */
  environmentFile?: string;
  run?: typeof updateServer;
  restart?: () => Promise<void>;
};

/** `zetta status` typed on the server itself. */
export async function statusOnServer(say: Say): Promise<number> {
  await statusServer({ say });
  return 0;
}
