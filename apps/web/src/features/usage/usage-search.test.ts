import { expect, test } from "bun:test";

import { barsOf, parseUsageSearch, viewOf, withUsageSearch } from "./usage-search";

test("the plain address is my usage of the last 30 days by bot, and defaults never show in it", () => {
  expect(parseUsageSearch({})).toEqual({});
  expect(parseUsageSearch({ period: "30d", bars: "day", group: "bot", scope: "mine" })).toEqual({});
  expect(parseUsageSearch({ period: "90d", bars: "week" })).toEqual({ period: "90d" });
  expect(parseUsageSearch({ period: "12m", bars: "month" })).toEqual({ period: "12m" });
});

test("what is not understood is dropped", () => {
  expect(
    parseUsageSearch({ period: "1y", bars: "hour", group: "team", scope: "yes", x: 1 }),
  ).toEqual({});
  expect(parseUsageSearch({ period: 7, scope: true })).toEqual({});
});

test("a chosen view is kept", () => {
  expect(parseUsageSearch({ period: "7d", bars: "week", group: "model", scope: "all" })).toEqual({
    period: "7d",
    bars: "week",
    group: "model",
    scope: "all",
  });
});

test("by person is only for everyone's usage", () => {
  expect(parseUsageSearch({ group: "person" })).toEqual({});
  expect(parseUsageSearch({ group: "person", scope: "all" })).toEqual({
    group: "person",
    scope: "all",
  });
  // Going back to my usage drops it.
  expect(withUsageSearch({ group: "person", scope: "all" }, { scope: undefined })).toEqual({});
});

test("the bars follow the period until one is chosen", () => {
  expect(barsOf({})).toBe("day");
  expect(barsOf({ period: "90d" })).toBe("week");
  expect(barsOf({ period: "12m" })).toBe("month");
  expect(barsOf({ period: "12m", bars: "week" })).toBe("week");
  // A choice that equals the new period's default leaves the address.
  expect(withUsageSearch({ bars: "week" }, { period: "90d" })).toEqual({ period: "90d" });
});

test("a person who is not an admin always gets their own usage", () => {
  expect(viewOf({ scope: "all", group: "person" }, false)).toEqual({
    period: "30d",
    bars: "day",
    group: "bot",
    scope: "mine",
  });
  expect(viewOf({ scope: "all", group: "person" }, true).scope).toBe("all");
  expect(viewOf({ scope: "all", group: "person" }, true).group).toBe("person");
});
