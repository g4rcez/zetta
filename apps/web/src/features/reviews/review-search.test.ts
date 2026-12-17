import { describe, expect, test } from "bun:test";
import { noteFilterOf, parseReviewSearch, withReviewSearch } from "./review-search";

describe("review search", () => {
  test("reads a version number and a note filter", () => {
    expect(parseReviewSearch({ v: "2", notes: "open" })).toEqual({ v: 2, notes: "open" });
    expect(parseReviewSearch({ v: 3, notes: "resolved" })).toEqual({ v: 3, notes: "resolved" });
  });
  test("drops what is not understood, and 'all' is not written", () => {
    expect(parseReviewSearch({ v: "0", notes: "all" })).toEqual({});
    expect(parseReviewSearch({ v: "x", notes: 5 })).toEqual({});
    expect(parseReviewSearch({ v: "1.5" })).toEqual({});
    expect(parseReviewSearch({ v: "99999" })).toEqual({});
  });
  test("the filter defaults to every note", () => {
    expect(noteFilterOf({})).toBe("all");
    expect(noteFilterOf({ notes: "open" })).toBe("open");
  });
  test("changing one keeps the other, and going back to the default leaves the address", () => {
    expect(withReviewSearch({ v: 2 }, { notes: "open" })).toEqual({ v: 2, notes: "open" });
    expect(withReviewSearch({ v: 2, notes: "open" }, { notes: "all" })).toEqual({ v: 2 });
    expect(withReviewSearch({ v: 2, notes: "open" }, { v: undefined })).toEqual({ notes: "open" });
  });
});
