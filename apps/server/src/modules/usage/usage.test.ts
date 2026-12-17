import { describe, expect, test } from "bun:test";
import { defaultBucket, usageCsv, usageWindow, type UsageRow } from "./service";

const NOON = Date.UTC(2026, 2, 18, 12, 30); // Wednesday 2026-03-18, 12:30 UTC

describe("the days a period covers", () => {
  test("7 days end with today and start at midnight UTC six days before", () => {
    const w = usageWindow("7d", "day", NOON);
    expect(w.from.toISOString()).toBe("2026-03-12T00:00:00.000Z");
    expect(w.buckets).toEqual([
      "2026-03-12",
      "2026-03-13",
      "2026-03-14",
      "2026-03-15",
      "2026-03-16",
      "2026-03-17",
      "2026-03-18",
    ]);
  });

  test("30 and 90 days have one bar per day", () => {
    expect(usageWindow("30d", "day", NOON).buckets).toHaveLength(30);
    const w = usageWindow("90d", "day", NOON);
    expect(w.buckets).toHaveLength(90);
    expect(w.buckets[0]).toBe("2025-12-19");
    expect(w.from.toISOString()).toBe("2025-12-19T00:00:00.000Z");
  });

  test("weeks start on Monday, and the first one holds the first day", () => {
    const w = usageWindow("30d", "week", NOON);
    // 30 days back from 03-18 is Tuesday 02-17; its week starts Monday 02-16.
    expect(w.from.toISOString()).toBe("2026-02-17T00:00:00.000Z");
    expect(w.buckets).toEqual([
      "2026-02-16",
      "2026-02-23",
      "2026-03-02",
      "2026-03-09",
      "2026-03-16",
    ]);
  });

  test("12 months are this month and the eleven before it", () => {
    const w = usageWindow("12m", "month", NOON);
    expect(w.from.toISOString()).toBe("2025-04-01T00:00:00.000Z");
    expect(w.buckets).toHaveLength(12);
    expect(w.buckets[0]).toBe("2025-04-01");
    expect(w.buckets[11]).toBe("2026-03-01");
  });

  test("the first second of a day belongs to that day", () => {
    const w = usageWindow("7d", "day", Date.UTC(2026, 0, 1, 0, 0, 0));
    expect(w.buckets.at(-1)).toBe("2026-01-01");
    expect(w.buckets[0]).toBe("2025-12-26");
  });

  test("the bars follow the period when none is asked for", () => {
    expect(defaultBucket("7d")).toBe("day");
    expect(defaultBucket("30d")).toBe("day");
    expect(defaultBucket("90d")).toBe("week");
    expect(defaultBucket("12m")).toBe("month");
  });
});

describe("the CSV file", () => {
  const row = (over: Partial<UsageRow>): UsageRow => ({
    id: null,
    name: null,
    engine: null,
    model: null,
    runs: 2,
    reportedRuns: 1,
    input: 10,
    output: 20,
    cacheRead: 30,
    cacheWrite: 40,
    total: 100,
    costUsd: 0.5,
    costedRuns: 1,
    ...over,
  });

  test("bot rows carry the id and the name, then the counts", () => {
    const csv = usageCsv({ group: "bot", rows: [row({ id: "b1", name: "Helper" })] });
    expect(csv).toBe(
      "bot_id,bot,runs,runs_with_tokens,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,total_tokens,runs_with_cost,cost_usd\r\n" +
        "b1,Helper,2,1,10,20,30,40,100,1,0.5\r\n",
    );
  });

  test("model rows carry the engine and the model, with an empty cell for none", () => {
    const csv = usageCsv({ group: "model", rows: [row({ engine: "codex" })] });
    expect(csv.split("\r\n")[0]!.startsWith("engine,model,runs")).toBe(true);
    expect(csv.split("\r\n")[1]).toBe("codex,,2,1,10,20,30,40,100,1,0.5");
  });

  test("a name with a comma, a quote or a line break is quoted, and a formula is written as text", () => {
    const csv = usageCsv({
      group: "person",
      rows: [
        row({ id: "u1", name: 'Ana, "the boss"\nSilva' }),
        row({ id: "u2", name: "=HYPERLINK(1)" }),
        row({ id: "u3", name: "-1+1" }),
      ],
    });
    const body = csv.slice(csv.indexOf("\r\n") + 2);
    expect(body).toContain('u1,"Ana, ""the boss""\nSilva",2,');
    expect(body).toContain("u2,'=HYPERLINK(1),2,");
    expect(body).toContain("u3,'-1+1,2,");
  });

  test("no rows is a header alone", () => {
    expect(usageCsv({ group: "person", rows: [] }).trim().split("\r\n")).toHaveLength(1);
  });
});
