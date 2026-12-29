import { describe, expect, test } from "bun:test";

import {
  formatBytes,
  formatClock,
  formatCount,
  formatDuration,
  formatMs,
  formatValue,
  lastValue,
  share,
} from "./format";

describe("formatting", () => {
  test("bytes step by 1024 and name their unit", () => {
    expect(formatBytes(0)).toBe("0 bytes");
    expect(formatBytes(1)).toBe("1 byte");
    expect(formatBytes(812)).toBe("812 bytes");
    expect(formatBytes(1536)).toBe("1.5 kB");
    expect(formatBytes(5 * 1024 ** 3)).toBe("5 GB");
    expect(formatBytes(2048, true)).toBe("2 kB/s");
  });

  test("milliseconds read as seconds from a thousand", () => {
    expect(formatMs(850)).toBe("850 ms");
    expect(formatMs(2400)).toBe("2.4 sec");
    expect(formatMs(4.25)).toBe("4.3 ms");
  });

  test("each unit has its own look", () => {
    expect(formatValue("percent", 12.34)).toBe("12.3%");
    expect(formatValue("number", 1234.5)).toBe("1,235");
    expect(formatValue("number", 0.456)).toBe("0.46");
    expect(formatCount(1234567)).toBe("1,234,567");
  });

  test("a duration keeps the two largest units that are not zero", () => {
    expect(formatDuration(183_600)).toBe("2d 3h");
    expect(formatDuration(65)).toBe("1m 5s");
    expect(formatDuration(0)).toBe("0s");
  });

  test("a clock label is the time for a day and the weekday for a week", () => {
    const at = new Date(2026, 11, 7, 14, 5).getTime();
    expect(formatClock(at, "1h")).toMatch(/^0?2:05\s?PM$/);
    expect(formatClock(at, "7d")).toMatch(/^Mon/);
  });

  test("the last reading skips gaps, and a share of nothing is zero", () => {
    expect(lastValue([1, 2, null, null])).toBe(2);
    expect(lastValue([null])).toBeNull();
    expect(share(1, 4)).toBe(25);
    expect(share(1, 0)).toBe(0);
  });
});
