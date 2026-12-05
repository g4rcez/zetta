import { describe, expect, test } from "bun:test";
import { summarize } from "./routine-format";

const now = Date.parse("2026-01-01T12:00:00Z");
const at = (min: number) => new Date(now + min * 60_000).toISOString();

describe("summarize", () => {
  const none = { total: 0, running: 0, needsAttention: 0, next: null };
  test("running, attention and next together", () => {
    const counts = {
      total: 120,
      running: 1,
      needsAttention: 1,
      next: { title: "A", nextRunAt: at(60) },
    };
    expect(summarize(counts, now, "en")).toBe("1 running now · 1 needs attention · Next: A in 1h");
  });
  test("all paused", () => {
    expect(summarize({ ...none, total: 1 }, now, "en")).toBe(
      "Nothing is running and nothing is scheduled.",
    );
  });
  test("no routines gives no sentence", () => {
    expect(summarize(none, now, "en")).toBe("");
  });
});
