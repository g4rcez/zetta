// What the server knows about each engine's own sign-in: the command it runs, what to read from its output, how to ask whether a
// sign-in still holds, and what a run needs to use an account. The choices a person sees are in @zetta/core/engine-accounts.
import { join } from "node:path";
import {
  type AccountEngine,
  type AccountKind,
  ENGINE_SIGN_IN,
  isKeyProvider,
  KEY_ENV,
  LOGIN_FOLDER_ENV,
  type SignInMethod,
  TOKEN_ENV,
} from "@zetta/core/engine-accounts";
import { dataDir } from "@zetta/core/zetta-home";
import type { RunAccount } from "../chat/harness";

export type { RunAccount };

/** The folder of one account: the CLI's own sign-in and state. Only runs on that account are pointed at it. */
export const accountFolder = (accountId: string) => join(dataDir("engine-accounts"), accountId);

const folderName = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_");

/**
 * Where Claude Code keeps what one bot's runs on an account leave behind (sessions, memory, settings). No two bots share it; everyone
 * who talks to one bot does. The sign-in is a sealed token or key, never a file here. Removing the account removes these with it.
 */
export const botFolder = (accountId: string, botId: string) =>
  join(accountFolder(accountId), "bots", folderName(botId));

/** Where the same state was before 2026-12-04, one folder per person: only read, to resume a session that was cut off. */
const personFolder = (accountId: string, userId: string) =>
  join(accountFolder(accountId), "people", folderName(userId));

/**
 * What a Codex or Pi run shares with its account: only the sign-in. Both write it in place when they renew it (Pi locks the file the
 * link points to), so a link carries that back.
 */
const RUN_SHARED: Partial<Record<AccountEngine, readonly string[]>> = {
  codex: ["auth.json"],
  pi: ["auth.json"],
};

type Guided = Extract<SignInMethod, { way: "guided" }>;

/** How one guided sign-in is run. */
export type GuidedRun = {
  /** The command, its first word being the program to find on the server. */
  argv: string[];
  /** The command draws a screen and reads keys: it gets a terminal. Otherwise it gets a pipe. */
  terminal: boolean;
  /** The variables that keep the sign-in inside `folder`. */
  env: (folder: string) => Record<string, string>;
  /** The oldest version of the program that has this command, checked before it is started. */
  needs?: { version: string; argv: string[]; message: string };
  /** What the output shows so far. `token` ends a sign-in whose result is a token; `refused` ends one the CLI will not finish;
   * `answer` is typed once, for a question the CLI asks on the way that has one right answer here. */
  read: (text: string) => {
    url?: string | undefined;
    code?: string | undefined;
    token?: string | undefined;
    refused?: string | undefined;
    answer?: string | undefined;
  };
};

const first = (text: string, pattern: RegExp) => pattern.exec(text)?.[0];

const CODE_REFUSED =
  "Claude did not accept that code. Start again, approve on the new page, and paste the code it shows then.";

