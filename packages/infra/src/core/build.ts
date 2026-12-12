// The local half of a deploy. The server has one core, so a release is built here: from a commit, in a clean folder, so work that is
// not committed and local `.env` files never ship. What is uploaded is the server as one program, the built web app, and the list of
// the few packages that have a native part, and the `zetta` program of the same commit, which the server runs to update itself.
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { UpdateRefused } from "./errors";

/** The longest one command of a build may run (the install, the web build, a compile). A stuck one would hold the update, and its lock, forever. */
export const BUILD_STEP_TIMEOUT_MS = 45 * 60_000;

const limitLabel = (ms: number) =>
  ms >= 60_000
    ? `${Math.round(ms / 60_000)} minutes`
    : ms >= 1000
      ? `${Math.round(ms / 1000)} seconds`
      : `${ms} ms`;

/** How many of the last lines of a failed command's output go into its error. */
export const FAILED_OUTPUT_LINES = 15;

/** Forwards a stream to `out` as it comes and keeps its last lines (whole lines) in `keep`. */
async function forward(
  stream: ReadableStream<Uint8Array>,
  out: { write(chunk: Uint8Array): unknown },
  keep: string[],
) {
  const decoder = new TextDecoder();
  let partial = "";
  const add = (line: string) => {
    if (line.trim() === "") return;
    keep.push(line);
    if (keep.length > FAILED_OUTPUT_LINES) keep.shift();
  };
  try {
    for await (const chunk of stream) {
      out.write(chunk);
      const lines = (partial + decoder.decode(chunk, { stream: true })).split(/\r\n|\r|\n/);
      partial = lines.pop() ?? "";
      lines.forEach(add);
    }
  } catch {
    // The output is a convenience; the command's end is what counts.
  }
  add(partial);
}

/**
 * Runs one command of a build with its output on this program's, and fails when it ends badly or does not end in `timeoutMs`: it is
 * killed, and the refusal says which command. `env` is the whole environment of the command; without it the command inherits this one.
 * Everything the command prints still goes to this program's output (the updater's log); its last lines are also kept, and a failure
 * carries them after `Failed: <command>`, so the result of an update says why.
 */
export async function runCommand(
  command: string[],
  cwd: string,
  env?: Record<string, string>,
  timeoutMs: number = BUILD_STEP_TIMEOUT_MS,
): Promise<void> {
  const child = Bun.spawn(command, {
    cwd,
    ...(env ? { env } : {}),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const kept: string[] = [];
  const reading = Promise.all([
    forward(child.stdout, process.stdout, kept),
    forward(child.stderr, process.stderr, kept),
  ]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), timeoutMs);
  });
  const status = await Promise.race([child.exited, late]).finally(() => clearTimeout(timer));
  if (status === "late") {
    child.kill("SIGKILL");
    throw new UpdateRefused(
      "BUILD_TIMEOUT",
      `A build step did not finish in ${limitLabel(timeoutMs)} and was stopped: ${command.slice(0, 2).join(" ")}`,
    );
  }
  await reading;
  if (status !== 0) throw new Error([`Failed: ${command.join(" ")}`, ...kept].join("\n"));
}

/** The files of a release, by name. The steps on the server read the same names. */
export const RELEASE_FILES = {
  server: "zetta-server",
  cli: "zetta",
  web: "web",
  modules: "package.json",
  version: "release.env",
} as const;

/** The name Bun gives the system of a Linux server, from what `uname -m` prints there. */
export function compileTarget(machine: string) {
  const name = machine.trim();
  if (name === "x86_64") return "bun-linux-x64";
  if (name === "aarch64" || name === "arm64") return "bun-linux-arm64";
  throw new Error(`Zetta is not built for a "${name}" server: it needs x86_64 or aarch64.`);
}

export type Commit = { id: string; date: string };

export async function output(command: string[], cwd: string): Promise<string> {
  const child = Bun.spawn(command, { cwd, stdin: "ignore", stdout: "pipe", stderr: "inherit" });
  const text = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error(`Failed: ${command.join(" ")}`);
  return text.trim();
}

export async function resolveCommit(root: string, ref: string): Promise<Commit> {
  if (ref.startsWith("-")) throw new Error(`"${ref}" is not a git ref.`);
  const id = await output(["git", "rev-parse", "--verify", `${ref}^{commit}`], root);
  const date = await output(["git", "show", "--no-patch", "--format=%cI", id], root);
  return { id, date };
}

/**
 * The tracked files whose work is not committed (modified, deleted or staged). Untracked files do not count: a release is an archive of
 * a commit, and a file git does not know was never going to be in it by accident.
 */
export async function uncommittedFiles(root: string): Promise<string[]> {
  // Not `output`: it trims, and the first line of this report begins with a space that says which side changed.
  const child = Bun.spawn(["git", "status", "--porcelain", "--untracked-files=no"], {
    cwd: root,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  const text = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error("Failed: git status");
  return text
    .split("\n")
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3));
}

export const hasUncommittedWork = async (root: string) => (await uncommittedFiles(root)).length > 0;

/** Where the code of a release came from, written into `release.env` so the server can say why an update would go back. */
export type BuildOrigin = { source: "github" | "clone" | "other"; ref: string };

/** The ref as `release.env` holds it: the characters of a branch, a tag or a commit, or `unknown`. */
export const originRef = (ref: string) => (/^[A-Za-z0-9._/-]{1,100}$/.test(ref) ? ref : "unknown");

