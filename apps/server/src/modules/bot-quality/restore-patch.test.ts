import { expect, test } from "bun:test";
import { restorePatch } from "./service";

const saved = (visibility: string) => ({ name: "Support", instructions: "Be brief.", visibility });

test("a version taken while the bot was shared with some people leaves its visibility alone", () => {
  const patch = restorePatch(saved("people"));
  expect(patch).toEqual({ name: "Support", instructions: "Be brief." });
  expect("visibility" in patch).toBe(false);
});

test("private and team versions still bring their visibility back", () => {
  expect(restorePatch(saved("private")).visibility).toBe("private");
  expect(restorePatch(saved("team")).visibility).toBe("team");
});

test("a version from before visibility was kept restores the rest", () => {
  expect(restorePatch({ name: "Support" })).toEqual({ name: "Support" });
});
