import { describe, expect, test } from "bun:test";
import { pairAddress, parsePairLink } from "./pair-link";

const code = "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4";

describe("a scanned QR code", () => {
  test("is a pairing link only as https://<server>/pair#<code>", () => {
    expect(parsePairLink(`https://zetta.example.invalid/pair#${code}`)).toEqual({
      origin: "https://zetta.example.invalid",
      code,
    });
    expect(parsePairLink(` https://zetta.example.invalid:8443/pair#${code}\n`)?.origin).toBe(
      "https://zetta.example.invalid:8443",
    );
  });

  test.each([
    ["plain http", `http://zetta.example.invalid/pair#${code}`],
    ["another page", `https://zetta.example.invalid/login#${code}`],
    ["a deeper path", `https://zetta.example.invalid/pair/x#${code}`],
    ["a query", `https://zetta.example.invalid/pair?next=//evil.example.invalid#${code}`],
    ["a user name", `https://user@zetta.example.invalid/pair#${code}`],
    ["no code", "https://zetta.example.invalid/pair"],
    ["a short code", "https://zetta.example.invalid/pair#abc"],
    ["a code with markup", `https://zetta.example.invalid/pair#${code}<script>`],
    ["a script", "javascript:alert(1)"],
    ["Wi-Fi", "WIFI:S:home;T:WPA;P:secret;;"],
    ["nothing", ""],
  ])("refuses %s", (_name, text) => {
    expect(parsePairLink(text)).toBeNull();
  });

  test("the address the app opens keeps the code in the fragment", () => {
    const url = new URL(pairAddress("https://zetta.example.invalid", code));
    expect([url.pathname, url.search, url.hash]).toEqual(["/pair", "", `#${code}`]);
  });
});
