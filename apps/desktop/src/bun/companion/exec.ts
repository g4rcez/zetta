import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

export type ExecResult = { exitCode: number; output: string; truncated: boolean };

const MAX_OUTPUT = 64 * 1024;
const RUN_TIMEOUT_MS = 120_000;

export type Spawn = (
  command: string[],
  options: { cwd: string; env: Record<string, string>; signal: AbortSignal },
) => {
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  kill(): void;
};

const bunSpawn: Spawn = (command, { cwd, env, signal }) => {
  const child = Bun.spawn(command, {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    signal,
  });
  return {
    stdout: child.stdout as ReadableStream<Uint8Array>,
    stderr: child.stderr as ReadableStream<Uint8Array>,
    exited: child.exited,
    kill: () => child.kill(),
  };
};

/** The shell a command line runs in. */
export const shellFor = (platform: NodeJS.Platform = process.platform): string[] =>
  platform === "win32" ? ["cmd.exe", "/d", "/s", "/c"] : ["/bin/sh", "-c"];

/** The environment a command gets: enough to find tools, not the app's own. */
function commandEnv(base: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "TERM",
    "USERPROFILE",
    "SystemRoot",
    "COMSPEC",
  ])
    if (base[key]) env[key] = base[key]!;
  return env;
}

async function readCapped(
  stream: ReadableStream<Uint8Array>,
  room: () => number,
  add: (text: string) => void,
) {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const left = room();
    if (left > 0)
      add(decoder.decode(value.length > left ? value.subarray(0, left) : value, { stream: true }));
  }
}

/** Runs a command line in the person's home folder with the stdout and stderr together, a time limit and a size cap. */
export async function runCommand(
  command: string,
  options: {
    spawn?: Spawn;
    platform?: NodeJS.Platform;
    cwd?: string;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
  } = {},
): Promise<ExecResult> {
  const {
    spawn = bunSpawn,
    platform = process.platform,
    cwd = homedir(),
    timeoutMs = RUN_TIMEOUT_MS,
  } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let output = "";
  let truncated = false;
  const add = (text: string) => (output += text);
  const room = () => {
    const left = MAX_OUTPUT - output.length;
    if (left <= 0) truncated = true;
    return left;
  };
  try {
    const child = spawn([...shellFor(platform), command], {
      cwd,
      env: commandEnv(options.env ?? process.env),
      signal: controller.signal,
    });
    const [code] = await Promise.all([
      child.exited,
      readCapped(child.stdout, room, add),
      readCapped(child.stderr, room, add),
    ]);
    if (controller.signal.aborted)
      return {
        exitCode: 124,
        output: `${output}\n[stopped after ${Math.round(timeoutMs / 1000)}s]`.slice(0, MAX_OUTPUT),
        truncated,
      };
    return { exitCode: code ?? 1, output, truncated };
  } catch (error) {
    if (controller.signal.aborted)
      return {
        exitCode: 124,
        output: `${output}\n[stopped after ${Math.round(timeoutMs / 1000)}s]`.slice(0, MAX_OUTPUT),
        truncated,
      };
    return {
      exitCode: 127,
      output: `could not run: ${(error as Error).message}`.slice(0, 500),
      truncated: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** How a command the person started from another device may run: as long as they like up to this, and printing up to this much. */
const OWNER_RUN_TIMEOUT_MS = 10 * 60_000;
const OWNER_MAX_OUTPUT = 1024 * 1024;

/**
 * Like `bunSpawn`, but the command leads a process group of its own, and stopping it stops the whole group. A shell that started other
 * programs (`a; b`, a pipeline, a script) leaves none of them running when the person presses Stop.
 */
export const groupSpawn: Spawn = (command, { cwd, env, signal }) => {
  const posix = process.platform !== "win32";
  const child = Bun.spawn(command, {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    ...(posix && { detached: true }),
  });
  const stop = () => {
    try {
      if (posix && child.pid) process.kill(-child.pid, "SIGKILL");
      else child.kill();
    } catch {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    }
  };
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  return {
    stdout: child.stdout as ReadableStream<Uint8Array>,
    stderr: child.stderr as ReadableStream<Uint8Array>,
    exited: child.exited,
    kill: stop,
  };
};

export type StreamResult = {
  /** Null when the command was stopped (`stopped` says how) or could not start. */
  exitCode: number | null;
  /** What it printed was cut at the limit. */
  truncated: boolean;
  stopped: "cancelled" | "timeout" | null;
};

/**
 * Runs a command line for the person as it is written, handing over what it prints (stdout and stderr together, in the order it comes)
 * while it runs. Stopped through `signal`, or by itself after `timeoutMs`; either way the whole process group goes.
 */
export async function streamCommand(
  command: string,
  options: {
    onChunk(text: string): void;
    signal?: AbortSignal;
    spawn?: Spawn;
    platform?: NodeJS.Platform;
    cwd?: string;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
    maxBytes?: number;
  },
): Promise<StreamResult> {
  const {
    spawn = groupSpawn,
    platform = process.platform,
    cwd = homedir(),
    timeoutMs = OWNER_RUN_TIMEOUT_MS,
    maxBytes = OWNER_MAX_OUTPUT,
  } = options;
  const controller = new AbortController();
  let stopped: StreamResult["stopped"] = null;
  const stop = (why: NonNullable<StreamResult["stopped"]>) => {
    stopped ??= why;
    controller.abort();
  };
  const timer = setTimeout(() => stop("timeout"), timeoutMs);
  const onAbort = () => stop("cancelled");
  if (options.signal?.aborted) onAbort();
  else options.signal?.addEventListener("abort", onAbort, { once: true });
  let sent = 0;
  let truncated = false;
  const emit = (text: string) => {
    // Cut on characters, not on what a person reads: the cap is a ceiling, not a promise about where it falls.
    const room = maxBytes - sent;
    if (room <= 0) return void (truncated = true);
    const piece = text.length > room ? text.slice(0, room) : text;
    if (piece.length < text.length) truncated = true;
    sent += piece.length;
    options.onChunk(piece);
  };
  const drain = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        const tail = decoder.decode();
        if (tail) emit(tail);
        return;
      }
      const text = decoder.decode(value, { stream: true });
      if (text) emit(text);
    }
  };
  try {
    const child = spawn([...shellFor(platform), command], {
      cwd,
      env: commandEnv(options.env ?? process.env),
      signal: controller.signal,
    });
    const [code] = await Promise.all([child.exited, drain(child.stdout), drain(child.stderr)]);
    return { exitCode: stopped ? null : (code ?? 1), truncated, stopped };
  } catch (error) {
    if (stopped) return { exitCode: null, truncated, stopped };
    emit(`could not run: ${(error as Error).message}`.slice(0, 500));
    return { exitCode: 127, truncated, stopped: null };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/** A folder's entries, one per line: `d name` for a folder, `- name size` for a file. A relative path is taken from the home folder. */
export async function listFolder(path: string, home = homedir()): Promise<ExecResult> {
  const target = isAbsolute(path) ? path : resolve(join(home, path));
  try {
    const names = (await readdir(target)).sort().slice(0, 500);
    const lines: string[] = [];
    for (const name of names) {
      const info = await stat(join(target, name)).catch(() => null);
      lines.push(info?.isDirectory() ? `d ${name}` : `- ${name}${info ? ` ${info.size}` : ""}`);
    }
    return { exitCode: 0, output: lines.join("\n"), truncated: names.length === 500 };
  } catch (error) {
    return {
      exitCode: 1,
      output: `could not list: ${(error as { code?: string }).code ?? "error"}`,
      truncated: false,
    };
  }
}
