import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");
const rule = (selector: string) => {
  const start = css.indexOf(`${selector} {`);
  return start < 0 ? "" : css.slice(start, css.indexOf("}", start));
};

// Streamdown draws a link as a <button> when it asks before leaving the app, and every button is `user-select: none` for the app's own
// controls. A link in a message is text: without this rule a drag across it skips the address and it cannot be copied.
test("the text of a link in a message can be selected", () => {
  expect(css).toMatch(/button,\s*summary,\s*\[role="button"\] \{[^}]*user-select: none/);
  const link = rule('.chat-response [data-streamdown="link"]');
  expect(link).toContain("user-select: text");
  expect(link).toContain("-webkit-user-select: text");
});
