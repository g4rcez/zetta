// What each agent account may still use. Every vendor answers differently, and none of the three documents it: Claude's usage
// endpoint (or, for a token that may not call it, the rate-limit headers of a one-token message), ChatGPT's `wham/usage` that Codex
// itself reads, and Copilot's `copilot_internal/user`. Each reader below keeps to what its vendor sends today and answers `refused`
// when the shape is not there, so a vendor change shows as a state in the view and never as wrong numbers. A secret is read for the
// one call and goes nowhere: not into the answer, not into the cache, not into a log.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AccountLimits,
  clampPercent,
  type LimitState,
  type LimitWindow,
  type LimitWindowId,
} from "@zetta/core/account-limits";
import type { AccountEngine, AccountKind } from "@zetta/core/engine-accounts";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
type Json = Record<string, unknown>;

/** One account to read: who it is, where its sign-in is, and how to get its secret (a token or a key, never kept). */
export type LimitTarget = {
  id: string;
  engine: AccountEngine;
  kind: AccountKind;
  provider: string | null;
  state: "pending" | "active" | "signed_out";
  /** The folder of the account's own CLI sign-in. */
  folder: string;
  secret: () => Promise<string | undefined>;
};

/** What a reader found, before it is stamped with the account and the time. */
type Reading = { state: LimitState; windows?: LimitWindow[]; plan?: string | null };

const TIMEOUT_MS = 8000;
const FRESH_MS = 2 * 60_000;
/** A failed read is tried again sooner: nothing was learned that is worth two minutes. */
const FAILED_MS = 20_000;

