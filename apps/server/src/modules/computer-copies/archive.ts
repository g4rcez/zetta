/**
 * The archive of one saved copy of a bot's computer: a tar stream (ustar, with pax records for long names and big files) compressed with
 * zstd, the format `packages/db` uses for its runtime. Written and read here, not by the system `tar`, so every rule is ours and the same
 * on every host:
 *
 * - Saving never follows a symlink. A link is kept only when its target is relative and stays inside its own folder; any other link, and
 *   sockets, pipes and devices, are left out and counted.
 * - Restoring refuses the whole archive for an entry with an absolute path, a `..` segment, an unknown part or an unknown type, and for a
 *   link that points out of its folder. Links are made last, so nothing is ever written through one.
 * - The compressed size is counted while it is written: past `cap` the write stops and the half file is removed (never truncated).
 */
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, open, readdir, readlink, rm, symlink } from "node:fs/promises";
import { posix, join, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createZstdCompress, createZstdDecompress } from "node:zlib";

/** The folders a copy holds, by the name they have inside the archive. */
export const PART_NAMES = ["files", "profile"] as const;
export type PartName = (typeof PART_NAMES)[number];

export type Part = {
  name: PartName;
  dir: string;
  /** Leaves an entry out, by its path inside the part (`a/b`, no leading slash). */
  exclude?: (rel: string, kind: "dir" | "file") => boolean;
};

export type PackResult = {
  /** Bytes of the compressed archive. */
  bytes: number;
  /** Bytes of the files read. */
  rawBytes: number;
  entries: number;
  /** Links that point out of their folder (or to an absolute path): never kept. */
  skippedLinks: number;
  /** Sockets, pipes and devices: never kept. */
  skippedOther: number;
};

export class OverCapError extends Error {
  constructor(public readonly bytes: number) {
    super("OVER_CAP");
  }
}
export class UnsafeEntryError extends Error {
  constructor(public readonly entry: string) {
    super("UNSAFE_ENTRY");
  }
}
export class BrokenArchiveError extends Error {
  constructor(reason: string) {
    super(`BROKEN_ARCHIVE: ${reason}`);
  }
}

const BLOCK = 512;
const CHUNK = 1 << 20;
const OCTAL_MAX = 8 ** 11 - 1;

/**
 * Whether a link at `rel` (inside its part) pointing at `target` stays inside the part. A backslash counts as a slash: Windows writes
 * links with it, and an archive can be restored there.
 */
export function linkStaysInside(rel: string, link: string): boolean {
  const target = link.replaceAll("\\", "/");
  if (!target || target.includes("\0") || posix.isAbsolute(target) || /^[A-Za-z]:/.test(target))
    return false;
  const resolved = posix.normalize(posix.join(posix.dirname(rel), target));
  return resolved !== ".." && !resolved.startsWith("../") && !posix.isAbsolute(resolved);
}

/**
 * The segments of a safe archive entry, the part first; undefined for an absolute path, an empty or `.`/`..` segment, a NUL, or a part
 * that is not one of `PART_NAMES`.
 */
export function entrySegments(name: string): string[] | undefined {
  if (!name || name.includes("\0") || name.startsWith("/") || /^[A-Za-z]:/.test(name))
    return undefined;
  const segments = name.replace(/\/$/, "").split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return undefined;
  if (!(PART_NAMES as readonly string[]).includes(segments[0]!)) return undefined;
  return segments;
}

function octal(buf: Buffer, at: number, width: number, value: number) {
  buf.write(`${value.toString(8).padStart(width - 1, "0")}\0`, at, width, "ascii");
}

function paxRecord(key: string, value: string) {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (Buffer.byteLength(`${len}${body}`) !== len) len = Buffer.byteLength(`${len}${body}`);
  return `${len}${body}`;
}

function header(o: {
  name: string;
  type: "0" | "2" | "5" | "x";
  size: number;
  mode: number;
  mtime: number;
  link?: string;
}) {
  const h = Buffer.alloc(BLOCK);
  h.write(o.name, 0, 100, "utf8");
  octal(h, 100, 8, o.mode & 0o7777);
  octal(h, 108, 8, 0);
  octal(h, 116, 8, 0);
  octal(h, 124, 12, Math.min(o.size, OCTAL_MAX));
  octal(h, 136, 12, Math.max(0, Math.min(Math.floor(o.mtime), OCTAL_MAX)));
  h.write("        ", 148, 8, "ascii");
  h.write(o.type, 156, 1, "ascii");
  if (o.link) h.write(o.link, 157, 100, "utf8");
  h.write("ustar\0", 257, 6, "ascii");
  h.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return h;
}

const padding = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

