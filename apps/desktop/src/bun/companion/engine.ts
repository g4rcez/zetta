import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { ENGINE_LIMITS, OWNER_LIMITS, type EngineReason } from "@zetta/core/device-owner";

import { groupSpawn, type Spawn } from "./exec";

/**
 * Running a bot's engine (Claude Code) on this computer, for the person's own bot. The server sends the arguments; this computer does not
 * trust them. A bot run never needs more than the flags below, so any other flag is refused, which keeps a server that was tricked (or a
 * bot that talked it into something) from running anything it likes here: no `--permission-mode`, no `--settings`, no plugin or extra
 * folder, no session to resume, no tool that runs a shell or writes a file, and no MCP server that is a program to start.
 */

const BARE = new Set([
  "-p",
  "--verbose",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--exclude-dynamic-system-prompt-sections",
]);
/** Flags whose value is the next argument, and what that value may be. */
const WITH_VALUE: Record<string, (v: string) => boolean> = {
  "--model": (v) => /^[A-Za-z0-9._:[\]-]{1,100}$/.test(v),
  "--output-format": (v) => v === "stream-json",
  "--append-system-prompt": () => true,
  "--effort": (v) => /^[a-z]{1,20}$/.test(v),
  "--max-budget-usd": (v) => /^\d{1,4}(\.\d{1,2})?$/.test(v),
  "--setting-sources": (v) => /^(user|project|local)(,(user|project|local))*$/.test(v),
};
/** Tools a bot may be allowed to use on this computer: what talks to the server's own MCP, and the plain helpers. Never a shell or a file. */
const ALLOWED_TOOL = /^(mcp__[A-Za-z0-9_.-]+(__[A-Za-z0-9_.-]+)?|Skill|Agent|Task)$/;

export type VetResult = { ok: true; args: string[] } | { ok: false; why: string };

/** One MCP server entry: a web address and headers, never a program to start. */
function mcpOk(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as { mcpServers?: Record<string, unknown> };
    const servers = parsed?.mcpServers;
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) return false;
    if (Object.keys(parsed).length !== 1) return false;
    return Object.values(servers).every((s) => {
      if (!s || typeof s !== "object" || Array.isArray(s)) return false;
      const { type, url, headers, ...rest } = s as Record<string, unknown>;
      if (Object.keys(rest).length) return false;
      if (type !== undefined && type !== "http" && type !== "sse") return false;
      if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
      return (
        headers === undefined ||
        (typeof headers === "object" &&
          headers !== null &&
          Object.values(headers).every((h) => typeof h === "string"))
      );
    });
  } catch {
    return false;
  }
}

/** Checks the arguments the server sent for a bot run. Returns them unchanged when every one is a known and harmless flag. */
export function vetEngineArgs(args: readonly string[]): VetResult {
  const no = (why: string): VetResult => ({ ok: false, why });
  if (args[0] !== "-p") return no("a bot run starts with -p");
  // The last argument is the prompt: text, never a flag.
  const prompt = args[args.length - 1]!;
  if (args.length < 2 || prompt.startsWith("-")) return no("the last argument must be the prompt");
  for (let i = 0; i < args.length - 1; i++) {
    const a = args[i]!;
    if (BARE.has(a)) continue;
    const check = WITH_VALUE[a];
    if (check) {
      const value = args[++i];
      if (i >= args.length - 1 || value === undefined || !check(value))
        return no(`a bad value for ${a}`);
      continue;
    }
    if (a === "--tools=") continue;
    const eq = a.indexOf("=");
    if (a.startsWith("--") && eq > 0) {
      const flag = a.slice(0, eq);
      const value = a.slice(eq + 1);
      if (flag === "--disallowedTools") continue;
      if (flag === "--allowedTools") {
        if (value.split(",").every((t) => ALLOWED_TOOL.test(t))) continue;
        return no("a tool a bot run may not be given");
      }
      if (flag === "--mcp-config") {
        if (mcpOk(value)) continue;
        return no("an MCP server that is not a web address");
      }
    }
    return no(`a flag a bot run does not use: ${a.slice(0, 40)}`);
  }
  return { ok: true, args: [...args] };
}

/** The variables a bot's engine gets: what a program needs to find the person's own sign-in, and nothing of the app's. */
export function engineEnv(
  source: Record<string, string | undefined> = process.env,
  extraPath = "",
) {
  const keep =
    /^(HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z_]+|TERM|TMPDIR|XDG_[A-Z_]+|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) if (v !== undefined && keep.test(k)) env[k] = v;
  env.PATH = [extraPath, source.PATH ?? "/usr/bin:/bin"].filter(Boolean).join(delimiter);
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  return env;
}

