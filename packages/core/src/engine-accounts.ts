/**
 * Agent accounts: how a person connects their own subscription or key to an engine (Claude Code, Codex, Pi, OMP...), so a bot they use
 * runs on their account and not on one sign-in shared by the whole server. Everything here is pure: the server builds the sign-in and
 * the run from it, and the web app draws the choices from it.
 */

/** The engines that take an account. `fixture` and `decision` run no outside CLI. */
export const ACCOUNT_ENGINES = [
  "claude-code",
  "codex",
  "pi",
  "omp",
  "opencode",
  "cursor",
  "hermes",
  "deepseek",
] as const;
export type AccountEngine = (typeof ACCOUNT_ENGINES)[number];
export const isAccountEngine = (value: unknown): value is AccountEngine =>
  ACCOUNT_ENGINES.includes(value as AccountEngine);
export const ACCOUNT_ENGINE_LABELS: Record<AccountEngine, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  pi: "Pi",
  omp: "OMP",
  opencode: "OpenCode",
  cursor: "Cursor",
  hermes: "Hermes",
  deepseek: "DeepSeek",
};

/**
 * What an account is made of. `login`: the CLI's own sign-in, kept in a folder on the server that only this account uses. `token`: a
 * long-lived token of a subscription, stored sealed. `api_key`: a provider key, stored sealed.
 */
export const ACCOUNT_KINDS = ["login", "token", "api_key"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/** `pending`: a sign-in was started and not finished. `signed_out`: the CLI says the sign-in is gone; the person signs in again. */
export const ACCOUNT_STATES = ["pending", "active", "signed_out"] as const;
export type AccountState = (typeof ACCOUNT_STATES)[number];

/**
 * `default`: the account a person's bots use. `extra`: another of theirs. `workspace` and `workspace_extra`: accounts an owner or an
 * administrator connected for the whole workspace, nobody's own, the administrator's included. A member with no account of their own
 * runs on the `workspace` one (the one in use); a bot's owner may also name any of them for that bot.
 */
export const ACCOUNT_USES = ["default", "extra", "workspace", "workspace_extra"] as const;
export const OWN_USES = ["default", "extra"] as const;
export const WORKSPACE_USES = ["workspace", "workspace_extra"] as const;
export const isWorkspaceUse = (use: string): boolean =>
  (WORKSPACE_USES as readonly string[]).includes(use);
/** Whom an account a person connects is for. */
export const ACCOUNT_SCOPES = ["mine", "workspace"] as const;
export type AccountScope = (typeof ACCOUNT_SCOPES)[number];
export type AccountUse = (typeof ACCOUNT_USES)[number];

/**
 * Whose account runs a bot when someone who is not its owner talks to it. `asker`: the person who asks, always. `owner_in_rooms`: in a
 * room it runs on its owner's account, so the people of the room need no account of their own for it. `everyone`: in every chat it
 * runs on the account its owner chose for it.
 */
export const SHARED_ACCOUNT = ["asker", "owner_in_rooms", "everyone"] as const;
export type SharedAccount = (typeof SHARED_ACCOUNT)[number];

/** Whether a person with no account of their own may run on the sign-in of the server's own user. */
export const SERVER_LOGIN = ["allowed", "off"] as const;
export type ServerLogin = (typeof SERVER_LOGIN)[number];

/** The variable each provider's key travels in. A run gets only the key of the account it runs on. */
export const KEY_ENV = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  cursor: "CURSOR_API_KEY",
} as const;
export type KeyProvider = keyof typeof KEY_ENV;
export const KEY_PROVIDER_LABELS: Record<KeyProvider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  cursor: "Cursor",
};
export const isKeyProvider = (value: unknown): value is KeyProvider =>
  typeof value === "string" && value in KEY_ENV;

/** The variable a subscription token travels in. */
export const TOKEN_ENV: Partial<Record<AccountEngine, string>> = {
  "claude-code": "CLAUDE_CODE_OAUTH_TOKEN",
};

/** The variable that points a CLI at the folder of an account, so a run on it never uses the folder of the server's own user. */
export const LOGIN_FOLDER_ENV: Partial<Record<AccountEngine, string>> = {
  "claude-code": "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
  omp: "PI_CODING_AGENT_DIR",
  pi: "PI_CODING_AGENT_DIR",
};

/** Where bot runs happen: as processes of the server's own user, or each in its own throwaway container. */
export type RunPlace = "host" | "container";

/** Whether this server can run bots on people's accounts. */
export const ACCOUNT_RUNTIMES = ["ready", "needs_container"] as const;
export type AccountRuntime = (typeof ACCOUNT_RUNTIMES)[number];

/**
 * On the host every run is one operating-system user, so a bot with a shell can read what another person's account keeps there. With
 * more than one person on the server, accounts work only where each run has a container of its own.
 */
export const accountRuntime = (place: RunPlace, people: number): AccountRuntime =>
  place === "container" || people <= 1 ? "ready" : "needs_container";

export const ACCOUNT_NEEDS_CONTAINER =
  "This server runs bots directly on the computer, which cannot keep one person's account from another. Accounts work here once the person who runs the server turns containers on.";

/** The plans a CLI that speaks to several providers can sign in to, by the CLI's own id for each: what an account of one is called. */
export const LOGIN_PROVIDER_LABELS: Record<string, string> = {
  anthropic: "Claude",
  "openai-codex": "ChatGPT",
  "github-copilot": "GitHub Copilot",
  xai: "SuperGrok",
  "kimi-coding": "Kimi Code",
  meta: "Meta",
};

