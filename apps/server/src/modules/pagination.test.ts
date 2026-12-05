import { describe, expect, test } from "bun:test";
import { sql } from "@zetta/db/query";
import { z } from "zod";
import { keyset, pageArray, pageQuery } from "./pagination";

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const ID = "01a24342-81bf-717e-a683-6540da3820ab";

describe("pageQuery", () => {
  test("defaults to 50 and reads strings", () => {
    expect(pageQuery.parse({})).toEqual({ limit: 50 });
    expect(pageQuery.parse({ limit: "100", cursor: "abc" })).toEqual({
      limit: 100,
      cursor: "abc",
    });
  });
  test("refuses a limit outside 1 to 100", () => {
    for (const limit of ["0", "101", "1.5", "", "all"])
      expect(() => pageQuery.parse({ limit })).toThrow(z.ZodError);
  });
});

describe("pageArray", () => {
  const all = Array.from({ length: 120 }, (_, i) => i);
  test("walks every item once, at most 100 a page", () => {
    const seen: number[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = pageArray(all, { cursor, limit: 500 });
      expect(page.items.length).toBeLessThanOrEqual(100);
      seen.push(...page.items);
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor);
    expect(seen).toEqual(all);
    expect(pages).toBe(2);
  });
  test("an exact page has no next one", () => {
    expect(pageArray([1, 2], { limit: 2 })).toEqual({ items: [1, 2], nextCursor: null });
    expect(pageArray([], {})).toEqual({ items: [], nextCursor: null });
  });
  test("a cursor that cannot be read is a ZodError", () => {
    for (const cursor of ["nonsense", encode({ v: 2, o: 0 }), encode({ v: 1, o: -1 })])
      expect(() => pageArray(all, { cursor })).toThrow(z.ZodError);
  });
});

describe("keyset", () => {
  const keys = [
    { expr: sql`t.updated_at`, type: "timestamptz" as const },
    { expr: sql`t.id`, type: "uuid" as const },
  ];
  const time = "2026-12-05 05:47:51.519123+00";
  test("carries the position of the last row and strips it from the items", () => {
    const k = keyset(keys, "desc", { limit: 2 });
    expect(k.after).toBeUndefined();
    expect(k.limit).toBe(3);
    const rows = [1, 2, 3].map((n) => ({ n, cursorKey: [time, ID] }));
    const page = k.page(rows);
    expect(page.items).toEqual([{ n: 1 }, { n: 2 }]);
    expect(keyset(keys, "desc", { cursor: page.nextCursor!, limit: 2 }).after).toBeDefined();
    expect(k.page(rows.slice(0, 2)).nextCursor).toBeNull();
  });
  test("refuses a value that the database could not cast", () => {
    for (const k of [["yesterday", ID], [time, "1"], [time], [time, ID, ID]])
      expect(() => keyset(keys, "desc", { cursor: encode({ v: 1, s: "", k }) })).toThrow(
        z.ZodError,
      );
  });
  test("refuses a cursor made for another sort", () => {
    const cursor = encode({ v: 1, s: "created", k: [time, ID] });
    expect(() => keyset(keys, "desc", { cursor }, "updated")).toThrow(z.ZodError);
    expect(keyset(keys, "desc", { cursor }, "created").after).toBeDefined();
  });
  test("an offset cursor is not a keyset cursor", () => {
    const cursor = pageArray([1, 2], { limit: 1 }).nextCursor!;
    expect(() => keyset(keys, "desc", { cursor })).toThrow(z.ZodError);
  });
});