const obj = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value)
    ? value
    : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))
      ? Number(value)
      : undefined;
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/** A moment the vendor sent as an ISO text or a Unix time in seconds or milliseconds, as an ISO date. */
export function isoOf(value: unknown): string | null {
  const n = num(value);
  const date =
    typeof value === "string" && n === undefined
      ? new Date(value)
      : n === undefined
        ? undefined
        : new Date(n < 1e12 ? n * 1000 : n);
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

const metered = (
  id: LimitWindowId,
  usedPercent: number | undefined,
  resetsAt: string | null,
  counts?: { used: number; total: number },
): LimitWindow[] =>
  usedPercent === undefined ? [] : [{ id, meter: "metered", usedPercent, resetsAt, ...counts }];

/** Claude's `oauth/usage`: `utilization` is already a percentage there. A window the plan does not have is null. */
export function parseClaudeUsage(body: unknown): LimitWindow[] {
  const b = obj(body);
  const one = (id: LimitWindowId, key: string) => {
    const w = obj(b[key]);
    return metered(id, clampPercent(num(w.utilization)), isoOf(w.resets_at));
  };
  return [
    ...one("five_hour", "five_hour"),
    ...one("weekly", "seven_day"),
    ...one("weekly_opus", "seven_day_opus"),
    ...one("weekly_sonnet", "seven_day_sonnet"),
  ];
}

/** The headers a Claude subscription answers every message with: a fraction from 0 to 1 and a Unix time for each window. */
export function parseClaudeHeaders(headers: Headers): LimitWindow[] {
  const one = (id: LimitWindowId, name: string) => {
    const used = num(headers.get(`anthropic-ratelimit-unified-${name}-utilization`));
    return metered(
      id,
      used === undefined ? undefined : clampPercent(used * 100),
      isoOf(headers.get(`anthropic-ratelimit-unified-${name}-reset`)),
    );
  };
  return [...one("five_hour", "5h"), ...one("weekly", "7d")];
}

/**
 * ChatGPT's `wham/usage`, which Codex reads for its own `/status`. A window is told by its length and not by its name, so a plan whose
 * windows are not the usual two still reads right: up to six hours is the short one, five days or more the weekly one.
 */
export function parseCodexUsage(body: unknown, now = Date.now()): Reading {
  const b = obj(body);
  const limit = obj(b.rate_limit ?? b);
  const windows = ["primary_window", "secondary_window"].flatMap((key, index) => {
    const w = obj(limit[key]);
    const seconds = num(w.limit_window_seconds);
    const id: LimitWindowId =
      seconds === undefined
        ? index === 0
          ? "five_hour"
          : "weekly"
        : seconds <= 6 * 3600
          ? "five_hour"
          : "weekly";
    const after = num(w.reset_after_seconds);
    return metered(
      id,
      clampPercent(num(w.used_percent)),
      isoOf(w.reset_at) ??
        (after === undefined ? null : new Date(now + after * 1000).toISOString()),
    );
  });
  return { state: windows.length ? "ok" : "refused", windows, plan: text(b.plan_type) };
}

/** Copilot's `copilot_internal/user`: the premium requests of the month. The chat and completion quotas are not what runs out. */
export function parseCopilotUsage(body: unknown): Reading {
  const b = obj(body);
  const premium = obj(obj(b.quota_snapshots).premium_interactions);
  const plan = text(b.copilot_plan);
  if (!Object.keys(premium).length) return { state: "refused", plan };
  const resetsAt = isoOf(b.quota_reset_date_utc) ?? isoOf(b.quota_reset_date);
  if (premium.unlimited === true)
    return {
      state: "ok",
      plan,
      windows: [{ id: "monthly_premium", meter: "unlimited", usedPercent: 0, resetsAt }],
    };
  const total = num(premium.entitlement);
  const left = num(premium.remaining) ?? num(premium.quota_remaining);
  const percentLeft = num(premium.percent_remaining);
  const used = total !== undefined && left !== undefined ? Math.max(0, total - left) : undefined;
  const percent =
    percentLeft !== undefined
      ? 100 - percentLeft
      : used !== undefined && total
        ? (used / total) * 100
        : undefined;
  const windows = metered(
    "monthly_premium",
    clampPercent(percent),
    resetsAt,
    used !== undefined && total !== undefined ? { used, total } : undefined,
  );
  return { state: windows.length ? "ok" : "refused", windows, plan };
}

/** The sign-in file of a CLI's account folder, or nothing when it is not there or not JSON. */
async function authFile(folder: string): Promise<Json> {
  try {
    return obj(JSON.parse(await readFile(join(folder, "auth.json"), "utf8")));
  } catch {
    return {};
  }
}

/** The access token and account of the ChatGPT sign-in: Codex's own file, or Pi's, which keeps it under the provider's name. */
export const chatgptSignIn = (file: Json, engine: AccountEngine) => {
  const entry = engine === "codex" ? obj(file.tokens) : obj(file["openai-codex"]);
  return {
    token: text(entry.access_token) ?? text(entry.access),
    account: text(entry.account_id) ?? text(entry.accountId),
  };
};

async function call(fetcher: Fetch, url: string, init: RequestInit) {
  try {
    return await fetcher(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return undefined;
  }
}
const json = async (res: Response): Promise<unknown> => res.json().catch(() => undefined);

const CLAUDE_BETA = "oauth-2025-04-20";

/**
 * A token from `claude setup-token` only carries the right to run the model, which `oauth/usage` may refuse. Then one message of one
 * token is sent and the answer's headers are read: the subscription states its windows on every answer, whether the message went through
 * or was turned away at the limit.
 */
async function claudeToken(fetcher: Fetch, token: string): Promise<Reading> {
  const auth = { authorization: `Bearer ${token}`, "anthropic-beta": CLAUDE_BETA };
  const usage = await call(fetcher, "https://api.anthropic.com/api/oauth/usage", {
    headers: { ...auth, accept: "application/json" },
  });
  if (!usage) return { state: "unreachable" };
  if (usage.ok) {
    const windows = parseClaudeUsage(await json(usage));
    if (windows.length) return { state: "ok", windows };
  }
  const probe = await call(fetcher, "https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { ...auth, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: "claude-haiku-5-5",
      max_tokens: 1,
      // A subscription token is only taken for a call that says it is Claude Code.
      system: "You are Claude Code, Anthropic's official CLI for Claude.",
      messages: [{ role: "user", content: "." }],
    }),
  });
  if (!probe) return { state: "unreachable" };
  const windows = parseClaudeHeaders(probe.headers);
  if (windows.length) return { state: "ok", windows };
  return { state: probe.status === 401 ? "signed_out" : "refused" };
}