/** The header blocks of one entry: a pax record first when the name, the link or the size does not fit ustar. */
function entryHeader(o: {
  name: string;
  type: "0" | "2" | "5";
  size: number;
  mode: number;
  mtime: number;
  link?: string;
}): Buffer[] {
  const records: string[] = [];
  if (Buffer.byteLength(o.name) > 100) records.push(paxRecord("path", o.name));
  if (o.link && Buffer.byteLength(o.link) > 100) records.push(paxRecord("linkpath", o.link));
  if (o.size > OCTAL_MAX) records.push(paxRecord("size", String(o.size)));
  const out: Buffer[] = [];
  if (records.length) {
    const body = Buffer.from(records.join(""), "utf8");
    out.push(
      header({ name: "pax", type: "x", size: body.length, mode: 0o600, mtime: o.mtime }),
      body,
      padding(body.length),
    );
  }
  out.push(header(o));
  return out;
}

/** Reads exactly `size` bytes of a file that may change while it is read: a shorter file is padded with zeros, a longer one cut. */
async function* fileBytes(path: string, size: number): AsyncGenerator<Buffer> {
  const fh = await open(path, "r");
  try {
    let left = size;
    while (left > 0) {
      const buf = Buffer.alloc(Math.min(CHUNK, left));
      const { bytesRead } = await fh.read(buf, 0, buf.length, size - left);
      if (bytesRead === 0) {
        yield Buffer.alloc(left);
        return;
      }
      left -= bytesRead;
      yield bytesRead === buf.length ? buf : buf.subarray(0, bytesRead);
    }
  } finally {
    await fh.close();
  }
}

async function* walk(part: Part, stats: PackResult): AsyncGenerator<Buffer> {
  const root = await lstat(part.dir).catch(() => undefined);
  // The folder itself is never followed either: a part that is a link is left out like any link.
  if (!root?.isDirectory()) return;
  yield* entryHeader({
    name: `${part.name}/`,
    type: "5",
    size: 0,
    mode: root.mode,
    mtime: root.mtimeMs / 1000,
  });
  stats.entries++;
  const stack: string[] = [""];
  while (stack.length) {
    const rel = stack.pop()!;
    const names = (await readdir(join(part.dir, rel)).catch(() => [] as string[])).toSorted();
    const subdirs: string[] = [];
    for (const name of names) {
      const childRel = rel ? `${rel}/${name}` : name;
      const full = join(part.dir, childRel);
      const st = await lstat(full).catch(() => undefined);
      if (!st) continue;
      const archived = `${part.name}/${childRel}`;
      if (st.isSymbolicLink()) {
        if (part.exclude?.(childRel, "file")) continue;
        const read = await readlink(full).catch(() => "");
        // Kept with `/`, so a copy saved on Windows is the same archive as anywhere else.
        const target = sep === "\\" ? read.replaceAll("\\", "/") : read;
        if (!linkStaysInside(childRel, target)) {
          stats.skippedLinks++;
          continue;
        }
        yield* entryHeader({
          name: archived,
          type: "2",
          size: 0,
          mode: 0o777,
          mtime: st.mtimeMs / 1000,
          link: target,
        });
        stats.entries++;
      } else if (st.isDirectory()) {
        if (part.exclude?.(childRel, "dir")) continue;
        yield* entryHeader({
          name: `${archived}/`,
          type: "5",
          size: 0,
          mode: st.mode,
          mtime: st.mtimeMs / 1000,
        });
        stats.entries++;
        subdirs.push(childRel);
      } else if (st.isFile()) {
        if (part.exclude?.(childRel, "file")) continue;
        yield* entryHeader({
          name: archived,
          type: "0",
          size: st.size,
          mode: st.mode,
          mtime: st.mtimeMs / 1000,
        });
        yield* fileBytes(full, st.size);
        yield padding(st.size);
        stats.entries++;
        stats.rawBytes += st.size;
      } else stats.skippedOther++;
    }
    // Depth first, in name order.
    for (const d of subdirs.toReversed()) stack.push(d);
  }
}

async function* tarStream(parts: Part[], stats: PackResult): AsyncGenerator<Buffer> {
  for (const part of parts) yield* walk(part, stats);
  yield Buffer.alloc(BLOCK * 2);
}

/**
 * Writes `parts` to `out` as tar + zstd, with permissions 0600. Throws `OverCapError` (and leaves no file) when the compressed size passes
 * `cap` bytes.
 */
export async function pack(parts: Part[], out: string, cap: number): Promise<PackResult> {
  const stats: PackResult = { bytes: 0, rawBytes: 0, entries: 0, skippedLinks: 0, skippedOther: 0 };
  const counter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      stats.bytes += chunk.length;
      if (stats.bytes > cap) done(new OverCapError(stats.bytes));
      else done(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.from(tarStream(parts, stats)),
      createZstdCompress(),
      counter,
      createWriteStream(out, { mode: 0o600 }),
    );
  } catch (e) {
    await rm(out, { force: true });
    throw e;
  }
  return stats;
}

