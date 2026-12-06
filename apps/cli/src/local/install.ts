// Finds the Zetta that install.sh put on this computer, and where the `zetta` program keeps its own files.
import { InfraError } from "@zetta/infra";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { readEnv } from "../env-file";
import type { Exec } from "./exec";

export const RUNTIMES = ["docker", "podman"] as const;
export type Runtime = (typeof RUNTIMES)[number];

/** The files of the `zetta` program, under `.zetta/` in the install folder (git ignores it). */
export function zettaPaths(dir: string) {
  const state = join(dir, ".zetta");
  return {
    state,
    /** The compiled `zetta` program that install.sh built. */
    bin: join(state, "bin", "zetta"),
    /** Written by install.sh: this folder is an installation, not a clone somebody develops in. */
    marker: join(state, "installed"),
    pid: join(state, "supervisor.pid"),
    log: join(state, "supervisor.log"),
    updateLog: join(state, "update.log"),
    lock: join(state, "update.lock"),
    last: join(state, "last-update.json"),
    rootEnv: join(dir, ".env"),
  };
}
export type ZettaPaths = ReturnType<typeof zettaPaths>;

export type LocalInstall = {
  dir: string;
  runtime: Runtime;
  paths: ZettaPaths;
  /** Where the supervisor reaches the server: the raw API port compose binds to this computer. */
  apiUrl: string;
};

export type FindOptions = {
  env?: Record<string, string | undefined>;
  home?: string;
  exec: Exec;
};

/** What `ZETTA_DIR` names, else `~/zetta`: the same default as install.sh. */
export const installDir = (env: Record<string, string | undefined>, home = homedir()) =>
  env.ZETTA_DIR?.trim() || join(home, "zetta");

/** The first of docker and podman that answers, the order install.sh uses. */
export async function findRuntime(exec: Exec): Promise<Runtime | undefined> {
  for (const runtime of RUNTIMES) if ((await exec([runtime, "info"])).code === 0) return runtime;
  return undefined;
}

/**
 * The installation on this computer, or `undefined` when there is none. It is one when the folder is a clone of the repository that holds
 * docker-compose.yml and install.sh wrote its marker; `ZETTA_DIR` set by the person says "this one" and skips the marker. A clone somebody
 * develops in has no marker, so `zetta update` there still reaches the server on a VPS.
 */
export async function findLocalInstall(options: FindOptions): Promise<LocalInstall | undefined> {
  const env = options.env ?? process.env;
  const dir = installDir(env, options.home);
  const paths = zettaPaths(dir);
  if (!existsSync(join(dir, "docker-compose.yml"))) return undefined;
  if (!env.ZETTA_DIR?.trim() && !existsSync(paths.marker)) return undefined;
  const origin = await options.exec(["git", "-C", dir, "remote", "get-url", "origin"]);
  if (origin.code !== 0 || !origin.out.includes("g4rcez/zetta")) return undefined;
  const runtime = await findRuntime(options.exec);
  if (!runtime)
    throw new InfraError(
      "Zetta needs docker or podman, and neither answers. Start one and run this again.",
    );
  const text = existsSync(paths.rootEnv) ? await readFile(paths.rootEnv, "utf8") : "";
  const port = readEnv(text, "ZETTA_API_PORT") || env.ZETTA_API_PORT || "3000";
  return { dir, runtime, paths, apiUrl: `http://127.0.0.1:${port}` };
}

/** Like `findLocalInstall`, for the commands that cannot go on without one. */
export async function requireLocalInstall(options: FindOptions): Promise<LocalInstall> {
  const found = await findLocalInstall(options);
  if (!found)
    throw new InfraError(
      `No Zetta installation found in ${installDir(options.env ?? process.env, options.home)}. Install it with:\n  curl -fsSL https://zettabot.app/install | bash`,
    );
  return found;
}

/** The commit of the checkout and its date, which compose stamps into the server image (docker-compose.yml). */
export async function buildStamp(dir: string, exec: Exec): Promise<Record<string, string>> {
  const commit = await exec(["git", "-C", dir, "rev-parse", "--short", "HEAD"]);
  const date = await exec(["git", "-C", dir, "log", "-1", "--format=%cI"]);
  return {
    ZETTA_BUILD_COMMIT: commit.code === 0 ? commit.out.trim() : "",
    ZETTA_BUILD_DATE: date.code === 0 ? date.out.trim() : "",
  };
}
