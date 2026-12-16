// Takes the conversations file out of an uploaded export. The upload is untrusted: nothing is written to disk, entry names are only
// compared (never used as paths), every entry but the conversations file is skipped without being unpacked, and the unpacked bytes are
// counted as they come out of the inflater so a decompression bomb is stopped at the limit whatever sizes the archive declares.
import { Unzip, UnzipInflate } from "fflate";

import { HistoryImportError } from "./parse";

export type ArchiveLimits = {
  /** The upload itself. */
  uploadBytes: number;
  /** The conversations file once unpacked. */
  unpackedBytes: number;
  /** Entries of the archive (an export also carries pictures and other files, which are skipped). */
  entries: number;
};

const CONVERSATIONS_FILE = "conversations.json";
const ZIP_CHUNK = 64 * 1024;
/** Every zip starts with a local file header (`PK\x03\x04`), or is empty (`PK\x05\x06`). */
const isZip = (b: Uint8Array) =>
  b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05);

/** The last part of an entry name, whichever slash the archive uses. Only compared with the name of the conversations file. */
const baseName = (name: string) => name.split(/[\\/]/).at(-1) ?? "";
const depth = (name: string) => name.split(/[\\/]/).length;

function join(chunks: Uint8Array[], size: number) {
  const joined = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    joined.set(c, at);
    at += c.length;
  }
  return joined;
}

function unzipConversations(bytes: Uint8Array, limits: ArchiveLimits): Uint8Array {
  let entries = 0;
  let total = 0;
  // The conversations file nearest to the top of the archive wins when a folder holds another file of the same name.
  // Held in an object: it is set from a callback, which the compiler cannot follow on a plain variable.
  const best: { file?: { depth: number; chunks: Uint8Array[]; size: number } } = {};
  try {
    const zip = new Unzip((file) => {
      if (++entries > limits.entries) throw new HistoryImportError("TOO_LARGE");
      if (baseName(file.name) !== CONVERSATIONS_FILE) return; // never started, so never unpacked
      if ((file.originalSize ?? 0) > limits.unpackedBytes)
        throw new HistoryImportError("TOO_LARGE");
      const mine = { depth: depth(file.name), chunks: [] as Uint8Array[], size: 0 };
      file.ondata = (err, data, final) => {
        if (err) throw err;
        total += data.length;
        if (total > limits.unpackedBytes) throw new HistoryImportError("TOO_LARGE");
        mine.chunks.push(data);
        mine.size += data.length;
        if (!final) return;
        if (!best.file || mine.depth < best.file.depth) best.file = mine;
      };
      file.start();
    });
    zip.register(UnzipInflate);
    for (let at = 0; at < bytes.length; at += ZIP_CHUNK)
      zip.push(bytes.subarray(at, at + ZIP_CHUNK), at + ZIP_CHUNK >= bytes.length);
  } catch (e) {
    if (e instanceof HistoryImportError) throw e;
    throw new HistoryImportError("UNREADABLE_ARCHIVE");
  }
  if (!best.file) throw new HistoryImportError("NO_CONVERSATIONS_FILE");
  return join(best.file.chunks, best.file.size);
}

/**
 * The text of the conversations file of an upload: the upload itself when it is that file, or the entry named `conversations.json`
 * when it is a zip. What the upload is comes from its first bytes, never from a file name or a declared type.
 */
export function readConversationsFile(bytes: Uint8Array, limits: ArchiveLimits): string {
  if (bytes.length === 0) throw new HistoryImportError("EMPTY_FILE");
  if (bytes.length > limits.uploadBytes) throw new HistoryImportError("TOO_LARGE");
  const file = isZip(bytes) ? unzipConversations(bytes, limits) : bytes;
  if (file.length > limits.unpackedBytes) throw new HistoryImportError("TOO_LARGE");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(file);
  } catch {
    throw new HistoryImportError("NOT_JSON");
  }
}
