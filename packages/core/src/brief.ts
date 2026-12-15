/**
 * The brief: one message the Chief writes at times the person chooses, with what waits on them, what their bots are handling, what
 * finished since the last brief and what failed or stalled (server: modules/brief). The schedule is a per-person choice kept in
 * `user_preference`; the server keeps the time of the last brief per workspace (`chief_brief`).
 *
 * Only erasable syntax here: the database schema, the server and the web app all import this file.
 */

export const BRIEF_MODES = ["on", "off"] as const;
export type BriefMode = (typeof BRIEF_MODES)[number];

/** The most hours between two briefs of one day. 0 = one brief a day, at `at`. */
export const BRIEF_EVERY_HOURS_MAX = 12;
/**
 * The day ends at this hour of the person's clock: the briefs after the first one of the day come every `everyHours` until then (08:00,
 * 12:00, 16:00 by default). A first brief set at or after this hour is still written, alone.
 */
export const BRIEF_DAY_END_HOUR = 20;

export type BriefSchedule = {
  mode: BriefMode;
  /** Days of the week it is written on (0 = Sunday … 6 = Saturday), sorted. Never empty while `mode` is on. */
  days: number[];
  /** The first brief of the day, `HH:MM` on the person's clock. */
  at: string;
  /** Hours between the briefs of one day after the first; 0 = only the first. */
  everyHours: number;
};

/** 08:00 on weekdays, then every 4 hours during the day. */
export const DEFAULT_BRIEF: BriefSchedule = {
  mode: "on",
  days: [1, 2, 3, 4, 5],
  at: "08:00",
  everyHours: 4,
};

export const BRIEF_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** What is wrong with a schedule a person sent, or null when it can be kept as it is. */
export function briefScheduleIssue(s: BriefSchedule): "time" | "days" | "interval" | null {
  if (!BRIEF_TIME.test(s.at)) return "time";
  if (s.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return "days";
  if (s.mode === "on" && s.days.length === 0) return "days";
  if (!Number.isInteger(s.everyHours) || s.everyHours < 0 || s.everyHours > BRIEF_EVERY_HOURS_MAX)
    return "interval";
  return null;
}

/** The days as they are stored: sorted, each once. */
export const normalizeBriefDays = (days: readonly number[]) =>
  [...new Set(days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);

/** The times of one day's briefs, as `HH:MM`: the first one, then every `everyHours` before the day ends. */
export function briefTimesOfDay(s: Pick<BriefSchedule, "at" | "everyHours">): string[] {
  const [h, m] = s.at.split(":").map(Number) as [number, number];
  const out = [s.at];
  if (s.everyHours <= 0) return out;
  for (let next = h + s.everyHours; next < BRIEF_DAY_END_HOUR; next += s.everyHours)
    out.push(`${String(next).padStart(2, "0")}:${String(m).padStart(2, "0")}`);
  return out;
}

/**
 * The list of what is and is not worth raising with one person, kept for each bot as one of its notes (a memory item of the bot, tag
 * `raising`). Bounded: the newest lines win.
 */
export const RAISING_TAG = "raising";
export const RAISING_LIST = { lines: 12, lineChars: 160 } as const;