async function chatgpt(fetcher: Fetch, token: string, account: string | null): Promise<Reading> {
  const res = await call(fetcher, "https://chatgpt.com/backend-api/wham/usage", {
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      ...(account ? { "chatgpt-account-id": account } : {}),
    },
  });
  if (!res) return { state: "unreachable" };
  // The access token lasts hours; the CLI renews it from the refresh token while a bot runs on the account.
  if (res.status === 401 || res.status === 403) return { state: "expired" };
  return res.ok ? parseCodexUsage(await json(res)) : { state: "refused" };
}

async function copilot(fetcher: Fetch, token: string): Promise<Reading> {
  const res = await call(fetcher, "https://api.github.com/copilot_internal/user", {
    headers: {
      authorization: `token ${token}`,
      accept: "application/json",
      "editor-version": "vscode/1.99.0",
      "editor-plugin-version": "copilot-chat/0.26.0",
      "user-agent": "GitHubCopilotChat/0.26.0",
    },
  });
  if (!res) return { state: "unreachable" };
  if (res.status === 401 || res.status === 403) return { state: "signed_out" };
  return res.ok ? parseCopilotUsage(await json(res)) : { state: "refused" };
}

/** Reads one account from its vendor. */
export async function readLimits(target: LimitTarget, fetcher: Fetch): Promise<Reading> {
  if (target.state === "signed_out") return { state: "signed_out" };
  if (target.kind === "api_key") return { state: "per_use" };
  if (target.kind === "token") {
    if (target.engine !== "claude-code") return { state: "unsupported" };
    const token = await target.secret().catch(() => undefined);
    return token ? claudeToken(fetcher, token) : { state: "signed_out" };
  }
  // A CLI's own sign-in, in the account's folder. OMP keeps its sign-in in a database, which Zetta does not open.
  if (target.engine === "codex" || (target.engine === "pi" && target.provider === "openai-codex")) {
    const { token, account } = chatgptSignIn(await authFile(target.folder), target.engine);
    return token ? chatgpt(fetcher, token, account) : { state: "expired" };
  }
  if (target.engine === "pi" && target.provider === "github-copilot") {
    // Pi keeps Copilot's short token as `access` and the GitHub token that makes it as `refresh`: the usage is the GitHub account's.
    const github = text(obj((await authFile(target.folder))["github-copilot"]).refresh);
    return github ? copilot(fetcher, github) : { state: "expired" };
  }
  return { state: "unsupported" };
}

export type AccountLimitsDeps = { fetch?: Fetch; now?: () => number };

/** Reads and remembers the limits of accounts. A reading is shared by whoever may see the account, for two minutes. */
export function createAccountLimits(deps: AccountLimitsDeps = {}) {
  const fetcher: Fetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? Date.now;
  const kept = new Map<string, { at: number; value: AccountLimits }>();
  const running = new Map<string, Promise<AccountLimits>>();

  async function read(target: LimitTarget, fresh: boolean): Promise<AccountLimits> {
    const held = kept.get(target.id);
    const age = held ? now() - held.at : Infinity;
    if (held && !fresh && age < (held.value.state === "ok" ? FRESH_MS : FAILED_MS))
      return held.value;
    const already = running.get(target.id);
    if (already) return already;
    const work = (async () => {
      const reading = await readLimits(target, fetcher).catch((): Reading => ({
        state: "unreachable",
      }));
      const value: AccountLimits = {
        accountId: target.id,
        state: reading.state,
        windows: reading.windows ?? [],
        plan: reading.plan ?? null,
        checkedAt: new Date(now()).toISOString(),
      };
      kept.set(target.id, { at: now(), value });
      return value;
    })().finally(() => running.delete(target.id));
    running.set(target.id, work);
    return work;
  }

  return {
    /** The limits of these accounts, read at the same time. `fresh` skips what was read in the last two minutes. */
    async forTargets(targets: readonly LimitTarget[], fresh = false) {
      return Promise.all(targets.map((target) => read(target, fresh)));
    },
    /** Forgets what was read for an account that is gone. */
    forget: (accountId: string) => void kept.delete(accountId),
  };
}
export type AccountLimitsReader = ReturnType<typeof createAccountLimits>;
