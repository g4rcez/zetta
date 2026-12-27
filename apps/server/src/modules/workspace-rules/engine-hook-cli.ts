/**
 * The command line side of the workspace rules for Claude Code's own tools: the hook script, the `--settings` that installs it and what
 * the CLI must be able to do. The server side is engine-hook.ts; this file imports nothing of the server, so the harness can read it.
 *
 * Facts checked against the CLI (2.1.312 and 2.1.347), each of which this file or chat/harness.ts depends on:
 * - A hook that cannot start, times out or exits with 1 lets the call through unless it says `onFailure: "block"` (2.1.295 and later).
 * - A shell-form hook goes through `CLAUDE_CODE_SHELL_PREFIX`, whose wrapper the bot can rewrite; an exec-form hook (`args`) does not.
 * - `env` of the CLI's `.claude.json`, which the bot can write, reaches hooks even with `--setting-sources=`, and `CLAUDE_CODE_SIMPLE`
 *   or `CLAUDE_CODE_SAFE_MODE` there switches every hook off. `env` of `--settings` wins over it.
 */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The variable that carries a run's token to the hook; the token is never in the arguments. */
export const RULES_TOKEN_VARIABLE = "ZETTA_RULES_TOKEN";

export const UNCHECKED =
  "Workspace rules: this tool call could not be checked, so it is refused. Do not try it again another way; tell the user in one line what you could not do.";

/**
 * The hook itself, run as `node -e` or `bun -e` with the endpoint as its argument, so there is no script file for a bot to change. Every
 * way it can fail answers deny. It adds what only the process that will run the call can see (the real path behind a link) and drops
 * file contents, which no rule reads. No template literals: the CLI substitutes placeholders in a hook's arguments.
 */
