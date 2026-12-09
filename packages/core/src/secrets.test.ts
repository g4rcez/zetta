import { describe, expect, test } from "bun:test";
import { hasKeyFormat, looksSecret } from "./secrets";

describe("looksSecret", () => {
  test("flags tokens, keys and passwords people paste", () => {
    expect(looksSecret("here: ghp_abcdefghijklmnopqrstuvwx")).toBe(true);
    expect(looksSecret("my token github_pat_11AAAAAAA0_bbbbbbbbbbbbbbbbbbbb")).toBe(true);
    expect(looksSecret("my key sk-test-abcdefghijklmnop1234")).toBe(true);
    expect(looksSecret("password: hunter22!")).toBe(true);
    expect(looksSecret("-----BEGIN RSA PRIVATE KEY-----")).toBe(true);
  });

  test("leaves ordinary messages alone", () => {
    expect(looksSecret("Please read my unread email")).toBe(false);
    expect(looksSecret("The token field is empty")).toBe(false);
  });
});

describe("hasKeyFormat", () => {
  test("flags credential formats in code", () => {
    expect(hasKeyFormat("KEY = 'sk-test-abcdefghijklmnop1234'")).toBe(true);
    expect(hasKeyFormat("-----BEGIN PRIVATE KEY-----")).toBe(true);
  });

  test("leaves hashes and token assignments in scripts alone", () => {
    expect(hasKeyFormat("token = os.environ.get('GITHUB_TOKEN')")).toBe(false);
    expect(hasKeyFormat("commit 0123456789abcdef0123456789abcdef01234567")).toBe(false);
    expect(looksSecret("token = os.environ.get('GITHUB_TOKEN')")).toBe(true);
  });
});

describe("a hostile message is judged quickly", () => {
  const BUDGET_MS = 1000;
  const timeOf = (text: string, check: (t: string) => boolean) => {
    const start = performance.now();
    check(text);
    return performance.now() - start;
  };
  const inputs: [string, string][] = [
    ["dash-separated token openers", "-eyJ".repeat(50_000)],
    ["a long run after a token opener", `eyJ${"A".repeat(500_000)}`],
    ["token openers whose first part ends in a dot", "eyJAAAAAAAAAAAA.".repeat(50_000)],
    ["a long second part", `eyJ${"A".repeat(20)}.${"A".repeat(500_000)}`],
    ["the word password and spaces", "password ".repeat(50_000)],
    ["the word password and a long run of spaces", `password${" ".repeat(500_000)}`],
    ["a long run of hex digits and a letter", `${"a".repeat(500_000)}g`],
    ["private key headers", "-----BEGIN ".repeat(50_000)],
    ["provider key prefixes", "sk-".repeat(100_000)],
  ];
  for (const [name, text] of inputs) {
    test(`${name}: looksSecret and hasKeyFormat answer within the budget`, () => {
      expect(timeOf(text, looksSecret)).toBeLessThan(BUDGET_MS);
      expect(timeOf(text, hasKeyFormat)).toBeLessThan(BUDGET_MS);
    });
  }

  test("a real-looking token is still found, alone and inside text", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0LXVzZXIiLCJuYW1lIjoiVGVzdCJ9.c2lnbmF0dXJlLWZvci10ZXN0cy1vbmx5";
    expect(looksSecret(jwt)).toBe(true);
    expect(hasKeyFormat(jwt)).toBe(true);
    expect(hasKeyFormat(`Authorization: Bearer ${jwt} (sent twice)`)).toBe(true);
    expect(hasKeyFormat(`-${jwt}`)).toBe(true);
    expect(hasKeyFormat(`${"x".repeat(5000)}-${jwt}`)).toBe(true);
    expect(hasKeyFormat(jwt.split(".").slice(0, 2).join("."))).toBe(false);
  });

  /** The formats as they were written before the token test was made linear: the code must say the same on any input. */
  const ORIGINAL_FORMATS = [
    /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bgh[pousr]_[A-Za-z0-9]{20,}/,
    /\bgithub_pat_[A-Za-z0-9_]{20,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  ];
  test("hasKeyFormat agrees with the original expressions on random short inputs", () => {
    let seed = 20261209;
    const next = (n: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % n;
    };
    const pieces = [
      "eyJ",
      "-",
      ".",
      "_",
      "A",
      "AAAAAAAAAA",
      "AAAAAAAAAAAAAA",
      "x",
      " ",
      "eyJAAAAAAAAAAAA",
      "9",
      "=",
      "é",
      "sk-",
      "ghp_",
    ];
    let found = 0;
    for (let i = 0; i < 30_000; i++) {
      const text = Array.from({ length: 1 + next(14) }, () => pieces[next(pieces.length)]).join("");
      const expected = ORIGINAL_FORMATS.some((r) => r.test(text));
      if (expected) found++;
      expect(hasKeyFormat(text)).toBe(expected);
    }
    expect(found).toBeGreaterThan(500);
  });
});
