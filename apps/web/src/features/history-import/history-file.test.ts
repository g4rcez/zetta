import { expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";

import {
  addResult,
  emptyResult,
  HistoryFileError,
  readConversations,
  splitParts,
  totals,
} from "./history-file";

const LIST = [
  { uuid: "fake-1", name: "A pretend chat", chat_messages: [{ sender: "human", text: "Hello" }] },
  { uuid: "fake-2", name: "Another pretend chat", chat_messages: [] },
];
const codeOf = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (e) {
    if (e instanceof HistoryFileError) return e.code;
    throw e;
  }
  return "no error";
};

test("the conversations are read from the file itself or from the archive around it", async () => {
  const json = JSON.stringify(LIST);
  expect(await readConversations(new Blob([json]))).toEqual(LIST);
  const zip = zipSync({
    "pictures/fake.png": new Uint8Array(5000),
    "export/conversations.json": strToU8(json),
    "users.json": strToU8("[]"),
  });
  expect(await readConversations(new Blob([zip]))).toEqual(LIST);
});

test("a file that is not an export says why", async () => {
  expect(await codeOf(readConversations(new Blob(["{ not json"])))).toBe("notJson");
  expect(await codeOf(readConversations(new Blob(['{"a":1}'])))).toBe("unknownFormat");
  const zip = zipSync({ "notes.txt": strToU8("x") });
  expect(await codeOf(readConversations(new Blob([zip])))).toBe("noConversationsFile");
  const cut = zipSync({ "conversations.json": strToU8(JSON.stringify(LIST)) }).subarray(0, 50);
  expect(await codeOf(readConversations(new Blob([cut])))).not.toBe("no error");
});

test("a long list is split into parts that are each a list within the limits", () => {
  const list = Array.from({ length: 7 }, (_, i) => ({ uuid: `fake-${i}`, text: "x".repeat(20) }));
  const byCount = splitParts(list, { bytes: 10_000, conversations: 3 });
  expect(byCount.parts.map((p) => (JSON.parse(p) as unknown[]).length)).toEqual([3, 3, 1]);
  expect(byCount.parts.flatMap((p) => JSON.parse(p) as unknown[])).toEqual(list);
  const byBytes = splitParts(list, { bytes: 100, conversations: 100 });
  expect(byBytes.parts.length).toBeGreaterThan(1);
  for (const p of byBytes.parts)
    expect(new TextEncoder().encode(p).length).toBeLessThanOrEqual(100);
  expect(byBytes.parts.flatMap((p) => JSON.parse(p) as unknown[])).toEqual(list);
  expect(byBytes.tooBig).toBe(0);
  // Bytes, not characters: an accented letter takes two.
  const accents = splitParts([{ t: "é".repeat(40) }], { bytes: 60, conversations: 10 });
  expect(accents).toEqual({ parts: [], tooBig: 1 });
});

test("a conversation bigger than a part is counted, and the others still go", () => {
  const list = [{ uuid: "small" }, { uuid: "huge", text: "x".repeat(500) }, { uuid: "small-2" }];
  const split = splitParts(list, { bytes: 100, conversations: 10 });
  expect(split.tooBig).toBe(1);
  expect(
    split.parts.flatMap((p) => JSON.parse(p) as { uuid: string }[]).map((c) => c.uuid),
  ).toEqual(["small", "small-2"]);
  expect(splitParts([])).toEqual({ parts: [], tooBig: 0 });
});

test("the numbers of several parts add up", () => {
  const one = {
    conversations: {
      imported: 2,
      alreadyThere: 1,
      skipped: { empty: 1, invalid: 0, overLimit: 2 },
    },
    messages: { imported: 9, skipped: { tooLong: 1, overLimit: 3 } },
  };
  const sum = addResult(addResult(emptyResult(), one), one);
  expect(totals(sum)).toEqual({
    imported: 4,
    alreadyThere: 2,
    skipped: 6,
    messages: 18,
    messagesSkipped: 8,
  });
});
