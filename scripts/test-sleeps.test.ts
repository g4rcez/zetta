import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SLEEP_BASELINE } from "./test-sleeps.baseline";

const root = fileURLToPath(new URL("../", import.meta.url));

// A fixed wait in a test: `setTimeout(resolve, 80)` or `Bun.sleep(60)`. Poll with `waitFor` from `@zetta/core/wait-for` instead.
// A `// fixed wait on purpose` comment explains a sleep that has to stay (it asserts that nothing happens, or simulates slow work);
// it does not exempt the sleep from the count.
const SLEEP = /setTimeout\((?:r|resolve|done|res|ok),\s*\d+|Bun\.sleep\(\d+/g;

const folders = Object.keys(SLEEP_BASELINE) as (keyof typeof SLEEP_BASELINE)[];

/** Tracked test files, or null when there is no git history to ask (a zip download). */
const trackedTestFiles = (): string[] | null => {
  try {
    const result = Bun.spawnSync(["git", "ls-files", "*.test.ts", "*.test.tsx"], { cwd: root });
    if (result.exitCode !== 0) return null;
    return new TextDecoder().decode(result.stdout).split("\n").filter(Boolean);
  } catch {
    return null;
  }
};

const countSleeps = (files: string[]): Record<string, number> => {
  const counts: Record<string, number> = Object.fromEntries(folders.map((folder) => [folder, 0]));
  for (const file of files) {
    const folder = folders.find((name) => file.startsWith(`${name}/`));
    if (!folder) continue;
    counts[folder] += readFileSync(join(root, file), "utf8").match(SLEEP)?.length ?? 0;
  }
  return counts;
};

describe("fixed sleeps in tests", () => {
  const files = trackedTestFiles();
  if (!files) {
    test.skip("git is not available here, so the sleeps are not counted", () => {});
    return;
  }
  const counts = countSleeps(files);

  for (const folder of folders) {
    test(`${folder} has no more fixed sleeps than the baseline`, () => {
      const count = counts[folder];
      const baseline = SLEEP_BASELINE[folder];
      expect(
        count,
        `${folder} has ${count} fixed sleeps in tests, the baseline is ${baseline}. Wait with waitFor from @zetta/core/wait-for instead of a fixed sleep.`,
      ).toBeLessThanOrEqual(baseline);
      expect(
        count,
        `Lower SLEEP_BASELINE['${folder}'] to ${count} so the gain is kept.`,
      ).toBeGreaterThanOrEqual(baseline);
    });
  }
});
