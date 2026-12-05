import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EXEMPT, LISTS } from "./list-contract-routes";

const src = join(import.meta.dir, "..");

/** Every `.get("/…")` written in a route file, as `file path` with the leading `modules/` left out. */
function routeKeys() {
  const keys: string[] = [];
  for (const file of new Glob("**/*.ts").scanSync(src)) {
    const name = file.replaceAll("\\", "/");
    if (!/(routes|app|health)\.ts$/.test(name) || /(-harness|fake)/.test(name)) continue;
    for (const match of readFileSync(join(src, file), "utf8").matchAll(
      /\.get\(\s*(["`])(\/[^"`]*)\1/g,
    ))
      keys.push(`${name.replace(/^modules\//, "")} ${match[2]}`);
  }
  return keys.toSorted();
}

describe("list contract", () => {
  const found = routeKeys();
  const known = [...LISTS, ...Object.keys(EXEMPT)];

  test("finds the route files", () => expect(found.length).toBeGreaterThan(150));

  test("every GET is a list or is exempt with a reason", () => {
    // A new GET that returns a list answers `{ items, nextCursor }` (see pagination.ts) and goes in LISTS. Anything else goes in EXEMPT.
    expect(found.filter((key) => !known.includes(key))).toEqual([]);
  });

  test("no route is in two places", () => {
    expect(known.filter((key, i) => known.indexOf(key) !== i)).toEqual([]);
  });

  test("no entry is left for a route that is gone", () => {
    expect(known.filter((key) => !found.includes(key))).toEqual([]);
  });
});
