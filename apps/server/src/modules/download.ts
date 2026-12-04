import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";

// What every download of a program shares: the checksum a release publishes, and writing a large file to disk while hashing it.

/** The SHA-256 a release lists for one file (`<hash>  <name>` lines). */
export function checksumFor(sums: string, name: string) {
  for (const line of sums.split("\n")) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim());
    if (m && m[2] === name) return m[1]!.toLowerCase();
  }
  return undefined;
}

/** A large download goes to disk as it arrives, never into memory; returns the SHA-256 of what was written. */
export async function saveStream(source: AsyncIterable<Uint8Array>, path: string) {
  const hash = createHash("sha256");
  await pipeline(
    source,
    async function* (chunks: AsyncIterable<Uint8Array>) {
      for await (const chunk of chunks) {
        hash.update(chunk);
        yield chunk;
      }
    },
    createWriteStream(path),
  );
  return hash.digest("hex");
}
