import { describe, expect, test } from "bun:test";
import { mentionsAsText, mentionsExcerpt, mentionToken } from "./mentions";

const dev = mentionToken("bot", "0192f000-0000-7000-8000-00000000000a", "Dev");

describe("mentionsExcerpt", () => {
  test("a short text is kept as it is", () => {
    expect(mentionsExcerpt(`ask ${dev} today`, 300)).toBe(`ask ${dev} today`);
  });
  test("a long text is cut to the length", () => {
    expect(mentionsExcerpt("a".repeat(400), 300)).toBe("a".repeat(300));
  });
  test("a cut inside a mention drops the whole mention, never half of its link", () => {
    const text = `${"a".repeat(290)} ${dev} and more`;
    const cut = mentionsExcerpt(text, 300);
    expect(cut).toBe(`${"a".repeat(290)} `);
    expect(mentionsAsText(cut)).not.toContain("](");
  });
  test("a mention that fits stays", () => {
    const text = `${dev} ${"a".repeat(400)}`;
    expect(mentionsAsText(mentionsExcerpt(text, 300)).startsWith("@Dev ")).toBe(true);
  });
  test("an emoji is not cut in half", () => {
    const cut = mentionsExcerpt(`${"a".repeat(299)}😀 tail`, 300);
    expect(cut).toBe("a".repeat(299));
  });
});
