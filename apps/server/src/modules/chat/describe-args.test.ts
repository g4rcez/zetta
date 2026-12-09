import { describe, expect, test } from "bun:test";
import { cutText, describeArgs, TOTAL_LIMIT, VALUE_LIMIT } from "./describe-args";

describe("describeArgs", () => {
  test("shows one key: value line per argument", () => {
    expect(describeArgs({ chat: "5511900000000", text: "hello", n: 3, ok: true })).toBe(
      "chat: 5511900000000\ntext: hello\nn: 3\nok: true",
    );
  });

  test("shows nothing for no arguments", () => {
    expect(describeArgs({})).toBe("");
    expect(describeArgs(undefined)).toBe("");
    expect(describeArgs(null)).toBe("");
    expect(describeArgs("text")).toBe("");
    expect(describeArgs(["a"])).toBe("");
  });

  test("skips undefined values and keeps null", () => {
    expect(describeArgs({ a: undefined, b: null })).toBe("b: null");
  });

  test("cuts a long value with a visible count of what is left out", () => {
    const shown = describeArgs({ text: "x".repeat(VALUE_LIMIT + 25) });
    expect(shown).toBe(`text: ${"x".repeat(VALUE_LIMIT)}… 25 more characters`);
  });

  test("keeps a value at the limit whole", () => {
    expect(describeArgs({ text: "y".repeat(VALUE_LIMIT) })).toBe(
      `text: ${"y".repeat(VALUE_LIMIT)}`,
    );
  });

  test("cuts the whole text with a visible count", () => {
    const args = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`k${i}`, "z".repeat(200)]),
    );
    const shown = describeArgs(args);
    const full = Object.entries(args)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n");
    expect(shown.startsWith(full.slice(0, TOTAL_LIMIT))).toBe(true);
    expect(shown.endsWith(`… ${full.length - TOTAL_LIMIT} more characters`)).toBe(true);
    expect(shown.length).toBeLessThan(TOTAL_LIMIT + 60);
  });

  test("renders nested values as compact JSON under the same cut", () => {
    expect(describeArgs({ to: { name: "Ana", tags: ["a", "b"] } })).toBe(
      'to: {"name":"Ana","tags":["a","b"]}',
    );
    const long = describeArgs({ rows: Array.from({ length: 200 }, (_, i) => i) });
    expect(long).toContain("more characters");
    expect(long.length).toBeLessThan(VALUE_LIMIT + 60);
  });

  test("hides the value of a credential key, at any depth", () => {
    const shown = describeArgs({
      apiKey: "sk-test-123",
      api_key: "sk-test-456",
      Authorization: "Bearer sk-test-789",
      accessToken: "sk-test-abc",
      client_secret: "sk-test-def",
      password: "hunter2",
      passphrase: "correct horse",
      cookie: "sid=1",
      headers: { authorization: "Bearer sk-test-ghi", accept: "text/plain" },
      text: "hello",
    });
    expect(shown).not.toContain("sk-test");
    expect(shown).not.toContain("hunter2");
    expect(shown).not.toContain("correct horse");
    expect(shown).not.toContain("sid=1");
    expect(shown).toContain("apiKey: [hidden]");
    expect(shown).toContain("cookie: [hidden]");
    expect(shown).toContain('headers: {"authorization":"[hidden]","accept":"text/plain"}');
    expect(shown).toContain("text: hello");
  });

  test("keeps the lines of a multi-line value under its key", () => {
    expect(describeArgs({ text: "one\ntwo", next: "x" })).toBe("text: one\n  two\nnext: x");
  });
});

describe("cutText", () => {
  test("leaves a short text and cuts a long one with a count", () => {
    expect(cutText("abc", 3)).toBe("abc");
    expect(cutText("abcd", 3)).toBe("abc… 1 more characters");
  });
});
