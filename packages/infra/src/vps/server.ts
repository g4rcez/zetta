// A server that updates itself. The updater (a systemd unit of the admin user, see templates/app.ts) and `zetta update` typed on the server
// run the same commands the CLI runs over SSH, with this computer as the server: the environment bootstrap left in a file, a local
// connection instead of SSH, and the build in a folder on the server's disk.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

import { InfraError, type RefusalCode, UpdateRefused } from "../core/errors";
import { createLocalRemote } from "../core/local";
import { PUBLIC_REPOSITORY, remoteCommit, remoteHead } from "../core/source";
import type { Workspace } from "../core/workspace";
import { resolveVersions } from "../core/workspace";
import * as commands from "./commands";
import { type Environment, parseEnvironment } from "./environment";
import { APP_PORT, PATHS } from "./layout";
import { describeUpdatePreview, planUpdate, type UpdatePreview } from "./preview";
import { updaterRestartStep } from "./steps/release";

/** Where things are on a server, for the program that runs there. */
export const SERVER_PATHS = {
  environment: PATHS.environment,
  updater: PATHS.updater,
  secrets: PATHS.secretsEnv,
  port: APP_PORT,
} as const;

/** True on a server that bootstrap prepared. This is how `zetta update` knows it is on the server and not on somebody's computer. */
export const onServer = (file: string = PATHS.environment) => existsSync(file);

export function readServerEnvironment(file: string = PATHS.environment): Environment {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new InfraError(`${file} is not here: this is not a server that bootstrap prepared.`);
  }
  let found: Record<string, unknown>;
  try {
    found = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new InfraError(`${file} is not readable. Run bootstrap again from your computer.`);
  }
  const { name = "production", ...rest } = found;
  return parseEnvironment(
    String(name),
    () => rest as ReturnType<Parameters<typeof parseEnvironment>[1]>,
    {},
    file,
  );
}

const standalone: Workspace = { mode: "standalone", values: "", valuesLabel: "" };

export type ServerOptions = {
  say: (line: string) => void;
  /** The file bootstrap wrote; a test gives its own. */
  environmentFile?: string;
  /** Where the build is made; the updater's folder on the server's disk by default. */
  workRoot?: string;
  /** Told when a step of the update starts and ends (see `StepEvent`). */
  onStep?: (event: commands.StepEvent) => void;
};

function serverContext(options: ServerOptions): commands.Context {
  const environment = readServerEnvironment(options.environmentFile);
  const user = userInfo().username;
  // The releases belong to the admin user, and so does everything an update makes; another account would leave files it cannot replace.
  if (user !== environment.ssh.user)
    throw new InfraError(
      `This runs as ${environment.ssh.user} on this server, and you are ${user}. Run: sudo -u ${environment.ssh.user} -H zetta update`,
    );
  const workRoot = options.workRoot ?? PATHS.updaterBuild;
  mkdirSync(workRoot, { recursive: true });
  const remote = createLocalRemote(user);
  return {
    environment,
    versions: resolveVersions(standalone),
    connect: () => remote,
    mode: "apply",
    say: options.say,
    program: "zetta",
    workspace: standalone,
    builder: "server",
    workRoot,
  };
}

/** A build folder younger than this may belong to an update that is still running; older ones are what a killed update left. */
const STALE_BUILD_MS = 10 * 60_000;

/**
 * Deletes the `zetta-release-*` and `zetta-source-*` folders of `workRoot` that a killed update left behind (older than ten minutes).
 * The one-update lock guarantees no other update of this server runs. A link is removed as a link and never followed; nothing outside
 * `workRoot` is touched; errors are ignored. Returns how many it removed.
 */
export function removeStaleBuildFolders(workRoot: string, now: number = Date.now()): number {
  let removed = 0;
  try {
    for (const name of readdirSync(workRoot)) {
      if (!name.startsWith("zetta-release-") && !name.startsWith("zetta-source-")) continue;
      try {
        const path = join(workRoot, name);
        const info = lstatSync(path);
        if (now - info.mtimeMs < STALE_BUILD_MS) continue;
        rmSync(path, { recursive: true, force: true });
        removed += 1;
      } catch {
        // One entry that cannot go does not stop the others.
      }
    }
  } catch {
    // No work folder, nothing to clean.
  }
  return removed;
}

/** The release the server runs: its commit, its date and where its code came from, or nothing before the first deploy. */
async function runningRelease(context: commands.Context): Promise<commands.Running | undefined> {
  const remote = context.connect(context.environment.ssh.user);
  return commands.parseRunning(await remote.capture(commands.RUNNING_RELEASE));
}

/** The commit the server runs, as the release folder names it (twelve characters), or nothing before the first deploy. */
async function runningCommit(context: commands.Context): Promise<string | undefined> {
  return (await runningRelease(context))?.commit;
}

/** The commit the server runs, or null before the first deploy or when it cannot be read. */
export async function serverHead(options: ServerOptions): Promise<string | null> {
  try {
    return (await runningCommit(serverContext(options))) ?? null;
  } catch {
    return null;
  }
}

