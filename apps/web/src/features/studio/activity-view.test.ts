import { expect, test } from "bun:test";

import { parseActivityOutcome, parseActivityView } from "./activity-view";

test("the outcome filter reads the address and drops what it does not know", () => {
  expect(parseActivityOutcome("quota")).toBe("quota");
  expect(parseActivityOutcome("problems")).toBe("problems");
  expect(parseActivityOutcome("failed")).toBe("all");
  expect(parseActivityOutcome(undefined)).toBe("all");
  expect(parseActivityView("updates")).toBe("updates");
});
