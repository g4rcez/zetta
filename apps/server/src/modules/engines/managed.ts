import { existsSync, readdirSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { join, sep } from "node:path";
import { Readable } from "node:stream";
import * as zlib from "node:zlib";

import {
  ENGINE_VERSIONS,
  INSTALLABLE_ENGINES,
  type InstallableEngine,
  type InstallPhase,
} from "@zetta/core/engine-install";
import { dataDir } from "@zetta/core/zetta-home";

import { checksumFor, saveStream } from "../download";

/**
 * The engines Zetta downloads for itself when the computer has none: the vendor's own build, at the version this release pins, checked
 * against the SHA-256 the vendor publishes, kept in Zetta's data folder (no root, nothing outside it). A program already on the
 * computer's PATH always wins over the downloaded one.
 *
 *   Claude Code  downloads.claude.ai: `<version>/manifest.json` lists a SHA-256 per platform; `claude.zst` is the same program compressed.
 *   Codex        its GitHub release: `codex-package-<target>.tar.gz` (the program with its helpers) and `codex-package_SHA256SUMS`.
 *   Pi           its GitHub release: `pi-<platform>.tar.gz` (a `pi/` folder: the program and what it reads beside it) and `SHA256SUMS`.
 */
const CLAUDE_RELEASES = "https://downloads.claude.ai/claude-code-releases";
const CODEX_RELEASES = "https://github.com/openai/codex/releases/download";
const PI_RELEASES = "https://github.com/earendil-works/pi/releases/download";

export const ENGINE_BINARY: Record<InstallableEngine, string> = {
  "claude-code": "claude",
  codex: "codex",
  pi: "pi",
};
/** Where the program is inside one version's folder. */
const PROGRAM: Record<InstallableEngine, string> = {
  "claude-code": "claude",
  codex: join("bin", "codex"),
  pi: "pi",
};
const NAMES: Record<InstallableEngine, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  pi: "Pi",
};