export const HOOK_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const url = process.argv[1];
const UNCHECKED = process.argv[2] || ${JSON.stringify(UNCHECKED)};
function deny(reason) {
  fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
}
function real(file, hops) {
  let current = file;
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...rest);
    } catch {}
    try {
      if (hops < 20 && fs.lstatSync(current).isSymbolicLink())
        return real(path.join(path.resolve(path.dirname(current), fs.readlinkSync(current)), ...rest), hops + 1);
    } catch {}
    const parent = path.dirname(current);
    if (parent === current) return file;
    rest.unshift(path.basename(current));
    current = parent;
  }
}
async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const hook = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const tool = String(hook.tool_name);
  const input = Object.assign({}, hook.tool_input);
  const cwd = typeof hook.cwd === "string" ? hook.cwd : process.cwd();
  const paths = [];
  const add = (value, base) => {
    if (typeof value !== "string" || !value) return;
    const home = process.env.HOME || "~";
    const full = path.resolve(base || cwd, value === "~" || value.startsWith("~/") ? home + value.slice(1) : value);
    for (const p of [full, real(full, 0)]) if (!paths.includes(p)) paths.push(p);
  };
  if (!tool.startsWith("mcp__")) {
    for (const key of ["content", "old_string", "new_string", "new_source", "edits"]) delete input[key];
    add(input.file_path);
    add(input.notebook_path);
    add(input.path);
    if (tool === "Glob" && typeof input.pattern === "string") {
      const fixed = input.pattern.split(/[*?[{]/)[0];
      const folder = fixed.slice(0, fixed.lastIndexOf("/") + 1);
      if (path.isAbsolute(input.pattern) || fixed.startsWith("~") || fixed.split("/").includes(".."))
        add(folder || fixed, typeof input.path === "string" ? path.resolve(cwd, input.path) : cwd);
    }
    if (!paths.length && (tool === "Glob" || tool === "Grep" || tool === "LS")) add(".");
  }
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: "Bearer " + process.env.${RULES_TOKEN_VARIABLE}, "content-type": "application/json" },
    body: JSON.stringify({ tool, input, paths }),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return deny(UNCHECKED);
  const out = await response.json();
  if (out && out.decision === "allow") return;
  deny(out && out.decision === "deny" && typeof out.reason === "string" ? out.reason : UNCHECKED);
}
main().catch(() => {
  try {
    deny(UNCHECKED);
  } catch {
    process.stderr.write(UNCHECKED);
    process.exit(2);
  }
});
`;

/** Variables that would load code into the hook's process, or send its request somewhere else. */
const HOOK_UNSET = [
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_V8_COVERAGE",
  "NODE_COMPILE_CACHE",
  "NODE_USE_ENV_PROXY",
  "OPENSSL_CONF",
  "BUN_OPTIONS",
  "BUN_INSPECT",
  "BUN_INSPECT_CONNECT_TO",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
];
/** Set empty over the CLI's own `.claude.json`: what turns hooks off, and what loads code into the program that starts the hook. */
export const HOOK_BLANK_VARIABLES = [
  "CLAUDE_CODE_SIMPLE",
  "CLAUDE_CODE_SAFE_MODE",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "LD_AUDIT",
  "DYLD_INSERT_LIBRARIES",
];

let emptyConfig: string | undefined;
/**
 * An empty file for Bun's `--config` on Windows, where Bun 1.3.14 crashes on `NUL` and with no `--config` runs the `bunfig.toml` of the
 * folder it starts in, which is the bot's. In a folder only this server knows, and emptied again for every run.
 * shortcut: a bot whose own tools may write any file could still change it while it runs, when Bun can read the null device use that.
 */
function emptyConfigFile(): string {
  emptyConfig ??= join(mkdtempSync(join(tmpdir(), "zetta-hook-config-")), "empty.toml");
  writeFileSync(emptyConfig, "");
  return emptyConfig;
}

/**
 * The `--settings` JSON of a run under rules. In a container the hook runs on the image's Node; on the host on the server's own Bun,
 * told to ignore the `bunfig.toml` and `.env` of the folder it starts in, which is the bot's.
 */
export function engineRulesSettings(o: {
  url: string;
  runtime: "container" | "host";
  execPath?: string;
  platform?: string;
  /** What to answer when the call cannot be checked and the reason is already known (server-reach.ts). */
  unchecked?: string;
}): string {
  const windows = o.runtime === "host" && (o.platform ?? process.platform) === "win32";
  const bun = [
    o.execPath ?? process.execPath,
    "--no-env-file",
    `--config=${windows ? emptyConfigFile() : "/dev/null"}`,
  ];
  const script = ["-e", HOOK_SCRIPT, o.url, ...(o.unchecked ? [o.unchecked] : [])];
  const hook = windows
    ? { command: bun[0]!, args: [...bun.slice(1), ...script] }
    : {
        command: "/usr/bin/env",
        args: [
          ...HOOK_UNSET.flatMap((name) => ["-u", name]),
          // `BUN_BE_BUN`: a compiled server binary then behaves as `bun` itself.
          ...(o.runtime === "container" ? ["/usr/local/bin/node"] : ["BUN_BE_BUN=1", ...bun]),
          ...script,
        ],
      };
  return JSON.stringify({
    disableAllHooks: false,
    // `!` commands in a skill run while it loads, without the hook.
    disableSkillShellExecution: true,
    env: {
      ...Object.fromEntries(HOOK_BLANK_VARIABLES.map((name) => [name, ""])),
      // `@/some/file` in the prompt or a later message would read it with no tool call, so no hook.
      CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
      ...(windows ? { BUN_BE_BUN: "1" } : {}),
    },
    hooks: {
      PreToolUse: [
        {
          matcher: "*",
          hooks: [{ type: "command", ...hook, timeout: 30, onFailure: "block" }],
        },
      ],
    },
  });
}

/** The first Claude Code that refuses a call when its hook fails (`onFailure: "block"`). An older one would let it through. */
export const RULES_CLI_VERSION = [2, 1, 295] as const;

export function readsRules(versionOutput: string): boolean {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(versionOutput);
  if (!m) return false;
  for (const [i, need] of RULES_CLI_VERSION.entries()) {
    const has = Number(m[i + 1]);
    if (has !== need) return has > need;
  }
  return true;
}

/** Commands already seen to be new enough; a failure is asked again, so an update counts at once. */
const able = new Set<string>();
/** Asks `<command> --version`. `command` is the CLI itself, or the container command that runs it in the bots' image. */
export async function cliReadsRules(command: string[], env: Record<string, string>) {
  const key = JSON.stringify(command);
  if (able.has(key)) return true;
  try {
    const p = Bun.spawn([...command, "--version"], {
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 60_000,
    });
    const out = await new Response(p.stdout).text();
    if ((await p.exited) !== 0 || !readsRules(out)) return false;
  } catch {
    return false;
  }
  able.add(key);
  return true;
}

/**
 * A bot's skills and agents without anything in their frontmatter the CLI could run (`hooks` there run commands the hook never sees):
 * the frontmatter is read and written again as JSON, so the CLI reads exactly what was checked.
 */
export function withoutSkillHooks<T extends string | { bytes: Uint8Array; mode: string }>(
  files: Record<string, T>,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(files).map(([path, content]) => {
      if (!/(^|\/)SKILL\.md$|^(agents|commands)\/.*\.md$/i.test(path)) return [path, content];
      const source =
        typeof content === "string" ? content : new TextDecoder().decode(content.bytes);
      const clean = cleanFrontmatter(source);
      return [
        path,
        typeof content === "string"
          ? clean
          : { ...(content as { mode: string }), bytes: new TextEncoder().encode(clean) },
      ];
    }),
  ) as Record<string, T>;
}

function cleanFrontmatter(source: string): string {
  const text = source.replace(/^﻿/, "");
  if (!text.startsWith("---")) return text;
  const m = /^---[^\n]*\n([\s\S]*?)\n---[^\n]*(\n|$)/.exec(text);
  // An opening line with no end: taken away, so nothing under it is read as frontmatter.
  if (!m) return text.replace(/^-+/, "");
  let front: unknown;
  try {
    front = Bun.YAML.parse(m[1]!);
  } catch {
    front = undefined;
  }
  const body = text.slice(m[0].length);
  if (typeof front !== "object" || !front || Array.isArray(front)) return body;
  const { hooks: _hooks, ...kept } = front as Record<string, unknown>;
  return `---\n${JSON.stringify(kept)}\n---\n${body}`;
}
