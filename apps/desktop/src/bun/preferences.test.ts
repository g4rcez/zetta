import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPreferences, isMode } from "./preferences";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zetta-prefs-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("nothing is chosen at first; a choice is kept in a private file and survives a restart", () => {
  const file = join(root, "prefs.json");
  const prefs = createPreferences(file);
  expect(prefs.mode()).toBeUndefined();
  prefs.setMode("client");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(createPreferences(file).mode()).toBe("client");
  prefs.setMode("local");
  expect(createPreferences(file).mode()).toBe("local");
});

test("a file that cannot be read, or holds a mode nobody knows, is set aside and the person is asked again", () => {
  for (const [i, text] of ["{ nope", '{"mode":"cloud"}', "[]", "null"].entries()) {
    const file = join(root, `prefs-${i}.json`);
    writeFileSync(file, text);
    expect(createPreferences(file, () => 7).mode()).toBeUndefined();
    expect(statSync(`${file}.unreadable-7`).isFile()).toBe(true);
  }
});

test("only the two modes are modes", () => {
  expect(isMode("client")).toBe(true);
  expect(isMode("local")).toBe(true);
  expect(isMode("cloud")).toBe(false);
  expect(isMode(undefined)).toBe(false);
});
