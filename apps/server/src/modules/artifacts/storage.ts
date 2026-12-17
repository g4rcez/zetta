import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream } from "node:fs";
import { chmod, mkdir, open, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dataDir } from "@zetta/core/zetta-home";
import { dirname, extname, join, resolve, sep } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ARTIFACT_KINDS, type ArtifactKind } from "@zetta/db/schema/artifacts";
import { safeUser } from "../safe-user";

export class ArtifactFileError extends Error {
  constructor(readonly code: "NOT_FOUND" | "TOO_LARGE" | "INVALID" | "QUOTA" | "IN_USE") {
    super(code);
  }
}

export const MAX_ARTIFACT_BYTES = 500 * 1024 * 1024;
/** Inline `content` travels in a chat reply, so it stays small. */
export const MAX_INLINE_BYTES = 256 * 1024;

/** Where artifacts live. Kept forever, like chat images. */
export const artifactsRoot = () => process.env.ZETTA_ARTIFACTS_ROOT || dataDir("artifacts");

/** Absolute path of a stored artifact. Content-addressed per user: the same bytes are stored once. */
export const artifactPath = (userId: string, sha256: string, root = artifactsRoot()) =>
  join(root, safeUser(userId), sha256);

const CODE = new Set(
  "ts tsx js jsx mjs cjs py rb go rs java kt c h cc cpp hpp cs php sh bash zsh sql css scss xml yaml yml toml ini diff patch".split(
    " ",
  ),
);
const BY_EXT: Record<string, ArtifactKind> = {
  html: "html",
  htm: "html",
  md: "markdown",
  markdown: "markdown",
  txt: "text",
  log: "text",
  csv: "csv",
  tsv: "csv",
  json: "json",
  pdf: "pdf",
  zip: "zip",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  svg: "image",
  avif: "image",
  mp4: "video",
  webm: "video",
  mov: "video",
  m4v: "video",
  mp3: "audio",
  wav: "audio",
  ogg: "audio",
  m4a: "audio",
};
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

/** The mime type (the bot's, when it is well formed; else guessed from the extension) and the kind the preview page draws. */
export function classify(fileName: string, declared?: string) {
  const ext = extname(fileName).slice(1).toLowerCase();
  const clean = declared?.split(";")[0]?.trim().toLowerCase();
  const mimeType =
    clean && MIME.test(clean)
      ? clean
      : Bun.file(fileName).type.split(";")[0] || "application/octet-stream";
  const fromMime: ArtifactKind | undefined = mimeType.startsWith("image/")
    ? "image"
    : mimeType.startsWith("video/")
      ? "video"
      : mimeType.startsWith("audio/")
        ? "audio"
        : mimeType === "text/html"
          ? "html"
          : mimeType === "text/markdown"
            ? "markdown"
            : mimeType === "text/csv"
              ? "csv"
              : mimeType === "application/json"
                ? "json"
                : mimeType === "application/pdf"
                  ? "pdf"
                  : mimeType === "application/zip"
                    ? "zip"
                    : undefined;
  const kind: ArtifactKind =
    fromMime ??
    BY_EXT[ext] ??
    (CODE.has(ext) ? "code" : mimeType.startsWith("text/") ? "text" : "binary");
  return { mimeType, kind };
}
export const isArtifactKind = (v: string): v is ArtifactKind =>
  (ARTIFACT_KINDS as readonly string[]).includes(v);

