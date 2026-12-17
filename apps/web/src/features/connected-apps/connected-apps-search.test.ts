import { describe, expect, test } from "bun:test";
import { parseConnectedAppsSearch, withConnectedAppsSearch } from "./connected-apps-search";

describe("connected apps search", () => {
  test("keeps what it understands and drops the rest", () => {
    expect(parseConnectedAppsSearch({ q: "  slack ", category: "communication" })).toEqual({
      q: "slack",
      category: "communication",
    });
    expect(parseConnectedAppsSearch({ q: "  ", category: "Not A Slug!" })).toEqual({});
    expect(parseConnectedAppsSearch({ q: 4, category: 4 })).toEqual({});
  });
  test("a long search is cut", () => {
    expect(parseConnectedAppsSearch({ q: "x".repeat(300) }).q).toHaveLength(60);
  });
  test("a field set to undefined leaves the address", () => {
    expect(withConnectedAppsSearch({ q: "a", category: "dev" }, { category: undefined })).toEqual({
      q: "a",
    });
  });
});