/** The newest commit of the branch updates follow, or null when GitHub cannot be reached. */
export async function latestHead(): Promise<string | null> {
  try {
    return (await remoteHead(PUBLIC_REPOSITORY, "main")) ?? null;
  } catch {
    return null;
  }
}

/** What `previewUpdate` reads from the outside; a test gives its own so nothing touches the machine or the network. */
export type PreviewDeps = {
  /** The repository and the branch updates follow. */
  url?: string;
  ref?: string;
  /** The release that runs, instead of reading it from this server. */
  running?: () => Promise<commands.Running | undefined>;
  commit?: typeof remoteCommit;
};

/**
 * What pressing "Update now" would do, worked out ahead of time with the rule `update()` itself uses (./preview.ts). The newest commit
 * is asked for first, which costs nothing; its date is fetched (the commit alone) only when it is not the commit that runs. Never
 * throws: offline, or anything unreadable, is null.
 */
export async function previewUpdate(
  options: ServerOptions,
  deps: PreviewDeps = {},
): Promise<UpdatePreview | null> {
  try {
    const { url = PUBLIC_REPOSITORY, ref = "main", commit = remoteCommit } = deps;
    const context = deps.running ? undefined : serverContext(options);
    const running = await (deps.running ? deps.running() : runningRelease(context!));
    const head = await remoteHead(url, ref);
    if (!head) return null;
    if (running && head.startsWith(running.commit))
      return planUpdate(running, { commit: head, date: undefined });
    const newest = await commit(url, ref, { workRoot: options.workRoot ?? context?.workRoot });
    return planUpdate(running, { commit: newest.id, date: newest.date });
  } catch {
    return null;
  }
}

/** Why an update ended as it did, when it did not install anything: a code from `UpdateReasonCode` (@zetta/core/update-check) and a sentence. */
export type ServerUpdateReason = { code: RefusalCode | "UP_TO_DATE" | "UNKNOWN"; text: string };

export type ServerUpdate = {
  outcome: "done" | "failed" | "unchanged";
  from: string;
  to: string;
  reason?: ServerUpdateReason;
};

/**
 * Installs the newest published code on this server: build here, back up, migrate, switch, and back to the old release when the new one
 * does not answer. Nothing but a result comes out: a failure is said through `say` and returned as `failed`, with the reason.
 */
export async function updateServer(options: ServerOptions): Promise<ServerUpdate> {
  let context: commands.Context;
  try {
    context = serverContext(options);
  } catch (error) {
    options.say(`error: ${(error as Error).message}`);
    return {
      outcome: "failed",
      from: "",
      to: "",
      reason: { code: "UNKNOWN", text: (error as Error).message },
    };
  }
  if (options.onStep) context.step = options.onStep;
  const stale = removeStaleBuildFolders(context.workRoot ?? "");
  if (stale > 0)
    options.say(`Removed ${stale} build folders left by an update that did not finish`);
  const from = (await runningCommit(context).catch(() => undefined)) ?? "";
  let verdict: commands.UpdateVerdict;
  try {
    verdict = await commands.update(context, {});
  } catch (error) {
    options.say(`error: ${(error as Error).message}`);
    return {
      outcome: "failed",
      from,
      to: (await runningCommit(context).catch(() => from)) ?? from,
      reason: {
        code: error instanceof UpdateRefused ? error.code : "UNKNOWN",
        text: (error as Error).message,
      },
    };
  }
  const to = (await runningCommit(context).catch(() => from)) ?? from;
  if (verdict === "unchanged")
    return {
      outcome: "unchanged",
      from,
      to,
      reason: { code: "UP_TO_DATE", text: "This server already runs the newest version." },
    };
  return { outcome: "done", from, to };
}

/** The token the updater reports to Zetta with. It sits in a file only root reads, so it is asked for through sudo, as the steps are. */
export async function readLauncherToken(options: ServerOptions): Promise<string | undefined> {
  const context = serverContext(options);
  const remote = context.connect(context.environment.ssh.user);
  try {
    const line = await remote.capture(
      `sed -n 's/^ZETTA_LAUNCHER_TOKEN=//p' ${PATHS.secretsEnv}`,
      "root",
    );
    return line.length >= 32 ? line : undefined;
  } catch {
    return undefined;
  }
}

/** After an update typed on the server: the updater that runs is the old program. Not for the updater itself, which would stop its own update. */
export async function restartUpdater(options: ServerOptions): Promise<void> {
  const context = serverContext(options);
  await context.connect(context.environment.ssh.user).run(updaterRestartStep(), "root");
}

/**
 * `zetta status` typed on the server: the same report `zetta status --env` prints over SSH (which ends with how the last update went),
 * and then what an update would do now. The second part is left out when GitHub cannot be reached.
 */
export async function statusServer(options: ServerOptions, deps: PreviewDeps = {}): Promise<void> {
  const context = serverContext(options);
  await commands.status(context);
  const preview = await previewUpdate(options, deps);
  if (!preview) return;
  options.say("\n== Update available?");
  options.say(
    describeUpdatePreview(preview, "zetta infra", { environment: context.environment.name }),
  );
}