export class EngineInstallError extends Error {
  constructor(
    readonly code: "WRONG_PLATFORM" | "UNREACHABLE" | "INTEGRITY" | "INSTALL_FAILED",
    message: string,
  ) {
    super(message);
  }
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
/** Runs a program to the end and says how it exited. */
type Exec = (argv: string[]) => Promise<number>;

const run: Exec = async (argv) => {
  const child = Bun.spawn(argv, {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", DISABLE_AUTOUPDATER: "1" },
  });
  const timer = setTimeout(() => child.kill(), 5 * 60_000);
  const code = await child.exited;
  clearTimeout(timer);
  return code;
};

const defaults = {
  fetch: ((url, init) => fetch(url, init)) as Fetch,
  exec: run,
  which: (name: string): string | null => Bun.which(name),
  binDir: () => dataDir("bin"),
  platform: process.platform as NodeJS.Platform,
  arch: process.arch as string,
  /** Alpine and other musl systems need Claude Code's musl build. */
  musl: () => existsSync("/lib/libc.musl-x86_64.so.1") || existsSync("/lib/libc.musl-aarch64.so.1"),
};
let env = { ...defaults };

/** Tests replace the download, the process runner, the PATH lookup, the folder and the platform. */
export function configureEngineInstall(options: Partial<typeof defaults>) {
  env = { ...env, ...options };
}
export function resetEngineInstall() {
  env = { ...defaults };
  inflight.clear();
  failures.clear();
}

/** The vendor's name for this computer, or undefined when it publishes no build Zetta can use. */
export function enginePlatform(
  engine: InstallableEngine,
  platform: NodeJS.Platform = env.platform,
  arch: string = env.arch,
  musl: boolean = platform === "linux" && env.musl(),
): string | undefined {
  if (arch !== "x64" && arch !== "arm64") return undefined;
  if (platform !== "darwin" && platform !== "linux") return undefined;
  if (engine === "claude-code") return `${platform}-${arch}${musl ? "-musl" : ""}`;
  // Pi's Linux builds are linked to glibc: there is none for Alpine.
  if (engine === "pi") return musl ? undefined : `${platform}-${arch}`;
  const cpu = arch === "arm64" ? "aarch64" : "x86_64";
  // Codex's Linux builds are static (musl) and run on every distribution.
  return `${cpu}-${platform === "darwin" ? "apple-darwin" : "unknown-linux-musl"}`;
}

/** What the person who runs the computer types instead. */
export function manualCommand(engine: InstallableEngine, platform: NodeJS.Platform = env.platform) {
  if (engine === "codex") return `npm install -g @openai/codex@${ENGINE_VERSIONS.codex}`;
  if (engine === "pi")
    return `npm install -g --ignore-scripts @earendil-works/pi-coding-agent@${ENGINE_VERSIONS.pi}`;
  return platform === "win32"
    ? "irm https://claude.ai/install.ps1 | iex"
    : "curl -fsSL https://claude.ai/install.sh | bash";
}

const engineRoot = (engine: InstallableEngine) => join(env.binDir(), "engines", engine);

/** The downloaded program: the pinned version, else an earlier one still there (so an upgrade of Zetta does not stop the bots). */
export function managedExe(binary: string): string | null {
  const engine = INSTALLABLE_ENGINES.find((e) => ENGINE_BINARY[e] === binary);
  if (!engine) return null;
  const root = engineRoot(engine);
  const at = (version: string) => join(root, version, PROGRAM[engine]);
  const pinned = at(ENGINE_VERSIONS[engine]);
  if (existsSync(pinned)) return pinned;
  let versions: string[];
  try {
    versions = readdirSync(root);
  } catch {
    return null;
  }
  const older = versions
    .filter((v) => !v.startsWith("."))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    .find((v) => existsSync(at(v)));
  return older ? at(older) : null;
}

/** How every engine program is found: the computer's own, else the one Zetta downloaded. */
export const resolveEngineExe = (name: string): string | null =>
  env.which(name) ?? managedExe(name);

/** What a downloaded program needs in its environment: Claude Code must not update itself away from the version that was checked. */
export function managedEnv(program: string): Record<string, string> {
  return program.startsWith(`${engineRoot("claude-code")}${sep}`)
    ? { DISABLE_AUTOUPDATER: "1" }
    : {};
}

async function get(url: string, what: string): Promise<Response> {
  const host = new URL(url).host;
  let res: Response;
  try {
    res = await env.fetch(url, { signal: AbortSignal.timeout(30 * 60_000) });
  } catch {
    throw new EngineInstallError(
      "UNREACHABLE",
      `Zetta could not download ${what}. Check that this server can reach ${host}, then try again.`,
    );
  }
  if (!res.ok)
    throw new EngineInstallError(
      "UNREACHABLE",
      `${host} answered HTTP ${res.status} when downloading ${what}. Try again in a moment.`,
    );
  return res;
}
const body = (res: Response) => res.body as unknown as AsyncIterable<Uint8Array>;
const mismatch = (what: string) =>
  new EngineInstallError(
    "INTEGRITY",
    `The downloaded ${what} does not match its published checksum, so it was thrown away. Try again in a moment.`,
  );

/** Puts Claude Code's program in `dir`, from the compressed copy when there is one (a third of the size). */
async function fetchClaude(platform: string, dir: string) {
  const version = ENGINE_VERSIONS["claude-code"];
  const manifest = (await (
    await get(`${CLAUDE_RELEASES}/${version}/manifest.json`, "Claude Code's checksums")
  ).json()) as { platforms?: Record<string, { checksum?: string }> };
  const want = manifest.platforms?.[platform]?.checksum?.toLowerCase();
  if (!want || !/^[0-9a-f]{64}$/.test(want)) throw mismatch("Claude Code");
  const target = join(dir, "claude");
  const base = `${CLAUDE_RELEASES}/${version}/${platform}/claude`;
  const compressed =
    typeof zlib.createZstdDecompress === "function"
      ? await get(`${base}.zst`, "Claude Code").catch(() => undefined)
      : undefined;
  let got: string | undefined;
  if (compressed) {
    const unpack = zlib.createZstdDecompress();
    const packed = Readable.from(body(compressed));
    packed.on("error", (e) => unpack.destroy(e));
    got = await saveStream(packed.pipe(unpack), target).catch(() => undefined);
  }
  // No compressed copy, or it did not unpack to the program the checksum names: take the program as it is.
  if (got !== want) got = await saveStream(body(await get(base, "Claude Code")), target);
  if (got !== want) throw mismatch("Claude Code");
  await chmod(target, 0o755);
}

/** Unpacks Pi's release into `dir`, without the `pi/` folder the archive wraps it in. */
async function fetchPi(platform: string, dir: string, work: string) {
  const release = `${PI_RELEASES}/v${ENGINE_VERSIONS.pi}`;
  const asset = `pi-${platform}.tar.gz`;
  const sums = await (await get(`${release}/SHA256SUMS`, "Pi's checksums")).text();
  const want = checksumFor(sums, asset);
  const archive = join(work, asset);
  const got = await saveStream(body(await get(`${release}/${asset}`, "Pi")), archive);
  if (!want || want !== got) throw mismatch("Pi");
  const unpack = ["tar", "-xzf", archive, "-C", dir, "--strip-components=1"];
  if ((await env.exec(unpack).catch(() => 1)) !== 0)
    throw new EngineInstallError("INSTALL_FAILED", "Pi was downloaded but could not be unpacked.");
}

/** Unpacks Codex's package (the program, and the helpers it looks for next to itself) into `dir`. */
async function fetchCodex(platform: string, dir: string, work: string) {
  const release = `${CODEX_RELEASES}/rust-v${ENGINE_VERSIONS.codex}`;
  const asset = `codex-package-${platform}.tar.gz`;
  const sums = await (await get(`${release}/codex-package_SHA256SUMS`, "Codex's checksums")).text();
  const want = checksumFor(sums, asset);
  const archive = join(work, asset);
  const got = await saveStream(body(await get(`${release}/${asset}`, "Codex")), archive);
  if (!want || want !== got) throw mismatch("Codex");
  if ((await env.exec(["tar", "-xzf", archive, "-C", dir]).catch(() => 1)) !== 0)
    throw new EngineInstallError(
      "INSTALL_FAILED",
      "Codex was downloaded but could not be unpacked.",
    );
}

async function installNow(engine: InstallableEngine) {
  const platform = enginePlatform(engine);
  if (!platform)
    throw new EngineInstallError(
      "WRONG_PLATFORM",
      `Zetta has no ${NAMES[engine]} download for this computer (${env.platform}, ${env.arch}).`,
    );
  const root = engineRoot(engine);
  await mkdir(root, { recursive: true, mode: 0o700 });
  // Left over from an install the server did not live to finish.
  for (const name of await readdir(root))
    if (name.startsWith(".new-")) await rm(join(root, name), { recursive: true, force: true });
  const work = await mkdtemp(join(root, ".new-"));
  try {
    const dir = join(work, "program");
    await mkdir(dir);
    if (engine === "claude-code") await fetchClaude(platform, dir);
    else if (engine === "pi") await fetchPi(platform, dir, work);
    else await fetchCodex(platform, dir, work);
    const program = join(dir, PROGRAM[engine]);
    if (!existsSync(program) || (await env.exec([program, "--version"]).catch(() => 1)) !== 0)
      throw new EngineInstallError(
        "INSTALL_FAILED",
        `${NAMES[engine]} was downloaded but does not start on this computer.`,
      );
    const version = join(root, ENGINE_VERSIONS[engine]);
    await rm(version, { recursive: true, force: true });
    await rename(dir, version);
    // The new one is in place: earlier versions go. A run still using one keeps its open file.
    for (const name of await readdir(root))
      if (name !== ENGINE_VERSIONS[engine] && !name.startsWith("."))
        await rm(join(root, name), { recursive: true, force: true });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

const inflight = new Map<InstallableEngine, Promise<void>>();
const failures = new Map<InstallableEngine, string>();

/** Downloads one engine, once at a time: a second call joins the first. */
export function installEngine(engine: InstallableEngine): Promise<void> {
  let running = inflight.get(engine);
  if (!running) {
    failures.delete(engine);
    running = installNow(engine)
      .catch((e: unknown) => {
        failures.set(
          engine,
          e instanceof EngineInstallError ? e.message : `${NAMES[engine]} could not be installed.`,
        );
        throw e;
      })
      .finally(() => inflight.delete(engine));
    inflight.set(engine, running);
  }
  return running;
}

export function installState(engine: InstallableEngine): {
  phase: InstallPhase;
  error: string | null;
} {
  if (inflight.has(engine)) return { phase: "installing", error: null };
  const error = failures.get(engine);
  return error ? { phase: "failed", error } : { phase: "idle", error: null };
}