const MODEL_KEYS: readonly KeyProvider[] = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "deepseek",
];

/**
 * One way to connect an account.
 * - `guided`: the server runs the CLI's own sign-in command and shows its link in the web app. `input: "code"` means the person pastes
 *   a code back; `"none"` means the CLI finishes by itself once the person approves in the browser.
 * - `paste`: the person pastes a token or a key, which is sealed in the browser before it is sent.
 */
export type SignInMethod =
  | {
      id: string;
      way: "guided";
      label: string;
      help: string;
      /** What the finished sign-in leaves: a sealed token, or the CLI's own sign-in in the account's folder. */
      result: "token" | "login";
      input: "code" | "none";
      /** The provider the CLI signs in to, for a CLI that speaks to several. */
      provider?: string;
    }
  | {
      id: string;
      way: "paste";
      label: string;
      help: string;
      kind: "token" | "api_key";
      /** The providers whose key this engine takes. */
      providers?: readonly KeyProvider[];
    };

const key = (providers: readonly KeyProvider[], what: string): SignInMethod => ({
  id: "api_key",
  way: "paste",
  label: "Paste an API key",
  help: `${what} Usage is billed to the key's account, per use.`,
  kind: "api_key",
  providers,
});

/** One of Pi's plan sign-ins: all give a link and a one-time code, and keep the sign-in in the account's folder. */
const piPlan = (id: string, provider: string, plan: string, note = ""): SignInMethod => ({
  id,
  way: "guided",
  label: `Sign in with ${plan}`,
  help: `Zetta starts Pi's own sign-in and shows a link and a one-time code. You enter the code on that page.${note}`,
  result: "login",
  input: "none",
  provider,
});

export const ENGINE_SIGN_IN: Record<AccountEngine, readonly SignInMethod[]> = {
  "claude-code": [
    {
      id: "subscription",
      way: "guided",
      label: "Sign in with your Claude subscription",
      help: "Zetta opens Claude's own sign-in. You approve in your browser and paste the code it shows back here.",
      result: "token",
      input: "code",
    },
    {
      id: "token",
      way: "paste",
      label: "Paste a token",
      help: "On your own computer run `claude setup-token`, sign in, and paste the token it prints.",
      kind: "token",
    },
    key(["anthropic"], "A key from the Anthropic Console."),
  ],
  codex: [
    {
      id: "subscription",
      way: "guided",
      label: "Sign in with your ChatGPT plan",
      help: "Zetta starts Codex's own sign-in and shows a link and a one-time code. You enter the code on that page.",
      result: "login",
      input: "none",
    },
    key(["openai"], "A key from the OpenAI platform."),
  ],
  omp: [
    {
      id: "subscription-anthropic",
      way: "guided",
      label: "Sign in with your Claude subscription",
      help: "Zetta starts OMP's own sign-in. You approve in your browser and paste the code or the final address back here.",
      result: "login",
      input: "code",
      provider: "anthropic",
    },
    {
      id: "subscription-openai",
      way: "guided",
      label: "Sign in with your ChatGPT plan",
      help: "Zetta starts OMP's own sign-in. You approve in your browser and paste the code or the final address back here.",
      result: "login",
      input: "code",
      provider: "openai-codex",
    },
    key(MODEL_KEYS, "A key of the provider whose models this bot uses."),
  ],
  pi: [
    piPlan("subscription-chatgpt", "openai-codex", "your ChatGPT plan"),
    piPlan("subscription-copilot", "github-copilot", "GitHub Copilot"),
    piPlan("subscription-xai", "xai", "SuperGrok or X Premium"),
    piPlan("subscription-kimi", "kimi-coding", "Kimi Code"),
    piPlan(
      "subscription-meta",
      "meta",
      "Meta",
      " Meta's sign-in cannot be renewed: when it ends, you sign in again.",
    ),
    key(MODEL_KEYS, "A key of the provider whose models this bot uses. Claude models need one."),
  ],
  opencode: [key(MODEL_KEYS, "A key of the provider whose models this bot uses.")],
  hermes: [key(MODEL_KEYS, "A key of the provider whose models this bot uses.")],
  deepseek: [key(["deepseek"], "A key from the DeepSeek platform.")],
  cursor: [key(["cursor"], "A key from your Cursor dashboard.")],
};

export const signInMethod = (engine: AccountEngine, id: string): SignInMethod | undefined =>
  ENGINE_SIGN_IN[engine].find((method) => method.id === id);

export const ACCOUNT_LABEL_MAX = 80;
/** A pasted token or key: long enough to be one, short enough to be nothing else. */
export const ACCOUNT_SECRET = { min: 8, max: 8000 } as const;

export const ACCOUNT_KIND_LABELS: Record<AccountKind, string> = {
  login: "Signed in",
  token: "Subscription token",
  api_key: "API key",
};

/** A label for an account the person did not name. */
export function defaultAccountLabel(kind: AccountKind, provider?: string | null): string {
  if (kind === "api_key" && isKeyProvider(provider)) return `${KEY_PROVIDER_LABELS[provider]} key`;
  const plan = kind === "login" && provider ? LOGIN_PROVIDER_LABELS[provider] : undefined;
  if (plan) return `${plan} subscription`;
  return kind === "api_key" ? "API key" : kind === "token" ? "Subscription" : "Subscription";
}
