import { describe, expect, test } from "bun:test";
import { parseProjectSearch, toProjectSearch, toProjectState } from "./project-filters";

describe("project filters", () => {
  test("the address keeps only what is understood, without defaults", () => {
    expect(parseProjectSearch({})).toEqual({});
    expect(parseProjectSearch({ show: "current", query: "  ", label: "" })).toEqual({});
    expect(parseProjectSearch({ show: "archived", query: " Launch ", label: "Q2" })).toEqual({
      show: "archived",
      query: "Launch",
      label: "q2",
    });
    expect(parseProjectSearch({ show: "weird", query: 3, label: ["x"] })).toEqual({});
  });
  test("state and address round-trip", () => {
    const state = toProjectState({ show: "all", query: "x" });
    expect(state).toEqual({ show: "all", query: "x", label: "" });
    expect(toProjectSearch(state)).toEqual({ show: "all", query: "x" });
    expect(toProjectSearch(toProjectState({}))).toEqual({});
  });
});
