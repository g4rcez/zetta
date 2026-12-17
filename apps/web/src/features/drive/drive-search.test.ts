import { describe, expect, test } from "bun:test";
import { driveQuery, parseDriveSearch, withDriveSearch } from "./drive-search";

const ID = "0190aaaa-0000-7000-8000-000000000001";

describe("drive search", () => {
  test("keeps what it understands and drops the rest", () => {
    expect(parseDriveSearch({ folder: ID, q: "  plan " })).toEqual({ folder: ID, q: "plan" });
    expect(parseDriveSearch({ folder: "../etc", q: "  ", trash: "yes" })).toEqual({});
    expect(parseDriveSearch({ folder: 4, q: 4 })).toEqual({});
  });
  test("the trash is its own view: a folder or a search has no meaning there", () => {
    expect(parseDriveSearch({ trash: "1", folder: ID, q: "x" })).toEqual({ trash: "1" });
  });
  test("a long search is cut", () => {
    expect(parseDriveSearch({ q: "x".repeat(500) }).q).toHaveLength(200);
  });
  test("a field set to undefined leaves the address", () => {
    expect(withDriveSearch({ folder: ID, q: "a" }, { folder: undefined })).toEqual({ q: "a" });
    expect(withDriveSearch({ folder: ID }, { q: "plan" })).toEqual({ folder: ID, q: "plan" });
  });
  test("the list is asked with the server's names", () => {
    expect(driveQuery({ folder: ID, q: "a" })).toEqual({ parent: ID, q: "a" });
    expect(driveQuery({ trash: "1" })).toEqual({ trash: "1" });
    expect(driveQuery({})).toEqual({});
  });
});