/** Pulls exact byte counts out of a stream of chunks. */
class Pull {
  private buf: Buffer = Buffer.alloc(0);
  constructor(private readonly it: AsyncIterator<Buffer>) {}
  private async fill(n: number) {
    while (this.buf.length < n) {
      const r = await this.it.next();
      if (r.done) throw new BrokenArchiveError("cut short");
      this.buf = this.buf.length ? Buffer.concat([this.buf, r.value]) : r.value;
    }
  }
  async take(n: number): Promise<Buffer> {
    await this.fill(n);
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }
  /** Hands `n` bytes to `sink` as they arrive, without holding them all. */
  async pipe(n: number, sink: (b: Buffer) => Promise<void>) {
    let left = n;
    while (left > 0) {
      if (!this.buf.length) await this.fill(1);
      const piece = this.buf.subarray(0, Math.min(left, this.buf.length));
      this.buf = this.buf.subarray(piece.length);
      left -= piece.length;
      await sink(piece);
    }
  }
}

const field = (h: Buffer, at: number, width: number) => {
  const raw = h.subarray(at, at + width);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? width : end).toString("utf8");
};
const octalField = (h: Buffer, at: number, width: number) => {
  const text = field(h, at, width).trim();
  if (!/^[0-7]*$/.test(text)) throw new BrokenArchiveError("bad number");
  return text ? Number.parseInt(text, 8) : 0;
};

function parsePax(body: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let at = 0;
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    if (space < 0) break;
    const len = Number(body.subarray(at, space).toString("ascii"));
    if (!Number.isInteger(len) || len <= 0 || at + len > body.length)
      throw new BrokenArchiveError("bad pax record");
    const record = body.subarray(space + 1, at + len - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    at += len;
  }
  return out;
}

/**
 * Unpacks an archive: each part into its own folder of `into` (a part with no folder there is read and checked, then dropped). Returns
 * the parts it held. Any unsafe entry refuses the whole archive with `UnsafeEntryError` before a link is made; the caller removes the
 * folders on failure, so the live folders are never touched here.
 */
export async function unpack(
  archive: string,
  into: Partial<Record<PartName, string>>,
): Promise<Set<PartName>> {
  const source = createReadStream(archive).pipe(createZstdDecompress());
  const pull = new Pull(source[Symbol.asyncIterator]() as AsyncIterator<Buffer>);
  const parts = new Set<PartName>();
  const links: { path: string; target: string }[] = [];
  let pax: Record<string, string> = {};
  try {
    for (;;) {
      const h = await pull.take(BLOCK);
      if (h.every((b) => b === 0)) break;
      let sum = 0;
      for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]!;
      if (sum !== octalField(h, 148, 8)) throw new BrokenArchiveError("bad checksum");
      const type = String.fromCharCode(h[156]!);
      const size = pax.size !== undefined ? Number(pax.size) : octalField(h, 124, 12);
      if (!Number.isSafeInteger(size) || size < 0) throw new BrokenArchiveError("bad size");
      if (type === "x") {
        pax = parsePax(await pull.take(size));
        await pull.take(padding(size).length);
        continue;
      }
      const name = pax.path ?? field(h, 0, 100);
      const link = pax.linkpath ?? field(h, 157, 100);
      pax = {};
      const segments = entrySegments(name);
      if (!segments) throw new UnsafeEntryError(name);
      const part = segments[0] as PartName;
      const base = into[part];
      const path = base ? join(base, ...segments.slice(1)) : undefined;
      const mode = octalField(h, 100, 8) & 0o777;
      parts.add(part);
      if (type === "5") {
        if (path) await mkdir(path, { recursive: true, mode: mode | 0o700 });
      } else if (type === "0" || type === "\0") {
        if (segments.length < 2) throw new UnsafeEntryError(name);
        if (!path) await pull.pipe(size, async () => {});
        else {
          await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
          const fh = await open(path, "wx", mode | 0o600);
          try {
            await pull.pipe(size, async (b) => {
              await fh.write(b);
            });
          } finally {
            await fh.close();
          }
        }
        await pull.take(padding(size).length);
      } else if (type === "2") {
        const rel = segments.slice(1).join("/");
        if (segments.length < 2 || !linkStaysInside(rel, link))
          throw new UnsafeEntryError(`${name} -> ${link}`);
        if (path) links.push({ path, target: link });
      } else throw new UnsafeEntryError(name);
    }
    // Made last: no file of the archive is ever written through a link of the archive.
    for (const l of links) {
      await mkdir(join(l.path, ".."), { recursive: true, mode: 0o700 });
      await symlink(l.target, l.path);
    }
  } finally {
    source.destroy();
  }
  return parts;
}

/** Writes an archive from raw entries with none of the checks above: only for tests that need a hostile archive. */
export async function writeRawArchive(
  out: string,
  entries: { name: string; type: "0" | "2" | "5"; data?: string; link?: string }[],
) {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.from(e.data ?? "");
    blocks.push(
      ...entryHeader({
        name: e.name,
        type: e.type,
        size: e.type === "0" ? data.length : 0,
        mode: e.type === "5" ? 0o755 : 0o644,
        mtime: 0,
        ...(e.link ? { link: e.link } : {}),
      }),
    );
    if (e.type === "0") blocks.push(data, padding(data.length));
  }
  blocks.push(Buffer.alloc(BLOCK * 2));
  await pipeline(Readable.from(blocks), createZstdCompress(), createWriteStream(out));
}
