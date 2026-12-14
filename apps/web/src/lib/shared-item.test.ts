import { expect, test } from "bun:test";

import { heldShare, holdShare, onHeldShare, takeHeldShare, withSharedText } from "./shared-item";

test("a share is held until one box takes it, and an empty one is not held", () => {
  let told = 0;
  const stop = onHeldShare(() => told++);
  holdShare({ text: "  ", files: [] });
  expect(heldShare()).toBeNull();
  const share = { text: "https://example.invalid/a", files: [] };
  holdShare(share);
  expect(heldShare()).toBe(share);
  expect(takeHeldShare()).toBe(share);
  expect(takeHeldShare()).toBeNull();
  expect(told).toBe(3);
  stop();
});

test("shared text goes under what was already written", () => {
  expect(withSharedText("", "a link")).toBe("a link");
  expect(withSharedText("look at this \n", "a link")).toBe("look at this\n\na link");
  expect(withSharedText("kept", "  ")).toBe("kept");
});
