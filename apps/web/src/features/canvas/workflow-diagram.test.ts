import { describe, expect, test } from "bun:test";
import { statesOf } from "./workflow-diagram";

describe("how the last run went, step by step", () => {
  test("a step that ran is done, one with an error failed, one left out skipped, and one never reached has no state", () => {
    const states = statesOf([
      { node: "a" },
      { node: "b", error: "step_failed" },
      { node: "c", skipped: true },
    ]);
    expect([states.get("a"), states.get("b"), states.get("c"), states.get("d")]).toEqual([
      "done",
      "failed",
      "skipped",
      undefined,
    ]);
    expect(statesOf(undefined).size).toBe(0);
  });
});
