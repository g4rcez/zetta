/**
 * When a person's brief is due. The schedule is theirs (`user_preference`, see `@zetta/core/brief`) and is read on the wall clock of their
 * timezone; a person who never set one gets 08:00 on weekdays and every 4 hours after.
 */
import {
  briefScheduleIssue,
  briefTimesOfDay,
  DEFAULT_BRIEF,
  normalizeBriefDays,
  type BriefSchedule,
} from "@zetta/core/brief";
import type { Database } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { userPreference } from "@zetta/db/schema/preferences";
import { validTimezone } from "../features/schedule";

/** A time missed by more than this (the server was down) is skipped: the next one is written instead. */
export const BRIEF_LATE_MS = 3 * 60 * 60_000;

const PARTS = new Map<string, Intl.DateTimeFormat>();
function partsIn(ms: number, tz: string) {
  let f = PARTS.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    PARTS.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  return { y: +p.year!, m: +p.month!, d: +p.day!, h: +p.hour!, mi: +p.minute! };
}

/** How far the wall clock of `tz` is ahead of UTC at `ms`. */
function offsetAt(ms: number, tz: string) {
  const p = partsIn(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - Math.floor(ms / 60_000) * 60_000;
}

/** The instant the wall clock of `tz` reads this date and time (in a DST gap, the hour after). */
export function wallToInstant(y: number, m: number, d: number, hhmm: string, tz: string): Date {
  const [h, mi] = hhmm.split(":").map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const first = guess - offsetAt(guess, tz);
  const second = guess - offsetAt(first, tz);
  return new Date(second);
}

/** The newest scheduled time at or before `now` (today's or yesterday's), or undefined when there is none in the last day. */
export function latestSlot(
  now: Date,
  s: BriefSchedule,
  tz: string,
): { at: Date; first: boolean } | undefined {
  const zone = validTimezone(tz) ? tz : "UTC";
  const today = partsIn(+now, zone);
  const times = briefTimesOfDay(s);
  let best: { at: Date; first: boolean } | undefined;
  for (const back of [0, 1]) {
    const date = new Date(Date.UTC(today.y, today.m - 1, today.d - back));
    if (!s.days.includes(date.getUTCDay())) continue;
    times.forEach((hhmm, i) => {
      const at = wallToInstant(
        date.getUTCFullYear(),
        date.getUTCMonth() + 1,
        date.getUTCDate(),
        hhmm,
        zone,
      );
      if (+at <= +now && (!best || +at > +best.at)) best = { at, first: i === 0 };
    });
  }
  return best;
}

/** The time to write now, if one is due: the newest scheduled time, not handled yet and not missed by long. */
export function dueSlot(
  now: Date,
  s: BriefSchedule,
  tz: string,
  handled: Date | null,
): { at: Date; first: boolean } | undefined {
  if (s.mode !== "on") return undefined;
  const slot = latestSlot(now, s, tz);
  if (!slot || +now - +slot.at > BRIEF_LATE_MS) return undefined;
  if (handled && +handled >= +slot.at) return undefined;
  return slot;
}

export type PersonSchedule = BriefSchedule & { timezone: string };

/** A person's schedule and timezone. No row: every default, in UTC. */
export async function readSchedule(
  db: Pick<Database, "select">,
  userId: string,
): Promise<PersonSchedule> {
  const [r] = await db
    .select({
      mode: userPreference.briefMode,
      days: userPreference.briefDays,
      at: userPreference.briefAt,
      everyHours: userPreference.briefEveryHours,
      timezone: userPreference.timezone,
    })
    .from(userPreference)
    .where(eq(userPreference.ownerUserId, userId));
  if (!r) return { ...DEFAULT_BRIEF, timezone: "UTC" };
  return {
    mode: r.mode,
    days: normalizeBriefDays(r.days),
    at: r.at,
    everyHours: r.everyHours,
    timezone: r.timezone && validTimezone(r.timezone) ? r.timezone : "UTC",
  };
}

export class BriefScheduleError extends Error {
  constructor(readonly issue: "time" | "days" | "interval") {
    super(`invalid brief schedule: ${issue}`);
  }
}

export async function writeSchedule(
  db: Pick<Database, "insert">,
  userId: string,
  s: BriefSchedule,
): Promise<BriefSchedule> {
  const next = { ...s, days: normalizeBriefDays(s.days) };
  const issue = briefScheduleIssue(next);
  if (issue) throw new BriefScheduleError(issue);
  const set = {
    briefMode: next.mode,
    briefDays: next.days,
    briefAt: next.at,
    briefEveryHours: next.everyHours,
  };
  await db
    .insert(userPreference)
    .values({ ownerUserId: userId, ...set })
    .onConflictDoUpdate({
      target: userPreference.ownerUserId,
      set: { ...set, updatedAt: new Date() },
    });
  return next;
}
