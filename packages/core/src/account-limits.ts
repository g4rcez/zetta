import {
  ACCOUNT_ENGINE_LABELS,
  type AccountEngine,
  type AccountKind,
  isKeyProvider,
  KEY_PROVIDER_LABELS,
  LOGIN_PROVIDER_LABELS,
} from "./engine-accounts";

/**
 * What an agent account may still use: the windows a subscription is metered in (Claude's five hours and week, ChatGPT's, Copilot's
 * month). Pure: the server reads each vendor and answers in this shape, and the web app draws it.
 */

/**
 * `five_hour` and `weekly`: the windows of a Claude or ChatGPT plan. `weekly_opus` and `weekly_sonnet`: Claude's weekly limits of one
 * model family. `monthly_premium`: Copilot's premium requests of the month.
 */
export const LIMIT_WINDOWS = [
  "five_hour",
  "weekly",
  "weekly_opus",
  "weekly_sonnet",
  "monthly_premium",
] as const;
export type LimitWindowId = (typeof LIMIT_WINDOWS)[number];

/** `unlimited`: the plan has no cap on it, so there is no percentage to show. */
export const LIMIT_METERS = ["metered", "unlimited"] as const;
export type LimitMeter = (typeof LIMIT_METERS)[number];

export type LimitWindow = {
  id: LimitWindowId;
  meter: LimitMeter;
  /** 0 to 100. Always 0 for an unlimited window. */
  usedPercent: number;
  /** When the window starts over, as an ISO date. Null when the vendor does not say. */
  resetsAt: string | null;
  /** What was used and the whole of it, for a window counted in requests. */
  used?: number;
  total?: number;
};

/**
 * What reading one account's limits came to.
 * - `ok`: the windows are in `windows`.
 * - `per_use`: a key, billed per use: there is no cap to read.
 * - `unsupported`: this account's vendor shows no limits, or the engine keeps its sign-in where Zetta cannot read it.
 * - `signed_out`: the account has to be signed in again.
 * - `expired`: the sign-in is old; running a bot on the account renews it, and the limits show after that.
 * - `refused`: the vendor did not answer with limits (it changed, or the plan has none to show).
 * - `unreachable`: the vendor could not be reached.
 */
export const LIMIT_STATES = [
  "ok",
  "per_use",
  "unsupported",
  "signed_out",
  "expired",
  "refused",
  "unreachable",
] as const;
export type LimitState = (typeof LIMIT_STATES)[number];

export type AccountLimits = {
  accountId: string;
  state: LimitState;
  windows: LimitWindow[];
  /** The plan the vendor names ("max", "plus", "pro"), when it does. */
  plan: string | null;
  /** When this was read from the vendor, as an ISO date. */
  checkedAt: string;
};

/**
 * What a refused run knows about the limit that stopped it: which window ran out and when it starts over. Only these two fields are
 * ever kept (never the vendor's own sentence), so a message and the run log can carry it.
 */
export type LimitNotice = { window?: LimitWindowId; resetsAt?: string };

/** The tone a window's bar takes as it fills; the number beside the bar carries the meaning, the color only backs it up. */
export const limitTone = (usedPercent: number): "primary" | "warn" | "danger" =>
  usedPercent >= 90 ? "danger" : usedPercent >= 75 ? "warn" : "primary";

/** A percentage the vendor sent, kept inside 0 to 100; anything that is not a finite number is nothing. */
export const clampPercent = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(100, Math.max(0, Math.round(value * 10) / 10))
    : undefined;

/**
 * Whose plan or key an account is: the name people know it by (Claude, ChatGPT, Copilot), not the engine that runs on it.
 * Not translated: product names.
 */
export function accountVendor(account: {
  engine: AccountEngine;
  kind: AccountKind;
  provider: string | null;
}): string {
  if (account.kind === "api_key" && isKeyProvider(account.provider))
    return KEY_PROVIDER_LABELS[account.provider];
  const plan = account.provider ? LOGIN_PROVIDER_LABELS[account.provider] : undefined;
  if (plan) return plan;
  if (account.engine === "claude-code") return "Claude";
  if (account.engine === "codex") return "ChatGPT";
  return ACCOUNT_ENGINE_LABELS[account.engine];
}

/**
 * Why a bot has no account to read the limits of.
 * - `server_login`: it runs on the sign-in of the computer the server runs on, which Zetta does not open.
 * - `no_account`: nobody connected an account for its engine, and the server does not lend its own sign-in.
 * - `no_limits`: its engine runs no outside service (an offline test, a decision model).
 */
export const UNMETERED_REASONS = ["server_login", "no_account", "no_limits"] as const;
export type UnmeteredReason = (typeof UNMETERED_REASONS)[number];

/** The limits of every account the bots of a person run on, and the bots that run on none. */
export type LimitsReport = {
  accounts: {
    id: string;
    label: string;
    engine: AccountEngine;
    vendor: string;
    kind: AccountKind;
    /** `workspace` accounts belong to the whole workspace; `own` ones to the person who asked. */
    owner: "own" | "workspace";
    limits: AccountLimits;
    bots: { id: string; name: string }[];
  }[];
  unmetered: { id: string; name: string; engine: string; reason: UnmeteredReason }[];
};
