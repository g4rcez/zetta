import { expect, test } from "bun:test";

import { readScanned } from "./scanned-text";

const text = (value: string, refused: "credentials" | "sign_in" | null = null) => ({
  kind: "text" as const,
  text: value,
  refused,
});

test("a web link shows the site it really goes to", () => {
  expect(readScanned(" https://Example.invalid/menu?table=4#top ")).toEqual({
    kind: "link",
    url: "https://example.invalid/menu?table=4#top",
    host: "example.invalid",
    warnings: [],
  });
  expect(readScanned("https://bank.invalid.evil.invalid:8443/login")).toMatchObject({
    host: "bank.invalid.evil.invalid:8443",
  });
});

test("a link that may trick the person says why", () => {
  expect(readScanned("http://example.invalid/")).toMatchObject({ warnings: ["not_encrypted"] });
  // A Cyrillic "а" in place of the Latin one.
  expect(readScanned("https://b\u0430nk.invalid/")).toMatchObject({
    host: "xn--bnk-6cd.invalid",
    warnings: ["lookalike"],
  });
  // The same address as 192.168.0.1, written as one number.
  expect(readScanned("http://3232235521/reboot")).toMatchObject({
    host: "192.168.0.1",
    warnings: ["not_encrypted", "ip_address"],
  });
  expect(readScanned("https://[::1]/")).toMatchObject({ warnings: ["ip_address"] });
});

test("only web links open: a script, a file, an app's address and the rest are text", () => {
  expect(readScanned("javascript:alert(1)")).toEqual(text("javascript:alert(1)"));
  expect(readScanned("JaVaScRiPt:alert(1)")).toEqual(text("JaVaScRiPt:alert(1)"));
  expect(readScanned("data:text/html,<script>1</script>")).toEqual(
    text("data:text/html,<script>1</script>"),
  );
  expect(readScanned("file:///etc/passwd")).toEqual(text("file:///etc/passwd"));
  expect(readScanned("intent://x#Intent;scheme=zetta;end")).toEqual(
    text("intent://x#Intent;scheme=zetta;end"),
  );
  expect(readScanned("tel:+5511900000000")).toEqual(text("tel:+5511900000000"));
  expect(readScanned("WIFI:S:casa;T:WPA;P:senha;;")).toEqual(text("WIFI:S:casa;T:WPA;P:senha;;"));
  expect(readScanned("https://")).toEqual(text("https://"));
  expect(readScanned("see https://example.invalid")).toEqual(text("see https://example.invalid"));
});

test("a user name in the address and a Zetta sign-in code never open", () => {
  const disguised = "https://bank.invalid@evil.invalid/";
  expect(readScanned(disguised)).toEqual(text(disguised, "credentials"));
  for (const pairing of [
    "https://zetta.invalid/pair#abcdefgh12345678",
    "https://zetta.invalid/pair/#abcdefgh12345678",
    "https://zetta.invalid//PAIR#abcdefgh12345678",
    "https://zetta.invalid/%70air#abcdefgh12345678",
    "https://zetta.invalid/x/../pair#abcdefgh12345678",
    "https://zetta.invalid/%E0%A4%A",
  ])
    expect(readScanned(pairing)).toEqual(text(pairing, "sign_in"));
});

test("hidden characters are made visible, and an address with one does not open", () => {
  expect(readScanned("invoice\u202Efdp.exe")).toEqual(text("invoice⟨U+202E⟩fdp.exe"));
  expect(readScanned("a\u0000b\u200Bc\r\nd")).toEqual(text("a⟨U+0000⟩b⟨U+200B⟩c\nd"));
  expect(readScanned("https://example.invalid/\u202Egpj")).toEqual(
    text("https://example.invalid/⟨U+202E⟩gpj"),
  );
  expect(readScanned("https://example.invalid\\@evil.invalid")).toEqual(
    text("https://example.invalid\\@evil.invalid"),
  );
});

test("a very long code is cut", () => {
  const read = readScanned(`https://example.invalid/${"a".repeat(9000)}`);
  expect(read.kind === "text" && read.text.length).toBe(4000);
});
