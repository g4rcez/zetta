import { describe, expect, test } from "bun:test";
import { briefScheduleIssue, briefTimesOfDay, DEFAULT_BRIEF } from "@zetta/core/brief";
import { dueSlot, latestSlot, wallToInstant } from "./schedule";

const SP = "America/Sao_Paulo"; // UTC-3, no daylight saving time
const at = (iso: string) => new Date(iso);

describe("brief times", () => {
  test("08:00, then every 4 hours while the day lasts", () => {
    expect(briefTimesOfDay(DEFAULT_BRIEF)).toEqual(["08:00", "12:00", "16:00"]);
    expect(briefTimesOfDay({ at: "09:30", everyHours: 0 })).toEqual(["09:30"]);
    expect(briefTimesOfDay({ at: "07:15", everyHours: 5 })).toEqual(["07:15", "12:15", "17:15"]);
  });

  test("a schedule with a bad time, no days or a long interval is refused", () => {
    expect(briefScheduleIssue({ ...DEFAULT_BRIEF, at: "8:00" })).toBe("time");
    expect(briefScheduleIssue({ ...DEFAULT_BRIEF, days: [] })).toBe("days");
    expect(briefScheduleIssue({ ...DEFAULT_BRIEF, mode: "off", days: [] })).toBeNull();
    expect(briefScheduleIssue({ ...DEFAULT_BRIEF, everyHours: 13 })).toBe("interval");
    expect(briefScheduleIssue(DEFAULT_BRIEF)).toBeNull();
  });

  test("a wall time is read in the person's timezone", () => {
    expect(wallToInstant(2026, 12, 14, "08:00", SP).toISOString()).toBe("2026-12-14T11:00:00.000Z");
    expect(wallToInstant(2026, 12, 14, "08:00", "UTC").toISOString()).toBe(
      "2026-12-14T08:00:00.000Z",
    );
  });

  test("the newest time at or before now, on a chosen day only", () => {
    // Monday 2026-12-14, 13:00 in São Paulo: the 12:00 brief is the newest.
    expect(latestSlot(at("2026-12-14T16:00:00Z"), DEFAULT_BRIEF, SP)).toEqual({
      at: at("2026-12-14T15:00:00Z"),
      first: false,
    });
    // 07:59 on Monday: nothing yet today, and Sunday is not a brief day.
    expect(latestSlot(at("2026-12-14T10:59:00Z"), DEFAULT_BRIEF, SP)).toBeUndefined();
    expect(latestSlot(at("2026-12-14T11:00:00Z"), DEFAULT_BRIEF, SP)?.first).toBe(true);
  });

  test("a time is due once, not when it was missed by hours, and never when the brief is off", () => {
    const now = at("2026-12-14T11:00:30Z");
    const slot = dueSlot(now, DEFAULT_BRIEF, SP, null);
    expect(slot?.at).toEqual(at("2026-12-14T11:00:00Z"));
    expect(dueSlot(now, DEFAULT_BRIEF, SP, slot!.at)).toBeUndefined();
    expect(dueSlot(at("2026-12-14T14:30:00Z"), DEFAULT_BRIEF, SP, null)).toBeUndefined();
    expect(dueSlot(now, { ...DEFAULT_BRIEF, mode: "off" }, SP, null)).toBeUndefined();
    // Saturday 2026-12-19 08:00: not a weekday.
    expect(dueSlot(at("2026-12-19T11:00:30Z"), DEFAULT_BRIEF, SP, null)).toBeUndefined();
    expect(
      dueSlot(at("2026-12-19T11:00:30Z"), { ...DEFAULT_BRIEF, days: [6] }, SP, null),
    ).toBeDefined();
  });
});