export function guidedRun(engine: AccountEngine, method: Guided): GuidedRun {
  if (engine === "claude-code")
    return {
      argv: ["claude", "setup-token"],
      terminal: true,
      env: (folder) => ({ CLAUDE_CONFIG_DIR: folder }),
      read: (text) => ({
        // The address differs by version: 2.1.312, the one the images pin, sends people to claude.com/cai.
        url: first(
          text,
          /https:\/\/(?:claude\.ai|claude\.com\/cai|console\.anthropic\.com|platform\.claude\.com)\/oauth\/authorize[^\s"'<>]*/,
        ),
        // Only a whole token: output arrives in pieces, and the first of them already looks like one.
        token: first(text, /sk-ant-oat\d{2}-[A-Za-z0-9_-]{20,}(?=[^A-Za-z0-9_-])/),
        // Its words are placed by cursor moves, so the spaces between them are not to be counted on.
        ...(/OAuth\s*error:/i.test(text) ? { refused: CODE_REFUSED } : {}),
      }),
    };
  if (engine === "codex")
    return {
      argv: ["codex", "login", "--device-auth"],
      terminal: false,
      env: (folder) => ({ CODEX_HOME: folder }),
      read: (text) => ({
        url: first(text, /https:\/\/auth\.openai\.com\/[^\s"'<>]*/),
        code: first(text, /\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b/),
      }),
    };
  if (engine === "pi" && method.provider)
    return {
      argv: ["pi", "auth", "login", method.provider, "--no-browser"],
      // `pi auth login` refuses to run without a terminal.
      terminal: true,
      env: (folder) => ({ PI_CODING_AGENT_DIR: folder }),
      // An older Pi reads these words as a message to the model and opens its own screen.
      needs: {
        version: "1.8.0",
        argv: ["pi", "--version"],
        message:
          "This sign-in needs Pi 1.8 or later, and the Pi on the server is older. Update it, or paste a key.",
      },
      read: (text) => ({
        url: /Open\s*(https:\/\/[^\s"'<>]+)/.exec(text)?.[1],
        // Only a whole code: output arrives in pieces.
        code: /enter\s*code:\s*([A-Z0-9]{3,}-[A-Z0-9]{3,})(?=\s)/.exec(text)?.[1],
        // GitHub Copilot asks for an Enterprise domain first; blank means github.com.
        ...(/GitHub\s*Enterprise\s*URL\/domain/.test(text) ? { answer: "" } : {}),
      }),
    };
  if (engine === "omp")
    return {
      argv: ["omp", "login", method.provider ?? "anthropic"],
      terminal: false,
      env: (folder) => ({ PI_CODING_AGENT_DIR: folder }),
      read: (text) => ({
        url: first(text.slice(Math.max(0, text.indexOf("Open this URL"))), /https:\/\/[^\s"'<>]+/),
      }),
    };
  throw new Error(`no guided sign-in for ${engine}`);
}

/** The command that asks a CLI whether the sign-in in `folder` still holds, and how to read its answer. Undefined: the CLI cannot say. */
export function loginCheck(
  engine: AccountEngine,
  provider: string | null,
):
  | {
      argv: string[];
      env: (folder: string) => Record<string, string>;
      signedIn: (text: string, exit: number) => boolean;
    }
  | undefined {
  if (engine === "codex")
    return {
      argv: ["codex", "login", "status"],
      env: (folder) => ({ CODEX_HOME: folder }),
      signedIn: (text, exit) =>
        exit === 0 && /logged in/i.test(text) && !/not logged in/i.test(text),
    };
  if (engine === "pi" && provider)
    return {
      argv: ["pi", "auth", "check", "--provider", provider, "--json"],
      env: (folder) => ({ PI_CODING_AGENT_DIR: folder }),
      signedIn: (text, exit) => exit === 0 && /"status"\s*:\s*"ready"/.test(text),
    };
  if (engine === "omp")
    return {
      argv: ["omp", "token", provider ?? "anthropic", "--list"],
      env: (folder) => ({ PI_CODING_AGENT_DIR: folder }),
      signedIn: (text, exit) => exit === 0 && !/no oauth accounts/i.test(text),
    };
  return undefined;
}

/**
 * What a run gets from an account. A key or a token travels in the variable its CLI reads. A CLI with a folder of its own is always
 * pointed away from the server user's, also for a key: left there it would find that user's sign-in, settings and tools.
 *
 * - Claude Code: the folder of this account and the bot that runs (`botFolder`). A run of no bot (a one-question helper) gets a folder
 *   of its own, thrown away with it.
 * - Codex and Pi: a folder made for the run and thrown away with it, holding only the account's sign-in. They write logs, sessions
 *   and memory in their home, which would otherwise carry one person's chat into another's run.
 * - OMP: the account's folder, where its sign-in lives in a database that cannot be shared by a link. Its runs save no session.
 */
export function attach(
  account: {
    id: string;
    ownerUserId: string;
    engine: AccountEngine;
    kind: AccountKind;
    provider: string | null;
  },
  secret: string | undefined,
  /** The person the run is for, who may not be the account's owner, and the bot that runs. */
  run: { userId: string; botId: string | undefined },
): RunAccount & { accountId: string } {
  const env: Record<string, string> = {};
  if (account.kind === "token") {
    const variable = TOKEN_ENV[account.engine];
    if (!variable || !secret) throw new Error("this engine takes no token");
    env[variable] = secret;
  }
  if (account.kind === "api_key") {
    if (!isKeyProvider(account.provider) || !secret) throw new Error("this key has no provider");
    env[KEY_ENV[account.provider]] = secret;
    // Codex reads its own name for the key when it runs without a terminal.
    if (account.engine === "codex") Object.assign(env, { CODEX_API_KEY: secret });
  }
  const variable = LOGIN_FOLDER_ENV[account.engine];
  return {
    accountId: account.id,
    ownerUserId: account.ownerUserId,
    env,
    ...(variable ? { folder: { variable, ...runFolder(account, run) } } : {}),
  };
}

/**
 * What a key the person chose for this very bot ("Accounts this bot needs") does for the bot's engine. `first`: the engine can only be
 * billed to that key (its one provider, or the provider Pi's model names), so it pays also when the person has an account.
 * `without_account`: the engine takes keys of several providers and this may be a key for the bot's tools, so it pays only when there is
 * no account to run on. `unused`: the engine does not read it.
 */
export function keyPlace(
  engine: AccountEngine,
  model: string | null | undefined,
  providers: readonly string[],
): "first" | "without_account" | "unused" {
  const taken = ENGINE_SIGN_IN[engine].flatMap((m) =>
    m.way === "paste" && m.kind === "api_key" ? (m.providers ?? []) : [],
  );
  const named = engine === "pi" && model?.includes("/") ? model.split("/")[0]! : undefined;
  if (named) return providers.includes(named) ? "first" : "unused";
  if (!taken.some((p) => providers.includes(p))) return "unused";
  return taken.length === 1 ? "first" : "without_account";
}

/** A run paid by the bot's own key, which the caller put in its environment: a folder away from the server user's, and no account. */
export function withKey(engine: AccountEngine, botId: string | undefined): RunAccount {
  const variable = LOGIN_FOLDER_ENV[engine];
  if (!variable) return { env: {} };
  return engine === "claude-code" && botId
    ? {
        env: {},
        folder: { variable, path: join(dataDir("engine-accounts"), "bot-keys", folderName(botId)) },
      }
    : { env: {}, folder: { variable, path: dataDir("engine-accounts"), shared: [] } };
}

function runFolder(
  account: { id: string; engine: AccountEngine },
  { userId, botId }: { userId: string; botId: string | undefined },
): Omit<NonNullable<RunAccount["folder"]>, "variable"> {
  if (account.engine === "claude-code")
    return botId
      ? { path: botFolder(account.id, botId), legacy: personFolder(account.id, userId) }
      : { path: accountFolder(account.id), shared: [] };
  const shared = RUN_SHARED[account.engine];
  return { path: accountFolder(account.id), ...(shared ? { shared } : {}) };
}