async function place(
  userId: string,
  sha256: string,
  root: string,
  write: (tmp: string) => Promise<void>,
) {
  const abs = artifactPath(userId, sha256, root);
  if (await Bun.file(abs).exists()) return;
  await mkdir(dirname(abs), { recursive: true, mode: 0o700 });
  await chmod(dirname(abs), 0o700).catch(() => {});
  const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`;
  try {
    await write(tmp);
    await rename(tmp, abs);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Saves text the bot sent in its reply (for bots with no code directory). */
export async function saveContent(
  userId: string,
  text: string,
  root = artifactsRoot(),
  max = MAX_INLINE_BYTES,
) {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length === 0) throw new ArtifactFileError("INVALID");
  if (bytes.length > max) throw new ArtifactFileError("TOO_LARGE");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await place(userId, sha256, root, (tmp) => writeFile(tmp, bytes, { mode: 0o600 }));
  return { sha256, size: bytes.length };
}

/**
 * Copies a file from the user's code directory into the artifact store. The path goes through realpath and must stay inside
 * the code directory, so `..` and symlinks cannot reach other files. The bytes are hashed while they are copied, with a hard size cap.
 */
export async function savePath(
  userId: string,
  rel: string,
  codeDir: string,
  root = artifactsRoot(),
) {
  // oxlint-disable-next-line no-control-regex -- rejects control characters on purpose
  if (!rel || /[\u0000-\u001f]/.test(rel)) throw new ArtifactFileError("INVALID");
  let base: string;
  let target: string;
  try {
    base = await realpath(codeDir);
    target = await realpath(resolve(base, rel));
  } catch {
    throw new ArtifactFileError("NOT_FOUND");
  }
  if (!target.startsWith(base + sep)) throw new ArtifactFileError("NOT_FOUND");
  const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => {
    throw new ArtifactFileError("NOT_FOUND");
  });
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new ArtifactFileError("NOT_FOUND");
    // O_NOFOLLOW guards only the last path component: re-resolve to catch a parent directory swapped for a symlink since the check above.
    const again = await realpath(target).catch(() => "");
    const now = again ? await stat(again).catch(() => undefined) : undefined;
    if (!again.startsWith(base + sep) || !now || now.ino !== info.ino || now.dev !== info.dev)
      throw new ArtifactFileError("NOT_FOUND");
    if (info.size > MAX_ARTIFACT_BYTES) throw new ArtifactFileError("TOO_LARGE");
    if (info.size === 0) throw new ArtifactFileError("INVALID");
    const hash = createHash("sha256");
    let size = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        size += chunk.length;
        if (size > MAX_ARTIFACT_BYTES) return done(new ArtifactFileError("TOO_LARGE"));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    // The bytes go to a temp file first: the final name is the hash, which is only known after the copy.
    const tmp = join(root, safeUser(userId), `.in-${process.pid}-${Date.now()}.tmp`);
    await mkdir(dirname(tmp), { recursive: true, mode: 0o700 });
    await chmod(dirname(tmp), 0o700).catch(() => {});
    try {
      await pipeline(
        createReadStream("", { fd: handle.fd, autoClose: false }),
        meter,
        createWriteStream(tmp, { mode: 0o600 }),
      );
      const sha256 = hash.digest("hex");
      const abs = artifactPath(userId, sha256, root);
      if (await Bun.file(abs).exists()) await rm(tmp, { force: true });
      else await rename(tmp, abs);
      return { sha256, size, fileName: target.slice(target.lastIndexOf(sep) + 1) };
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  } finally {
    await handle.close();
  }
}

/**
 * Stores bytes a person uploaded, as they arrive: hashed and counted while they go to a temp file, refused past `max`, then moved to the
 * name of their hash. Never reads the body into memory. Throws `ArtifactFileError("INVALID")` for an empty or broken upload and
 * `TOO_LARGE` past `max`. The body is read with a reader, so a client that drops the connection is an error to catch here.
 */
export async function saveStream(
  userId: string,
  body: ReadableStream<Uint8Array>,
  root = artifactsRoot(),
  max = MAX_ARTIFACT_BYTES,
) {
  const hash = createHash("sha256");
  let size = 0;
  const tmp = join(
    root,
    safeUser(userId),
    `.up-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`,
  );
  await mkdir(dirname(tmp), { recursive: true, mode: 0o700 });
  await chmod(dirname(tmp), 0o700).catch(() => {});
  const reader = body.getReader();
  const file = await open(tmp, "w", 0o600);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw new ArtifactFileError("TOO_LARGE");
      hash.update(value);
      await file.write(value);
    }
    await file.close();
    if (size === 0) throw new ArtifactFileError("INVALID");
    const sha256 = hash.digest("hex");
    const abs = artifactPath(userId, sha256, root);
    if (await Bun.file(abs).exists()) await rm(tmp, { force: true });
    else await rename(tmp, abs);
    return { sha256, size };
  } catch (e) {
    await reader.cancel().catch(() => {});
    await file.close().catch(() => {});
    await rm(tmp, { force: true });
    throw e instanceof ArtifactFileError ? e : new ArtifactFileError("INVALID");
  }
}