/** Where a person's own `claude` usually is, besides the PATH of an app that was not started from a terminal. */
const usualDirs = (home: string) => [
  join(home, ".local", "bin"),
  join(home, ".claude", "local"),
  join(home, ".bun", "bin"),
  join(home, ".npm-global", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
];

/** What a run may say on stderr in total: it is only ever shown as a hint, never parsed. */
const ERR_LIMIT = OWNER_LIMITS.chunk * 16;

export type EngineResult = { code: number | null; reason?: EngineReason };

export type EngineRunner = {
  /** Whether a Claude Code can be found on this computer. */
  available(): boolean;
  /**
   * Runs one bot's engine and resolves when it ends. `onOut` and `onErr` get text as it comes. Cancelled by `signal` (the whole process
   * group goes). Output beyond the limit ends the run.
   */
  run(
    input: { serverId: string; botId: string; args: readonly string[] },
    on: { signal: AbortSignal; onOut(text: string): void; onErr(text: string): void },
  ): Promise<EngineResult>;
};

export function createEngineRunner(options: {
  /** Where bots' folders live (`<root>/<serverId>/<botId>/work`), under the app's own data folder. */
  root: string;
  home?: string;
  env?: Record<string, string | undefined>;
  spawn?: Spawn;
  /** Finds the program; tests give their own. */
  which?: (name: string, path: string) => string | null;
  maxOutput?: number;
}): EngineRunner {
  const home = options.home ?? homedir();
  const source = options.env ?? process.env;
  const extra = usualDirs(home).join(delimiter);
  const which = options.which ?? ((name, path) => Bun.which(name, { PATH: path }));
  const spawn = options.spawn ?? groupSpawn;
  const maxOutput = options.maxOutput ?? ENGINE_LIMITS.output;
  const find = () => which("claude", [extra, source.PATH ?? ""].filter(Boolean).join(delimiter));

  return {
    available: () => find() !== null,
    async run({ serverId, botId, args }, on) {
      const vetted = vetEngineArgs(args);
      if (!vetted.ok) return { code: null, reason: "refused" };
      const exe = find();
      if (!exe) return { code: null, reason: "not_installed" };
      // The bot's own folder: a name made of ids, so nothing the server sent can reach outside it.
      if (!/^[0-9a-zA-Z-]{1,64}$/.test(serverId) || !/^[0-9a-zA-Z-]{1,64}$/.test(botId))
        return { code: null, reason: "refused" };
      const cwd = join(options.root, serverId, botId, "work");
      try {
        await mkdir(cwd, { recursive: true, mode: 0o700 });
      } catch {
        return { code: null, reason: "failed" };
      }
      const stop = new AbortController();
      let reason: EngineReason | undefined;
      const abort = () => {
        reason ??= "cancelled";
        stop.abort();
      };
      if (on.signal.aborted) abort();
      else on.signal.addEventListener("abort", abort, { once: true });
      let child: ReturnType<Spawn>;
      try {
        child = spawn([exe, ...vetted.args], {
          cwd,
          env: engineEnv(source, extra),
          signal: stop.signal,
        });
      } catch {
        return { code: null, reason: "not_installed" };
      }
      let total = 0;
      const pump = async (stream: ReadableStream<Uint8Array>, out: boolean) => {
        const decoder = new TextDecoder();
        const give = (text: string) => {
          if (!text) return;
          if (out) {
            // A single read may be far larger than what is left: only the part inside the limit leaves.
            const room = maxOutput - total;
            if (room > 0) {
              const piece = text.length > room ? text.slice(0, room) : text;
              total += piece.length;
              on.onOut(piece);
            }
            if (text.length > room) {
              reason ??= "too_much_output";
              child.kill();
            }
          } else {
            const room = ERR_LIMIT - errSent;
            if (room > 0) {
              const piece = text.length > room ? text.slice(0, room) : text;
              errSent += piece.length;
              on.onErr(piece);
            }
          }
        };
        try {
          for await (const part of stream as unknown as AsyncIterable<Uint8Array>)
            give(decoder.decode(part, { stream: true }));
          give(decoder.decode());
        } catch {
          /* the process went away */
        }
      };
      let errSent = 0;
      const [code] = await Promise.all([
        child.exited.catch(() => 1),
        pump(child.stdout, true),
        pump(child.stderr, false),
      ]);
      on.signal.removeEventListener("abort", abort);
      return reason ? { code: null, reason } : { code };
    },
  };
}
