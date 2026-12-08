import { describe, expect, test } from "bun:test";
import { stepCount, stepsOf, type WorkflowGraph } from "./workflow-steps";

// Parsed from text: a saved graph has a `then` field on its condition steps, and an object literal with one is flagged as a thenable.
const graph = JSON.parse(
  '{"start":"a","nodes":{"c":{"type":"end"},"a":{"type":"prompt","next":"b"},"b":{"type":"condition","then":"d","else":"c"},"d":{"type":"tool","next":"c"}}}',
) as WorkflowGraph;

describe("the steps a board card lists", () => {
  test("they follow the run from the start, the first branch before the others, each step once", () => {
    expect(stepsOf(graph).map((s) => s.type)).toEqual(["prompt", "condition", "tool", "end"]);
  });

  test("a long workflow is cut at the limit, and a missing step or a cycle does not hang it", () => {
    const long: WorkflowGraph = { start: "s0", nodes: {} };
    for (let i = 0; i < 30; i++) long.nodes[`s${i}`] = { type: "prompt", next: `s${i + 1}` };
    long.nodes.s29 = { type: "prompt", next: "s0" };
    expect(stepsOf(long, 5)).toHaveLength(5);
    expect(stepsOf(long)).toHaveLength(12);
    expect(stepCount(long)).toBe(30);
    expect(stepsOf({ start: "x", nodes: {} })).toEqual([]);
  });
});
