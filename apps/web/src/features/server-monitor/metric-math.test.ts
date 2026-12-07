import { describe, expect, test } from "bun:test";

import { okColumn, percentColumn, hasValues, widthOf } from "./derive";
import {
  areaPath,
  bridge,
  domainOf,
  flatTicks,
  indexAt,
  labelEvery,
  linePath,
  runsOf,
  sparkPaths,
  stackAt,
} from "./metric-math";
import { parseServerSearch, withServerSearch } from "./server-search";

describe("runs of readings", () => {
  test("a gap ends a run, and leading and trailing gaps are not runs", () => {
    expect(runsOf([null, 1, 2, null, null, 3, null])).toEqual([
      { from: 1, to: 2 },
      { from: 5, to: 5 },
    ]);
    expect(runsOf([null, null])).toEqual([]);
    expect(runsOf([])).toEqual([]);
  });

  test("a line breaks at a gap, a lone reading is a dot, and nothing is NaN", () => {
    const values = [1, 2, null, 4];
    const x = (i: number) => i * 10;
    const y = (v: number) => 100 - v;
    const paths = runsOf(values).map((r) => linePath(r, x, y, values));
    expect(paths).toEqual(["M0.00,99.00L10.00,98.00", "M30.00,96.00h0.01"]);
    expect(areaPath({ from: 0, to: 1 }, x, y, values, 100)).toBe(
      "M0.00,99.00L10.00,98.00L10.00,100.00L0.00,100.00Z",
    );
  });
});

describe("axis domain", () => {
  test("an area grows from zero, a line may float", () => {
    expect(domainOf([[40, 60]], { grows: true })[0]).toBe(0);
    expect(domainOf([[40, 60]], { grows: false })[0]).toBeGreaterThan(0);
  });

  test("a percentage keeps its fixed ends whatever the data does", () => {
    const ticks = domainOf([[3, 7, null]], { grows: true, min: 0, max: 100 });
    expect(ticks[0]).toBe(0);
    expect(ticks.at(-1)).toBe(100);
  });

  test("stacked columns reach the sum of their parts, and no data is a unit axis", () => {
    const ticks = domainOf(
      [
        [10, 20],
        [5, 30],
      ],
      { grows: true, stacked: true },
    );
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(50);
    expect(domainOf([[null, null]], { grows: true })).toEqual([0, 1]);
    expect(domainOf([], { grows: true })).toEqual([0, 1]);
  });

  test("a chart that is all zero gets an axis in a readable span, not one byte", () => {
    expect(domainOf([[0, 0]], { grows: true, flat: flatTicks("bytes") })).toEqual([0, 1024]);
    expect(domainOf([[0, 0]], { grows: false, flat: flatTicks("ms") })).toEqual([0, 10]);
    expect(domainOf([[0, 0]], { grows: true, flat: flatTicks("percent"), max: 100 }).at(-1)).toBe(
      100,
    );
    expect(domainOf([[0, 3]], { grows: true, flat: flatTicks("bytes") }).at(-1)).toBeLessThan(10);
  });

  test("the stacked parts of a category run from zero up, in order", () => {
    expect(stackAt([[1], [2], [null]], 0)).toEqual([
      { from: 0, to: 1 },
      { from: 1, to: 3 },
      { from: 3, to: 3 },
    ]);
  });
});

describe("pointer and labels", () => {
  test("the category under the pointer, and none outside the plot", () => {
    expect(indexAt(50, 40, 10, 5)).toBe(1);
    expect(indexAt(39, 40, 10, 5)).toBeNull();
    expect(indexAt(91, 40, 10, 5)).toBeNull();
    expect(indexAt(50, 40, 10, 0)).toBeNull();
  });

  test("about one label every 72 pixels", () => {
    expect(labelEvery(100, 720)).toBe(10);
    expect(labelEvery(5, 720)).toBe(1);
    expect(labelEvery(100, 10)).toBe(100);
  });

  test("a sparkline bridges a short gap with a straight line and leaves a long one", () => {
    expect(bridge([0, null, null, 3])).toEqual([0, 1, 2, 3]);
    expect(bridge([0, null, null, null, 4])).toEqual([0, null, null, null, 4]);
    expect(bridge([null, 1, null, 3, null])).toEqual([null, 1, 2, 3, null]);
    expect(sparkPaths([1, null, 3, null, 5], 96, 28)).toHaveLength(1);
  });

  test("a sparkline needs two readings, and a flat one is a middle line", () => {
    expect(sparkPaths([1, null], 96, 28)).toEqual([]);
    const flat = sparkPaths([5, 5, 5], 96, 28);
    expect(flat).toHaveLength(1);
    expect(flat[0]).not.toContain("NaN");
    expect(sparkPaths([1, 2, null, null, null, 3, 4], 96, 28)).toHaveLength(2);
  });
});

describe("derived columns", () => {
  test("a share is known only where both parts are", () => {
    expect(percentColumn([50, null, 10, 5], [100, 100, null, 0])).toEqual([50, null, null, null]);
  });

  test("answered requests are all less the errors, never negative, and a gap stays a gap", () => {
    expect(okColumn([10, null, 2], [1, 0, 5], [2, 0, 0])).toEqual([7, null, 0]);
  });

  test("a column has values when any moment does, and a bar is a share of the largest", () => {
    expect(hasValues([null, 0])).toBe(true);
    expect(hasValues([null, null])).toBe(false);
    expect(widthOf(5, 10)).toBe(50);
    expect(widthOf(50, 10)).toBe(100);
    expect(widthOf(1, 0)).toBe(0);
  });
});

describe("the address of the page", () => {
  test("defaults and what is not understood are left out", () => {
    expect(parseServerSearch({})).toEqual({});
    expect(parseServerSearch({ tab: "overview", range: "1h", level: "debug" })).toEqual({});
    expect(parseServerSearch({ tab: "nope", range: "1y", instance: "x", level: "loud" })).toEqual(
      {},
    );
  });

  test("a view is kept whole", () => {
    const id = "00000000-0000-7000-8000-0000000000a1";
    expect(
      parseServerSearch({ tab: "logs", range: "7d", instance: id, level: "error", q: "  /api  " }),
    ).toEqual({ tab: "logs", range: "7d", instance: id, level: "error", q: "/api" });
  });

  test("a change merges, and an empty value leaves the address", () => {
    const now = parseServerSearch({ tab: "logs", level: "warn", q: "x" });
    expect(withServerSearch(now, { level: undefined })).toEqual({ tab: "logs", q: "x" });
    expect(withServerSearch(now, { tab: "traffic", q: "" })).toEqual({
      tab: "traffic",
      level: "warn",
    });
  });
});
