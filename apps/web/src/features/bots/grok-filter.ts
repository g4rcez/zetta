import { t } from "@/i18n";
import { describeDays } from "../studio/routine-schedule";
import type { ScheduleDraft } from "./grok-api";

/** A routine's schedule in words, for the review. Reads the same as the server's wording. */
export function describeSchedule(s: ScheduleDraft, timezone: string): string {
  if (s.kind === "interval") return t("bots:schedule.everyMinutes", { count: s.everyMinutes });
  if (s.kind === "daily")
    return t("bots:schedule.daily", {
      days: describeDays(s.weekdays),
      time: s.dailyAt,
      timezone,
    });
  return s.expression
    ? t("bots:schedule.unsupported", { expression: s.expression })
    : t("bots:schedule.unreadable");
}
