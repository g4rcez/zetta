// What a refused run says about the limit that stopped it. The vendor's sentence is read here and then forgotten: only the window that
// ran out and the moment it starts over leave this file (`LimitNotice`), so a message and the run log never carry provider text.
//
// Vendors print this in their own words and change them. A reader keeps to the shapes below and answers nothing for any other
// shape, which shows as "a usage limit was reached" without a window: less to say, never a wrong thing to say.
import type { LimitNotice, LimitWindowId } from "@zetta/core/account-limits";
import { isoOf } from "../engine-accounts/limits";

const MAX_READ = 4_000;
/**
 * Words only a limit message uses. Narrower than `QUOTA_PATTERN` (which also takes "quota" and "credits"): a text that has one of these
 * is a limit even when it also says "sign in", so it is not mistaken for a sign-in failure.
 */
export const LIMIT_TEXT =
  /usage limit|rate limit|limit reached|hit your limit|usage_limit_reached/i;
/** A reset time that is not in the next 45 days (or is already far past) is not a reset time. */
const HORIZON_MS = 45 * 24 * 3600_000;
const PAST_SLACK_MS = 5 * 60_000;

const plausible = (iso: string | null, now: number): string | undefined => {
  if (!iso) return undefined;
  const at = Date.parse(iso);
  return Number.isFinite(at) && at > now - PAST_SLACK_MS && at < now + HORIZON_MS ? iso : undefined;
};

/** The window a sentence names: "5-hour", "five hour" or "session" is the short one, "weekly" or "7-day" the long one. */
function windowOf(text: string): LimitWindowId | undefined {
  if (/\b(?:5|five)[\s-]?hours?\b|\bsession\b/i.test(text)) return "five_hour";
  if (/\bweekly\b|\b(?:7|seven)[\s-]?days?\b|\bweek\b/i.test(text)) {
    if (/opus/i.test(text)) return "weekly_opus";
    if (/sonnet/i.test(text)) return "weekly_sonnet";
    return "weekly";
  }
  if (/\bmonth(?:ly)?\b/i.test(text)) return "monthly_premium";
  return undefined;
}

/** Claude Code's name for a window in `rate_limit_event.rate_limit_info.rateLimitType`. Overage is a spending cap, not a window. */
const CLAUDE_TYPES: Record<string, LimitWindowId> = {
  five_hour: "five_hour",
  seven_day: "weekly",
  seven_day_opus: "weekly_opus",
  seven_day_sonnet: "weekly_sonnet",
};

/**
 * Claude Code's `rate_limit_event` line (stream-json), read only when it says a request was turned away. The shape comes from the
 * CLI and is not documented: a field that is not there is left out.
 */
export function limitFromEvent(event: unknown, now = Date.now()): LimitNotice | null {
  const info = (event as { rate_limit_info?: unknown } | null)?.rate_limit_info;
  if (!info || typeof info !== "object") return null;
  const i = info as Record<string, unknown>;
  if (i.status !== "rejected") return null;
  const window = typeof i.rateLimitType === "string" ? CLAUDE_TYPES[i.rateLimitType] : undefined;
  const resetsAt = plausible(isoOf(i.resetsAt), now);
  return { ...(window ? { window } : {}), ...(resetsAt ? { resetsAt } : {}) };
}

/**
 * The limit a failed run's own text tells of, or null when the text is not about a limit.
 * - Claude's older line: `Claude AI usage limit reached|1760000000` (the reset as Unix seconds after the bar).
 * - A date written out with its year ("try again at Dec 16, 2026 3:10 PM", as Codex says it).
 * - An ISO date.
 * A time of day alone ("resets 3pm") is not read: it has no day and no zone to rest on.
 */
export function parseLimitNotice(raw: string, now = Date.now()): LimitNotice | null {
  const text = raw.slice(0, MAX_READ);
  if (!LIMIT_TEXT.test(text)) return null;
  const window = windowOf(text);
  const epoch = /limit reached\s*\|\s*(\d{9,13})\b/i.exec(text)?.[1];
  const iso = /\b(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)/.exec(text)?.[1];
  const written =
    /(?:try again|resets?|available again)\s+(?:at|on|after)?\s*([A-Z][a-z]{2,8}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4},?\s+\d{1,2}:\d{2}\s*(?:[AP]M)?)/i.exec(
      text,
    )?.[1];
  const resetsAt = plausible(
    epoch
      ? isoOf(Number(epoch))
      : iso
        ? isoOf(iso)
        : written
          ? isoOf(written.replace(/(\d)(?:st|nd|rd|th)/i, "$1"))
          : null,
    now,
  );
  return { ...(window ? { window } : {}), ...(resetsAt ? { resetsAt } : {}) };
}
