import { describe, expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";

import { readConversationsFile, type ArchiveLimits } from "./archive";
import { bytesOf, flatExport } from "./fixtures";
import { HistoryImportError } from "./parse";

const LIMITS: ArchiveLimits = { uploadBytes: 1024 * 1024, unpackedBytes: 256 * 1024, entries: 20 };
const codeOf = (work: () => unknown) => {
  try {
    work();
  } catch (e) {
    if (e instanceof HistoryImportError) return e.code;
    throw e;
  }
  return "no error";
};
const json = JSON.stringify(flatExport);

describe("the conversations file of an upload", () => {
  test("a conversations file sent as it is", () => {
    expect(readConversationsFile(bytesOf(flatExport), LIMITS)).toBe(json);
  });

  test("a zip gives its conversations file and nothing else is read", () => {
    const zip = zipSync({
      "users.json": strToU8('[{"fake":"person"}]'),
      "conversations.json": strToU8(json),
      "pictures/fake.png": new Uint8Array(2000),
    });
    expect(readConversationsFile(zip, LIMITS)).toBe(json);
  });

  test("the file is found inside a folder, and the one nearest the top wins", () => {
    const nested = zipSync({ "export/conversations.json": strToU8(json) });
    expect(readConversationsFile(nested, LIMITS)).toBe(json);
    const two = zipSync({
      "old/copy/conversations.json": strToU8("[]"),
      "conversations.json": strToU8(json),
    });
    expect(readConversationsFile(two, LIMITS)).toBe(json);
  });

  test("an entry whose name climbs out of the archive is only ever compared, and its content is returned as text", () => {
    const zip = zipSync({ "../../outside/conversations.json": strToU8(json) });
    expect(readConversationsFile(zip, LIMITS)).toBe(json);
  });

  test("a zip without a conversations file, a damaged zip and an empty upload are refused", () => {
    expect(
      codeOf(() => readConversationsFile(zipSync({ "notes.txt": strToU8("x") }), LIMITS)),
    ).toBe("NO_CONVERSATIONS_FILE");
    const zip = zipSync({ "conversations.json": strToU8(json) });
    expect(codeOf(() => readConversationsFile(zip.subarray(0, 40), LIMITS))).not.toBe("no error");
    expect(codeOf(() => readConversationsFile(new Uint8Array(0), LIMITS))).toBe("EMPTY_FILE");
    expect(codeOf(() => readConversationsFile(new Uint8Array([0xff, 0xfe, 0x00]), LIMITS))).toBe(
      "NOT_JSON",
    );
  });

  test("an upload over the size limit is refused before it is read", () => {
    expect(
      codeOf(() => readConversationsFile(new Uint8Array(LIMITS.uploadBytes + 1), LIMITS)),
    ).toBe("TOO_LARGE");
    expect(
      codeOf(() => readConversationsFile(strToU8(" ".repeat(LIMITS.unpackedBytes + 1)), LIMITS)),
    ).toBe("TOO_LARGE");
  });

  test("a decompression bomb is stopped at the unpacked limit", () => {
    // 8 MB of spaces is a few kilobytes as a zip.
    const bomb = zipSync({ "conversations.json": new Uint8Array(8 * 1024 * 1024).fill(0x20) });
    expect(bomb.length).toBeLessThan(LIMITS.uploadBytes);
    expect(codeOf(() => readConversationsFile(bomb, LIMITS))).toBe("TOO_LARGE");
  });

  test("a bomb that declares a small size is stopped by the bytes that come out", () => {
    const bomb = zipSync({ "conversations.json": new Uint8Array(8 * 1024 * 1024).fill(0x20) });
    // The unpacked size in the local file header (offset 22, four bytes) says 10 bytes.
    bomb.set([10, 0, 0, 0], 22);
    expect(codeOf(() => readConversationsFile(bomb, LIMITS))).toBe("TOO_LARGE");
    // The same lie about a file inside the limit changes nothing: the size is never trusted.
    const small = zipSync({ "conversations.json": strToU8(json) });
    small.set([1, 0, 0, 0], 22);
    expect(readConversationsFile(small, LIMITS)).toBe(json);
  });

  test("a big entry that is not the conversations file is skipped, not unpacked", () => {
    const zip = zipSync({
      "pictures/huge.bin": new Uint8Array(8 * 1024 * 1024),
      "conversations.json": strToU8(json),
    });
    expect(readConversationsFile(zip, LIMITS)).toBe(json);
  });

  test("an archive with too many entries is refused", () => {
    const many = Object.fromEntries(
      Array.from({ length: LIMITS.entries + 1 }, (_, i) => [`f${i}.txt`, strToU8("x")]),
    );
    expect(codeOf(() => readConversationsFile(zipSync(many), LIMITS))).toBe("TOO_LARGE");
  });
});
