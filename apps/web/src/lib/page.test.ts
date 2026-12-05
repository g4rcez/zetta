import { afterEach, describe, expect, test } from "bun:test";

import {
  fetchAllPages,
  flatItems,
  mapItems,
  prependItem,
  removeItem,
  withQuery,
  type Pages,
} from "./page";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const data = (...pages: number[][]): Pages<number> => ({
  pageParams: pages.map(() => undefined),
  pages: pages.map((items) => ({ items, nextCursor: null })),
});

describe("withQuery", () => {
  test("leaves empty values out and repeats lists", () => {
    expect(withQuery("/api/x", { q: "", cursor: undefined, a: null })).toBe("/api/x");
    expect(withQuery("/api/x?k=1", { limit: 2, label: ["a b", "c"] })).toBe(
      "/api/x?k=1&limit=2&label=a+b&label=c",
    );
  });
});

describe("fetchAllPages", () => {
  test("follows the cursor until it is null, 100 at a time", async () => {
    const asked: string[] = [];
    globalThis.fetch = (async (input: Request | URL | string) => {
      const url = new URL(String(input));
      asked.push(url.search);
      return url.searchParams.get("cursor")
        ? Response.json({ items: [3], nextCursor: null })
        : Response.json({ items: [1, 2], nextCursor: "next" });
    }) as typeof fetch;
    expect(await fetchAllPages<number>("/api/x", { q: "z" })).toEqual([1, 2, 3]);
    expect(asked).toEqual(["?q=z&limit=100", "?q=z&limit=100&cursor=next"]);
  });
});

describe("cache writes", () => {
  test("read, change, remove and add across pages", () => {
    expect(flatItems(data([1], [2, 3]))).toEqual([1, 2, 3]);
    expect(flatItems<number>(undefined)).toEqual([]);
    expect(flatItems(mapItems(data([1], [2]), (n) => n * 10))).toEqual([10, 20]);
    expect(flatItems(removeItem(data([1, 2], [3]), (n) => n === 2))).toEqual([1, 3]);
    expect(flatItems(prependItem(data([1], [2]), 0))).toEqual([0, 1, 2]);
    expect(mapItems<number>(undefined, (n) => n)).toBeUndefined();
  });
});
