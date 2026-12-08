import { describe, expect, test } from "bun:test";
import { canvasFilters, parseCanvasSearch, withCanvasSearch } from "./canvas-filters";

describe("the filters of the canvas list in the address", () => {
  test("a scope and a text are understood; the default scope is left out", () => {
    expect(parseCanvasSearch({ scope: "mine", q: "plan" })).toEqual({ scope: "mine", q: "plan" });
    expect(parseCanvasSearch({ scope: "all" })).toEqual({});
    expect(parseCanvasSearch({})).toEqual({});
  });

  test("what is not understood is dropped, and the text is trimmed and bounded", () => {
    expect(parseCanvasSearch({ scope: "everyone", q: 5 })).toEqual({});
    expect(parseCanvasSearch({ q: "   " })).toEqual({});
    expect(parseCanvasSearch({ q: `  ${"x".repeat(500)}  ` }).q).toHaveLength(200);
  });

  test("the list loads with a value for every filter", () => {
    expect(canvasFilters({})).toEqual({ scope: "all", q: "" });
    expect(canvasFilters({ scope: "shared", q: "a" })).toEqual({ scope: "shared", q: "a" });
  });

  test("a change goes over what is there, and clearing one takes it out of the address", () => {
    expect(withCanvasSearch({ scope: "mine" }, { q: "x" })).toEqual({ scope: "mine", q: "x" });
    expect(withCanvasSearch({ scope: "mine", q: "x" }, { scope: undefined })).toEqual({ q: "x" });
    expect(withCanvasSearch({ q: "x" }, { q: "" })).toEqual({});
  });
});
