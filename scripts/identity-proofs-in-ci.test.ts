import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("every proof the identity launcher knows is a target of the CI job", () => {
  const launcher = [
    ...read("scripts/verify-identity-auth.sh").matchAll(/^ {2}([a-z-]+)\) proof=/gm),
  ]
    .map((m) => m[1]!)
    // `browser` starts a server for manual use; it proves nothing.
    .filter((name) => name !== "browser")
    .sort();
  const ci = read(".github/workflows/ci.yml");
  const job = ci.slice(ci.indexOf("identity-proofs:"));
  const listed = /target:\s*\[([^\]]+)\]/.exec(job)?.[1];
  expect(listed, "ci.yml needs an identity-proofs job with matrix target: [...]").toBeDefined();
  const targets = listed!
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .sort();
  expect(targets).toEqual(launcher);
});
