/**
 * The facts of one bot action, as the server knows them when it decides (`@zetta/core/workspace-rules`). Read from the call itself (the
 * tool, its arguments' names and the few values that are addresses, programs or paths) and from the run (the bot, the person, what
 * started it). The text the bot writes is never a fact.
 */
import { SEND_FIELDS } from "@zetta/core/action-kinds";
import {
  UNKNOWN,
  type ActionFacts,
  type FactValue,
  type RunStarter,
} from "@zetta/core/workspace-rules";

import { callActionKind } from "../chat/ask-first";

type Call = { kind: string; args?: unknown };
const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const text = (v: unknown) => (typeof v === "string" ? v : undefined);

/** The host and the address of a URL. An address the server cannot read is unknown. */
export function urlFacts(url: string): Pick<ActionFacts, "web_host" | "web_url"> {
  try {
    const u = new URL(url);
    return { web_host: u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, ""), web_url: u.href };
  } catch {
    return { web_host: UNKNOWN, web_url: UNKNOWN };
  }
}

/** Shell words that run what follows them. */
const WRAPPERS = new Set([
  "sudo",
  "env",
  "nohup",
  "time",
  "nice",
  "exec",
  "command",
  "doas",
  "builtin",
  "xargs",
  "timeout",
  "stdbuf",
  "setsid",
  "ionice",
]);
/** Words of the shell's own syntax that stand before a command. */
const KEYWORDS = new Set([
  "{",
  "}",
  "!",
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "while",
  "until",
  "do",
  "done",
  "esac",
]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

/**
 * The programs a shell command names: the first word of each part between `;`, `&&`, `||`, `|` and new lines, after variable assignments,
 * redirections, wrappers (`sudo`, `env`, `xargs`) and the shell's own words (`then`, `(`). Unknown when the command builds what it runs
 * at run time (`$(...)`, backquotes, `eval`, `sh -c`, `case`, a variable or a pattern as the program), since the server cannot tell
 * what that is. A program that a named program starts is not seen.
 */
export function commandPrograms(command: string): FactValue {
  if (/\$\(|`|<\(|>\(/.test(command)) return UNKNOWN;
  const programs = new Set<string>();
  // A line continuation joins words; a redirection (`2>&1`, `&>`) is not a new command.
  const line = command.replace(/\\\r?\n/g, "").replace(/\d*>&\d*|&>/g, ">");
  for (const part of line.split(/;|&&|\|\||\||\n|&/)) {
    const words = part.trim().split(/\s+/).filter(Boolean);
    let i = 0;
    let wrapped = false;
    while (i < words.length) {
      const w = words[i]!.replace(/^\(+/, "");
      words[i] = w;
      if (!w || KEYWORDS.has(w) || w.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) i++;
      else if (WRAPPERS.has(w)) {
        wrapped = true;
        i++;
      } else if (/^\d*[<>]/.test(w)) i += /^\d*[<>]+$/.test(w) ? 2 : 1;
      else if (wrapped && /^\d+(\.\d+)?[smhd]?$/.test(w)) i++;
      else break;
    }
    const first = words[i];
    // A comment, or a `for` list: neither runs anything.
    if (!first || first.startsWith("#") || first === "for" || first === "select") continue;
    // Quotes and backslashes are not part of the name: `"r""m"` and `\rm` are `rm`.
    const bare = first.replace(/["'\\]/g, "").replace(/[)}]+$/, "");
    if (!bare) continue;
    if (bare.includes("$") || (/[*?[]/.test(bare) && bare !== "[" && bare !== "[[")) return UNKNOWN;
    // `/usr/bin/curl` and `curl` are the same program.
    const name = bare.split("/").pop() || bare;
    if (["eval", "source", ".", "case"].includes(name)) return UNKNOWN;
    if (SHELLS.has(name) && words.slice(i + 1).some((w) => /^-[A-Za-z]*c$/.test(w))) return UNKNOWN;
    programs.add(name);
    // `find -exec rm` names what it runs.
    for (let j = i + 1; j < words.length - 1; j++)
      if (/^-(exec|execdir|ok|okdir)$/.test(words[j]!))
        programs.add(
          words[j + 1]!.replace(/["'\\]/g, "")
            .split("/")
            .pop()!,
        );
    if (programs.size > 32) return UNKNOWN;
  }
  return [...programs];
}

const EMAIL_DOMAIN = /@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

/**
 * The domains a send goes to, from the arguments a send usually has (to, cc, bcc). Absent when the call names no address (a chat id or
 * a phone number has no domain); an empty list (unknown) when it has an address the server cannot read a domain from.
 */
export function recipientDomains(args: unknown): FactValue | undefined {
  const a = record(args);
  const names = [...SEND_FIELDS.to, ...SEND_FIELDS.cc, ...SEND_FIELDS.bcc];
  const found = new Set<string>();
  let named = false;
  for (const key of names) {
    const v = a[key];
    if (v === undefined || v === null || v === "") continue;
    const all = (Array.isArray(v) ? v : [v]).map((x) =>
      typeof x === "string" ? x : JSON.stringify(x),
    );
    for (const s of all) {
      if (s.includes("@")) named = true;
      for (const m of s.matchAll(EMAIL_DOMAIN)) found.add(m[1]!.toLowerCase());
    }
  }
  if (!named) return undefined;
  return found.size ? [...found] : [];
}

/** Plugin tools that run another tool named in an argument (see ask-first.ts): the real tool is that name. */
const DISPATCH: Record<string, { name: string; args: string }> = {
  apps_call: { name: "path", args: "input" },
  composio_execute: { name: "tool", args: "arguments" },
  composio_send: { name: "tool", args: "arguments" },
};

export type RunFacts = {
  botId: string;
  personId: string;
  /** Unknown for an engine run nobody bound to a turn (run-guard.ts). */
  startedBy: RunStarter | typeof UNKNOWN;
};

/** The facts of a block a bot wrote in chat (`zetta:<kind>`), with the facts of its run. */
export function callFacts(c: Call, run: RunFacts): ActionFacts {
  const a = record(c.args);
  const facts: ActionFacts = {
    tool: c.kind,
    action_kind: callActionKind(c) ?? "none",
    bot: run.botId,
    person: run.personId,
    started_by: run.startedBy,
  };
  if (c.kind === "plugin" || c.kind === "mcp") {
    const inner = DISPATCH[text(a.tool) ?? ""];
    const innerArgs = record(a.args);
    const named = inner ? text(innerArgs[inner.name]) : undefined;
    facts.plugin = text(c.kind === "plugin" ? a.plugin : a.server) ?? UNKNOWN;
    facts.plugin_tool = named ?? text(a.tool) ?? UNKNOWN;
    const sent = recipientDomains(named && inner ? innerArgs[inner.args] : a.args);
    if (sent !== undefined) facts.recipient_domain = sent;
    for (const key of ["url", "href", "link"]) {
      const u = text(record(a.args)[key]);
      if (u) Object.assign(facts, urlFacts(u));
    }
  }
  if (c.kind === "browser" || c.kind === "desktop") {
    const url = text(a.url);
    if (a.action === "open" || a.action === "navigate") Object.assign(facts, urlFacts(url ?? ""));
    // A click or typing acts on whatever page is open: the server does not know its address here.
    else if (c.kind === "browser") Object.assign(facts, { web_host: UNKNOWN, web_url: UNKNOWN });
  }
  if (c.kind === "machine") {
    if (a.action === "run") facts.command = commandPrograms(text(a.command) ?? "");
    const path = text(a.remote) ?? text(a.path);
    if (path) facts.file_path = path;
  }
  return facts;
}

/** The facts of a computer action inside a Claude Code run (computer/run-tools.ts). */
export function computerFacts(
  action: { type: string; url?: string | undefined },
  run: RunFacts,
): ActionFacts {
  return {
    tool: "computer",
    action_kind: "none",
    bot: run.botId,
    person: run.personId,
    started_by: run.startedBy,
    ...(action.type === "navigate" ? urlFacts(action.url ?? "") : {}),
  };
}
