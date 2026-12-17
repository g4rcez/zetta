import { waitFor } from "@zetta/core/wait-for";
import { describe, expect, test } from "bun:test";
import { classifyPause, PAUSE_TITLE, pauseOf, pauseStatus, reportBody } from "./run-pause";
import { createTurnRegistry, followedRecently, WATCHED_MS } from "./turns";

describe("which card a paused run gets", () => {
  test("stuck: it repeated itself, whatever it reports", () => {
    const c = classifyPause({
      reason: "steps",
      repeated: "Reading notes.md",
      report: "Status: results\nAll good.",
      labels: [],
    });
    expect(c.kind).toBe("stuck");
    expect(c.summary).toContain("Reading notes.md");
    expect(classifyPause({ reason: "repeat", report: "", labels: [] }).kind).toBe("stuck");
    expect(PAUSE_TITLE.stuck).toBe("Something's wrong");
  });

  test("results: the report says so, and is shown whole without its status line", () => {
    const c = classifyPause({
      reason: "steps",
      report: "Status: results\nFound two broken links:\n- a\n- b",
      labels: ["Reading a.md"],
    });
    expect(c).toEqual({ kind: "results", summary: "Found two broken links:\n- a\n- b" });
    expect(PAUSE_TITLE.results).toBe("Here's what I found");
  });

  test("results: a long report with no status line is something to read", () => {
    const report = "The audit covered the billing pages. ".repeat(10).trim();
    expect(classifyPause({ reason: "budget", report, labels: [] })).toEqual({
      kind: "results",
      summary: report,
    });
  });

  test("progress: one line of what it did, from the report", () => {
    const c = classifyPause({
      reason: "steps",
      report: "Status: in progress\nRead 3 of 20 files.\nNothing to show yet.",
      labels: [],
    });
    expect(c).toEqual({ kind: "progress", summary: "Read 3 of 20 files." });
    expect(PAUSE_TITLE.progress).toBe("Keep going?");
  });

  test("progress: with no report, the last steps say what it was doing", () => {
    const c = classifyPause({
      reason: "steps",
      report: "",
      labels: ["Reading a.md", "Reading b.md", "Editing c.ts", "Running tests"],
    });
    expect(c).toEqual({
      kind: "progress",
      summary: "Last steps: Reading b.md, Editing c.ts, Running tests",
    });
    expect(classifyPause({ reason: "time", report: "", labels: [] }).summary).toBe(
      "It has not reported anything yet.",
    );
  });

  test("the card says how many steps it took and which limit stopped it", () => {
    expect(pauseStatus("steps", 100)).toContain("after 100 steps");
    expect(pauseStatus("steps", 1)).toContain("after 1 step ");
    expect(pauseStatus("budget", 37)).toBe("Stopped at its spending limit after 37 steps");
    expect(pauseStatus("time", 0)).toContain("time limit");
    expect(pauseStatus("repeat", 5)).toContain("repeating itself");
  });

  test("reportBody and pauseOf", () => {
    expect(reportBody("status: In Progress.\n\nStill reading.")).toBe("Still reading.");
    expect(reportBody("No status here.")).toBe("No status here.");
    expect(pauseOf(null)).toBeUndefined();
    expect(pauseOf({ pause: "x" })).toBeUndefined();
    expect(pauseOf({ pause: { kind: "progress", answer: "pending" } })?.answer).toBe("pending");
  });
});

describe("whether a person still follows a turn", () => {
  test("a turn counts as watched from its start and while a follower keeps asking", async () => {
    const turns = createTurnRegistry<{ type: string }>();
    let signal!: AbortSignal;
    const rec = turns.start("k", async function* (s) {
      signal = s;
      yield { type: "one" };
    });
    await rec.finished;
    expect(followedRecently(signal)).toBe(true);
    // Nobody asked since the start: after the window it is no longer watched.
    expect(followedRecently(signal, rec.lastFollowedAt + WATCHED_MS + 1)).toBe(false);
    const later = Date.now() + 5;
    await waitFor(() => Date.now() >= later); // the clock must pass `later` before the follow stamps it
    for await (const _ of turns.follow(rec)) void _;
    expect(rec.lastFollowedAt).toBeGreaterThanOrEqual(later);
    expect(followedRecently(new AbortController().signal)).toBe(false);
    expect(followedRecently(undefined)).toBe(false);
  });
});