/** The content of `release.env`, read by the unit (`EnvironmentFile`) and by the updater (`parseRunning`). */
export function releaseEnv(commit: Commit, origin: BuildOrigin) {
  return `ZETTA_BUILD_COMMIT=${commit.id.slice(0, 7)}\nZETTA_BUILD_DATE=${commit.date}\nZETTA_INSTALL_KIND=vps\nZETTA_BUILD_SOURCE=${origin.source}\nZETTA_BUILD_REF=${originRef(origin.ref)}\n`;
}

export function releaseName(now: Date, commit: string) {
  const stamp = now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15);
  return `${stamp}Z-${commit.slice(0, 12)}`;
}

/** The shell's environment without anything of this machine's Zetta, so only the values given here reach the build. */
export function buildEnvironment(
  extra: Record<string, string>,
  from: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const own = /^(ZETTA_|DEPLOY_|VITE_|_{0,2}VARLOCK)|^(DATABASE_URL|BETTER_AUTH_SECRET|NODE_ENV)$/;
  const kept = Object.entries(from).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !own.test(entry[0]),
  );
  return { ...Object.fromEntries(kept), ...extra };
}

/**
 * The command that compiles a program of the repository: the script of its `compile` entry, run by `bun` itself. `bun run compile` is
 * not used because Bun puts the links it keeps in `<tmp>/bun-node-<revision>` first on the PATH of a package script and reuses a folder
 * that is already there: one that a compiled `zetta` made on the same server holds a `bun` that is `zetta`, and the script would
 * compile the program as a copy of it, which crashes at start.
 */
export const compileCommand = (bun: string, args: string[]): string[] => [
  bun,
  "scripts/compile.ts",
  ...args,
];

export async function buildRelease(options: {
  root: string;
  commit: Commit;
  /** Where the code came from: `release.env` says so. */
  origin: BuildOrigin;
  serverUrl: string;
  /** From `compileTarget`. */
  target: string;
  /** Where the build folder is made; the system's temporary folder when not given. A server builds on its disk, not in memory. */
  workRoot?: string | undefined;
  /** What one command of the build may take; `BUILD_STEP_TIMEOUT_MS` when not given. */
  timeoutMs?: number;
  /**
   * The Bun that runs the build. Without it the build runs with this program (the compiled binary acts as Bun). A server gives the Bun that
   * bootstrap installed: a program that `bun build --compile` makes for the system it runs on is a copy of the program that runs it, and
   * a copy of the compiled `zetta` crashes at start (Bun 1.3.14, linux arm64), so the updater could never install what it built.
   */
  bun?: string | undefined;
}) {
  const bun = options.bun ?? process.execPath;
  const folder = mkdtempSync(join(options.workRoot ?? tmpdir(), "zetta-release-"));
  const source = join(folder, "source");
  const remove = () => rmSync(folder, { recursive: true, force: true });
  // The build runs with the Bun that runs this program unless `bun` names another. Inside the compiled binary that is the binary itself,
  // which acts as Bun when BUN_BE_BUN is set; the link gives the package scripts a `bun` to call, so no Bun has to be installed on
  // this computer.
  const tools = join(folder, "bin");
  const run = async (command: string[], cwd: string, extra: Record<string, string> = {}) => {
    const env = buildEnvironment({ ...extra, BUN_BE_BUN: "1" });
    env.PATH = [tools, env.PATH].filter(Boolean).join(delimiter);
    await runCommand(command, cwd, env, options.timeoutMs);
  };
  try {
    mkdirSync(tools);
    symlinkSync(bun, join(tools, "bun"));
    const archive = join(folder, "source.tar");
    await run(["git", "archive", "--format=tar", "-o", archive, options.commit.id], options.root);
    await run(["mkdir", source], folder);
    await run(["tar", "-xf", archive, "-C", source], folder);
    await run([bun, "install", "--frozen-lockfile"], source);
    const production = { NODE_ENV: "production", ZETTA_SERVER_URL: options.serverUrl };
    await run([bun, "run", "build"], join(source, "apps/web"), production);
    const release = join(folder, "release");
    mkdirSync(release);
    const server = join(release, RELEASE_FILES.server);
    await run(
      compileCommand(bun, ["--slim", "--target", options.target, "--outfile", server]),
      join(source, "apps/server"),
      production,
    );
    renameSync(`${server}.modules.json`, join(release, RELEASE_FILES.modules));
    // The program that updates this server from its own app: the same commit, for the same system.
    await run(
      compileCommand(bun, [
        "--target",
        options.target,
        "--outfile",
        join(release, RELEASE_FILES.cli),
        "--commit",
        options.commit.id,
      ]),
      join(source, "apps/cli"),
      production,
    );
    // The program holds its source maps; the copies the build leaves beside it are not uploaded.
    for (const name of readdirSync(release)) if (name.endsWith(".map")) rmSync(join(release, name));
    cpSync(join(source, "apps/web/dist"), join(release, RELEASE_FILES.web), { recursive: true });
    // Read by the unit: the server has no .git, so this is how it knows which version it is.
    writeFileSync(join(release, RELEASE_FILES.version), releaseEnv(options.commit, options.origin));
    return { source: release, remove };
  } catch (error) {
    remove();
    throw error;
  }
}
