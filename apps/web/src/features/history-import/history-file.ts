// Sends a chat history export to the server. A small file goes as it is and the server opens it. A bigger one is opened here: the
// conversations file is taken out of the archive (pictures and the rest are never sent) and goes up in parts, one request each.
// The server checks every part again; importing the same conversation twice adds nothing, so a run that stopped half way can be repeated.
import { Unzip, UnzipInflate } from "fflate";

import { ApiError, call } from "../chat/chat-client";

/** What the server answers for one import (apps/server/src/modules/history-import/service.ts `HistoryImportResult`). */
export type HistoryImportResult = {
  conversations: {
    imported: number;
    alreadyThere: number;
    skipped: { empty: number; invalid: number; overLimit: number };
  };
  messages: { imported: number; skipped: { tooLong: number; overLimit: number } };
};

/** The server's limit for one upload (`HISTORY_IMPORT_LIMITS.uploadBytes`). */
export const UPLOAD_MAX = 10 * 1024 * 1024;
/** One part, as bytes of JSON: well inside the upload limit once it is quoted inside the request. */
export const PART = { bytes: 6 * 1024 * 1024, conversations: 200 } as const;
/** The most this page unpacks in the browser's memory. */
const UNPACKED_MAX = 400 * 1024 * 1024;
const CONVERSATIONS_FILE = "conversations.json";

export const HISTORY_FILE_ERRORS = [
  "unreadable",
  "noConversationsFile",
  "notJson",
  "unknownFormat",
  "tooLarge",
] as const;
/** A file this page could not prepare. The page shows the sentence of its `code`. */
export class HistoryFileError extends Error {
  constructor(readonly code: (typeof HISTORY_FILE_ERRORS)[number]) {
    super(code);
  }
}

export const emptyResult = (): HistoryImportResult => ({
  conversations: {
    imported: 0,
    alreadyThere: 0,
    skipped: { empty: 0, invalid: 0, overLimit: 0 },
  },
  messages: { imported: 0, skipped: { tooLong: 0, overLimit: 0 } },
});

export function addResult(a: HistoryImportResult, b: HistoryImportResult): HistoryImportResult {
  return {
    conversations: {
      imported: a.conversations.imported + b.conversations.imported,
      alreadyThere: a.conversations.alreadyThere + b.conversations.alreadyThere,
      skipped: {
        empty: a.conversations.skipped.empty + b.conversations.skipped.empty,
        invalid: a.conversations.skipped.invalid + b.conversations.skipped.invalid,
        overLimit: a.conversations.skipped.overLimit + b.conversations.skipped.overLimit,
      },
    },
    messages: {
      imported: a.messages.imported + b.messages.imported,
      skipped: {
        tooLong: a.messages.skipped.tooLong + b.messages.skipped.tooLong,
        overLimit: a.messages.skipped.overLimit + b.messages.skipped.overLimit,
      },
    },
  };
}

/** The numbers the page shows. */
export const totals = (r: HistoryImportResult) => ({
  imported: r.conversations.imported,
  alreadyThere: r.conversations.alreadyThere,
  skipped:
    r.conversations.skipped.empty +
    r.conversations.skipped.invalid +
    r.conversations.skipped.overLimit,
  messages: r.messages.imported,
  messagesSkipped: r.messages.skipped.tooLong + r.messages.skipped.overLimit,
});

/**
 * The conversations of a file as parts to send: each a JSON list within the limits of one part. A single conversation bigger than a
 * part cannot be sent and is counted in `tooBig`.
 */
export function splitParts(
  list: readonly unknown[],
  limit: { bytes: number; conversations: number } = PART,
): { parts: string[]; tooBig: number } {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let tooBig = 0;
  let current: string[] = [];
  let size = 0;
  const close = () => {
    if (current.length) parts.push(`[${current.join(",")}]`);
    current = [];
    size = 0;
  };
  for (const item of list) {
    const text = JSON.stringify(item) ?? "null";
    // Two brackets, and a comma for each conversation.
    const bytes = encoder.encode(text).length + 1;
    if (bytes + 2 > limit.bytes) {
      tooBig++;
      continue;
    }
    if (size + bytes + 2 > limit.bytes || current.length >= limit.conversations) close();
    current.push(text);
    size += bytes;
  }
  close();
  return { parts, tooBig };
}

const baseName = (name: string) => name.split(/[\\/]/).at(-1) ?? "";
const depth = (name: string) => name.split(/[\\/]/).length;

/** The conversations file of an archive, read a piece at a time. Every other entry is skipped without being unpacked. */
async function unzipConversations(file: Blob): Promise<Uint8Array> {
  type Found = { depth: number; chunks: Uint8Array[]; size: number };
  const best: { file?: Found } = {};
  let total = 0;
  const zip = new Unzip((entry) => {
    if (baseName(entry.name) !== CONVERSATIONS_FILE) return;
    const mine: Found = { depth: depth(entry.name), chunks: [], size: 0 };
    entry.ondata = (err, data, final) => {
      if (err) throw err;
      total += data.length;
      if (total > UNPACKED_MAX) throw new HistoryFileError("tooLarge");
      mine.chunks.push(data);
      mine.size += data.length;
      if (final && (!best.file || mine.depth < best.file.depth)) best.file = mine;
    };
    entry.start();
  });
  zip.register(UnzipInflate);
  try {
    const reader = file.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      zip.push(value, false);
    }
    zip.push(new Uint8Array(0), true);
  } catch (e) {
    throw e instanceof HistoryFileError ? e : new HistoryFileError("unreadable");
  }
  if (!best.file) throw new HistoryFileError("noConversationsFile");
  const joined = new Uint8Array(best.file.size);
  let at = 0;
  for (const c of best.file.chunks) {
    joined.set(c, at);
    at += c.length;
  }
  return joined;
}

/** The list inside the conversations file of an export: the file itself, or the one inside the archive. Told apart by the first bytes. */
export async function readConversations(file: Blob): Promise<unknown[]> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const zipped = head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05);
  if (!zipped && file.size > UNPACKED_MAX) throw new HistoryFileError("tooLarge");
  const bytes = zipped ? await unzipConversations(file) : new Uint8Array(await file.arrayBuffer());
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new HistoryFileError("notJson");
  }
  if (!Array.isArray(value)) throw new HistoryFileError("unknownFormat");
  return value;
}

async function toBase64(file: Blob) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

const send = async (botId: string, file: { encoding: "utf8" | "base64"; content: string }) =>
  (await call<{ result: HistoryImportResult }>("/api/history-import", "POST", { botId, file }))
    .result;

/**
 * Imports the file into chats with the bot and answers the numbers of the whole file. `onProgress` says which part is going up when
 * the file goes in more than one.
 */
export async function importHistory(
  botId: string,
  file: Blob,
  onProgress?: (part: number, of: number) => void,
): Promise<HistoryImportResult> {
  if (file.size <= UPLOAD_MAX) {
    try {
      return await send(botId, { encoding: "base64", content: await toBase64(file) });
    } catch (e) {
      // A small archive may still unpack to more than the server reads at once: it then goes in parts like a big one.
      if (!(e instanceof ApiError && e.code === "TOO_LARGE")) throw e;
    }
  }
  const { parts, tooBig } = splitParts(await readConversations(file));
  let result = emptyResult();
  result.conversations.skipped.overLimit = tooBig;
  for (const [i, content] of parts.entries()) {
    onProgress?.(i + 1, parts.length);
    result = addResult(result, await send(botId, { encoding: "utf8", content }));
  }
  return result;
}
