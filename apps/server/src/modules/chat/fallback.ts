import type { bot } from "@zetta/db/schema/chat";
import type { CliProgress } from "./claude-stream";
import { HarnessError, type HarnessErrorCode } from "./harness";
import { HARNESS_LABELS } from "./harnesses";

type Bot = typeof bot.$inferSelect;

/** Failures that mean "this harness cannot answer now" (limit reached, not signed in, not installed, not safe to run without code). Slow or flaky runs are not here: they keep their retries. */
const BLOCKED: readonly HarnessErrorCode[] = [
  "quota",
  "auth_required",
  "account_needs_container",
  "not_installed",
  "no_safe_mode",
  "host_refused",
];
export const blocksHarness = (e: unknown): e is HarnessError =>
  e instanceof HarnessError && BLOCKED.includes(e.code);

/** What a turn reports when it moved to another account of the same engine: the labels of both, never anything of their secrets. */
export type AccountSwitch = { from: string; to: string };
/**
 * Whether there is another account to try after a run failed on a limit (the account that gave out is already resting): the labels of
 * the one that gave out and of the next, or null. Asked once for a turn, and only before any reply text went out.
 */
export type AccountStep = () => Promise<AccountSwitch | null>;
export const switchNotice = (s: AccountSwitch) => `Switched to ${s.to}: ${s.from} hit its limit`;

/** What a turn reports when it moved to the fallback harness: the harness names are stable keys, the reason is the error code. */
export type FallbackUse = { from: string; to: string; reason: HarnessErrorCode };

/** The bot as it runs on its fallback harness, or null when it has none. The fallback has its own model: the main one rarely exists there. */
export const fallbackOf = (b: Bot): Bot | null =>
  b.fallbackHarness && b.fallbackHarness !== b.harness
    ? { ...b, harness: b.fallbackHarness, model: b.fallbackModel }
    : null;

const label = (h: string) => HARNESS_LABELS[h as keyof typeof HARNESS_LABELS] ?? h;
const REASON: Record<string, string> = {
  quota: "has reached its usage limit",
  auth_required: "is not signed in",
  account_needs_container: "cannot use your account on this server",
  not_installed: "is not installed",
  no_safe_mode: "cannot run here without code access",
  host_refused: "cannot run outside a container here",
  workspace_quota: "has no runs left this month in this workspace",
  // Never a reason to switch engine (it is not in BLOCKED): another engine would spend more. Listed so the table is complete.
  budget_exceeded: "has spent its budget for this month",
};
const notice = (u: FallbackUse) =>
  `${label(u.from)} ${REASON[u.reason]} · answering with ${label(u.to)}`;

/**
 * Runs `attempt` for the bot. A run that failed on a limit is tried once more on the next account of the same engine, when the bot lists
 * one (`accountStep`); when its harness is still blocked after that, it is run once for the fallback bot. The account comes first: it
 * costs the person nothing they did not already plan to spend, and the engine they chose stays the engine that answers. A failure of
 * the fallback is thrown as it is.
 */
export async function runWithFallback<T>(
  b: Bot,
  attempt: (b: Bot) => Promise<T>,
  onFallback?: (use: FallbackUse) => void,
  accountStep?: AccountStep,
  onSwitch?: (s: AccountSwitch) => void,
): Promise<T> {
  let failure: unknown;
  try {
    return await attempt(b);
  } catch (e) {
    failure = e;
  }
  if (failure instanceof HarnessError && failure.code === "quota" && accountStep) {
    const next = await accountStep().catch(() => null);
    if (next) {
      onSwitch?.(next);
      try {
        return await attempt(b);
      } catch (e) {
        failure = e;
      }
    }
  }
  const next = fallbackOf(b);
  if (!next || !blocksHarness(failure)) throw failure;
  onFallback?.({ from: b.harness, to: next.harness, reason: failure.code });
  return attempt(next);
}

/**
 * Streaming form. The fallback starts only while nothing of the reply has reached the person: after that a second answer would repeat
 * or contradict the first. It tells the person with one progress line.
 */
export async function* streamWithFallback(
  b: Bot,
  start: (b: Bot) => AsyncGenerator<string | CliProgress, void>,
  onFallback?: (use: FallbackUse) => void,
  accountStep?: AccountStep,
  onSwitch?: (s: AccountSwitch) => void,
): AsyncGenerator<string | CliProgress, void> {
  let replied = false;
  const run = async function* (x: Bot) {
    for await (const item of start(x)) {
      if (typeof item === "string" && item.trim()) replied = true;
      yield item;
    }
  };
  let failure: unknown;
  try {
    yield* run(b);
    return;
  } catch (e) {
    failure = e;
  }
  // After text has gone out a second answer would repeat or contradict the first: nothing switches. The account is already resting, so
  // the next turn runs on the next one.
  if (!replied && failure instanceof HarnessError && failure.code === "quota" && accountStep) {
    const next = await accountStep().catch(() => null);
    if (next) {
      onSwitch?.(next);
      yield { activity: switchNotice(next) };
      try {
        yield* run(b);
        return;
      } catch (e) {
        failure = e;
      }
    }
  }
  const next = fallbackOf(b);
  if (replied || !next || !blocksHarness(failure)) throw failure;
  const use: FallbackUse = { from: b.harness, to: next.harness, reason: failure.code };
  onFallback?.(use);
  yield { activity: notice(use) };
  yield* start(next);
}
