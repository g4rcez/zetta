import { describe, expect, test } from "bun:test";

import { previewText } from "./last-messages";

describe("previewText", () => {
  test("markdown becomes one line of plain text", () => {
    expect(previewText("## Done\n\n- **two** replies\n- `inbox` at zero")).toBe(
      "Done two replies inbox at zero",
    );
  });

  test("mention tokens and links keep their words", () => {
    expect(previewText("[@Writer](bot:0192) see [the notes](https://example.invalid/n)")).toBe(
      "@Writer see the notes",
    );
  });

  test("fenced blocks are dropped, also one cut off by the read limit", () => {
    expect(previewText('Sent it.\n```zetta:ui\n{"a":1}\n```')).toBe("Sent it.");
    expect(previewText('```zetta:discussion\n{"action":')).toBe("");
  });

  test("a long message is cut without splitting an emoji", () => {
    const out = previewText("😀".repeat(200));
    expect(Array.from(out)).toHaveLength(140);
    expect(out.endsWith("😀…")).toBe(true);
  });
});
