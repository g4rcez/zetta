import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

// A workspace package that is not typechecked by scripts/verify.sh, with the reason.
const EXCLUDED_FROM_TYPECHECK: Record<string, string> = {
  "apps/desktop":
    "its check-types script runs `electrobun prepare` first, which needs the electrobun runtime",
  "apps/landing": "an Astro site: its check needs `astro check`, not tsc",
};

// A workspace package whose tests are not run by scripts/verify.sh, with the reason.
const EXCLUDED_FROM_TESTS: Record<string, string> = {};

type Workspace = { dir: string; hasCheckTypes: boolean; hasTests: boolean };

const readJson = (path: string) =>
  JSON.parse(readFileSync(join(root, path), "utf8")) as Record<string, any>;

const trackedFiles = (): string[] => {
  const result = Bun.spawnSync(["git", "ls-files"], { cwd: root });
  return new TextDecoder().decode(result.stdout).split("\n").filter(Boolean);
};

// The root package.json declares workspaces as `<folder>/*` globs; every direct child with a package.json is one.
const workspaces = (): Workspace[] => {
  const globs: string[] = readJson("package.json").workspaces.packages;
  const tracked = trackedFiles();
  const found: Workspace[] = [];
  for (const glob of globs) {
    const folder = glob.replace(/\/\*$/, "");
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      const dir = `${folder}/${entry.name}`;
      if (!entry.isDirectory() || !existsSync(join(root, dir, "package.json"))) continue;
      found.push({
        dir,
        hasCheckTypes: Boolean(readJson(`${dir}/package.json`).scripts?.["check-types"]),
        hasTests: tracked.some((file) => file.startsWith(`${dir}/`) && /\.test\.tsx?$/.test(file)),
      });
    }
  }
  return found;
};

// The two `for dir in ... ; do` lists of scripts/verify.sh: the typecheck loop and the unit-test loop.
const verifyLists = () => {
  const script = readFileSync(join(root, "scripts/verify.sh"), "utf8");
  const typecheckStep = script.indexOf('step "typecheck"');
  const testStep = script.indexOf('step "unit tests"');
  expect(typecheckStep).toBeGreaterThan(-1);
  expect(testStep).toBeGreaterThan(typecheckStep);
  const list = (section: string, name: string) => {
    const match = /for dir in ([^;\n]+); do/.exec(section);
    if (!match)
      throw new Error(`scripts/verify.sh has no \`for dir in ...; do\` loop in the ${name} step`);
    return match[1]!.trim().split(/\s+/);
  };
  return {
    typecheck: list(script.slice(typecheckStep, testStep), "typecheck"),
    tests: list(script.slice(testStep), "unit tests"),
  };
};

describe("scripts/verify.sh covers every workspace package", () => {
  const all = workspaces();
  const lists = verifyLists();

  test("finds the workspace packages", () => {
    expect(all.length).toBeGreaterThan(5);
    expect(all.map((w) => w.dir)).toContain("apps/server");
  });

  test("every package with a check-types script is typechecked", () => {
    for (const { dir, hasCheckTypes } of all) {
      if (!hasCheckTypes || dir in EXCLUDED_FROM_TYPECHECK) continue;
      expect(
        lists.typecheck,
        `${dir} has a check-types script but is not in the typecheck list of scripts/verify.sh: add it to scripts/verify.sh or to the exclusion list with a reason`,
      ).toContain(dir);
    }
  });

  test("every package with test files has its tests run", () => {
    for (const { dir, hasTests } of all) {
      if (!hasTests || dir in EXCLUDED_FROM_TESTS) continue;
      expect(
        lists.tests,
        `${dir} has test files but is not in the unit-test list of scripts/verify.sh: add it to scripts/verify.sh or to the exclusion list with a reason`,
      ).toContain(dir);
    }
  });

  test("every listed directory is a workspace package", () => {
    const known = new Set(all.map((w) => w.dir));
    for (const dir of [...lists.typecheck, ...lists.tests]) {
      expect(
        known.has(dir),
        `scripts/verify.sh lists ${dir}, which is not a workspace package`,
      ).toBe(true);
    }
  });

  test("every exclusion has a reason and names a real package", () => {
    const known = new Set(all.map((w) => w.dir));
    for (const [dir, reason] of [
      ...Object.entries(EXCLUDED_FROM_TYPECHECK),
      ...Object.entries(EXCLUDED_FROM_TESTS),
    ]) {
      expect(known.has(dir), `${dir} is in an exclusion list but is not a workspace package`).toBe(
        true,
      );
      expect(reason.trim().length, `${dir} needs a reason in its exclusion entry`).toBeGreaterThan(
        10,
      );
    }
  });

  test("an excluded package is not also listed", () => {
    for (const dir of Object.keys(EXCLUDED_FROM_TYPECHECK))
      expect(lists.typecheck).not.toContain(dir);
    for (const dir of Object.keys(EXCLUDED_FROM_TESTS)) expect(lists.tests).not.toContain(dir);
  });
});
