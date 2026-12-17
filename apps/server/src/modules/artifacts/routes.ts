import { Elysia } from "elysia";
import { z } from "zod";
import { UNTRUSTED_BYTES_HEADERS, UNTRUSTED_HTML_HEADERS } from "@zetta/core/artifact-csp";
import { ARTIFACT_KINDS } from "@zetta/db/schema/artifacts";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { withDesignSystem } from "./design-system";
import {
  EXPORT_FORMATS,
  EXPORT_MIME,
  convertible,
  exportArtifact,
  exportFormats,
  type ExportFormat,
} from "./export";
import { lookCss, readLook, type Look } from "./look";
import { ARTIFACT_PINS, ARTIFACT_SORTS, ARTIFACT_VIEWS, type ArtifactStore } from "./store";
import { ArtifactFileError, MAX_ARTIFACT_BYTES } from "./storage";
import { accessFail, fail, out } from "../http-response";
import { pageQuery } from "../pagination";

/** Bigger pages are streamed as they are, without the design system. */
const MAX_HTML_STYLED = 10 * 1024 * 1024;

export type ArtifactServices = {
  access: ReturnType<typeof createIdentityAccess>;
  artifacts: ArtifactStore;
};
const query = z.object({
  botId: z.string().uuid().optional(),
  kind: z.enum(ARTIFACT_KINDS).optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(ARTIFACT_SORTS).optional(),
  view: z.enum(ARTIFACT_VIEWS).optional(),
  pins: z.enum(ARTIFACT_PINS).optional(),
  versionsOf: z.string().uuid().optional(),
  ...pageQuery.shape,
});
const pin = z.strictObject({ pinned: z.boolean() });
/** A person's upload: the file's name, and optionally the title the list shows (else the name without its extension). */
const upload = z.strictObject({
  fileName: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(200).optional(),
});

// Chrome's PDF viewer does not start inside a sandboxed document.
const PDF_SECURITY = {
  ...UNTRUSTED_BYTES_HEADERS,
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
};

export const RANGE_CHUNK = 8 * 1024 * 1024;

/** Parses a single `bytes=a-b` range. Returns undefined for no/unsupported range and null when it cannot be satisfied. */
export function byteRange(header: string | null, size: number) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!m || (m[1] === "" && m[2] === "")) return undefined;
  let start = m[1] === "" ? Math.max(size - Number(m[2]), 0) : Number(m[1]);
  const end = m[1] === "" || m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || start > end) return null;
  start = Math.max(start, 0);
  return { start, end };
}

export function createArtifactRoutes(
  { access, artifacts }: ArtifactServices,
  trustedOrigins: readonly string[],
) {
  const guard = async (request: Request) => {
    if (request.method !== "GET") {
      const origin = request.headers.get("origin");
      if (!origin || !trustedOrigins.includes(origin))
        throw Object.assign(new Error("UNTRUSTED_ORIGIN"), { untrusted: true });
    }
    return access.requireActive(request.headers);
  };
  const mapError = (e: unknown) => {
    if ((e as { untrusted?: boolean }).untrusted)
      return fail(
        403,
        "UNTRUSTED_ORIGIN",
        "Open Zetta from its trusted application and try again.",
      );
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof ArtifactFileError)
      return e.code === "TOO_LARGE"
        ? fail(413, "TOO_LARGE", "That file is too large.")
        : e.code === "IN_USE"
          ? fail(409, "IN_USE", "A review uses this file. Delete the review first.")
          : e.code === "QUOTA"
            ? fail(
                413,
                "QUOTA",
                "There is no room left for that file. Delete some artifacts first.",
              )
            : fail(400, "INVALID_REQUEST", "That file is empty or cannot be stored.");
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  };
  const id = (params: Record<string, string>) => z.string().uuid().parse(params.id);
  const run =
    (
      work: (
        c: { request: Request; params: Record<string, string> },
        actor: Awaited<ReturnType<typeof guard>>,
      ) => Promise<unknown>,
    ) =>
    async (c: { request: Request; params: Record<string, string> }) => {
      try {
        return out(await work(c, await guard(c.request)));
      } catch (e) {
        return mapError(e);
      }
    };
  return (
    new Elysia({ prefix: "/api", normalize: false })
      .get(
        "/artifacts",
        run(async ({ request }, actor) => {
          const q = query.parse(Object.fromEntries(new URL(request.url).searchParams));
          return artifacts.listPage(actor, q, q);
        }),
      )
      // A person's own file, sent as the raw body (the browser streams a File as it is) so a large video is never held in memory.
      .post(
        "/artifacts",
        async ({ request }) => {
          try {
            const actor = await guard(request);
            const q = upload.parse(Object.fromEntries(new URL(request.url).searchParams));
            if (Number(request.headers.get("content-length") ?? 0) > MAX_ARTIFACT_BYTES)
              throw new ArtifactFileError("TOO_LARGE");
            if (!request.body) throw new ArtifactFileError("INVALID");
            const row = await artifacts.upload(actor, {
              title: q.title ?? q.fileName.replace(/\.[a-z0-9]{1,8}$/i, "").slice(0, 200),
              fileName: q.fileName,
              mimeType: request.headers.get("content-type") ?? undefined,
              body: request.body,
            });
            return out({ artifact: row }, 201);
          } catch (e) {
            return mapError(e);
          }
        },
        { parse: "none" },
      )
      .get(
        "/artifacts/usage",
        run(async (_c, actor) => artifacts.usage(actor)),
      )
      .get(
        "/artifacts/:id",
        // One artifact also says which other formats it can be downloaded in and the look it carries; the list never reads a file.
        run(async ({ params }, actor) => {
          const { row, path } = await artifacts.file(actor, id(params));
          let downloads: ExportFormat[] = [];
          let look: Look | null = null;
          if (convertible(row.kind, row.size)) {
            const text = await Bun.file(path)
              .text()
              .catch(() => "");
            downloads = exportFormats(row.kind, text);
            look = readLook(text) ?? null;
          }
          return { artifact: { ...row, downloads, look } };
        }),
      )
      .get("/artifacts/:id/export/:format", async ({ request, params }) => {
        try {
          const actor = await guard(request);
          const format = z.enum(EXPORT_FORMATS).parse(params.format);
          const { row, path } = await artifacts.file(actor, id(params));
          const file = Bun.file(path);
          const bytes =
            convertible(row.kind, row.size) && (await file.exists())
              ? await exportArtifact(format, {
                  kind: row.kind,
                  title: row.title,
                  text: await file.text(),
                })
              : undefined;
          if (!bytes)
            return fail(404, "NOT_FOUND", "This artifact cannot be downloaded in that format.");
          const name = `${row.fileName.replace(/\.[a-z0-9]{1,8}$/i, "") || "artifact"}.${format}`;
          return new Response(bytes, {
            headers: {
              ...UNTRUSTED_BYTES_HEADERS,
              "content-type": EXPORT_MIME[format],
              "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
              // Made on request: a later server may write the same artifact better.
              "cache-control": "private, no-store",
            },
          });
        } catch (e) {
          return mapError(e);
        }
      })
      .patch("/artifacts/:id", async (c) => {
        try {
          const actor = await guard(c.request);
          const body = pin.parse(await c.request.json().catch(() => undefined));
          return out({ artifact: await artifacts.setPinned(actor, id(c.params), body.pinned) });
        } catch (e) {
          return mapError(e);
        }
      })
      .delete(
        "/artifacts/:id",
        run(async ({ params }, actor) => ({ artifact: await artifacts.remove(actor, id(params)) })),
      )
      .get("/artifacts/:id/content", async ({ request, params }) => {
        try {
          const actor = await guard(request);
          const { row, path } = await artifacts.file(actor, id(params));
          return await serveArtifactFile(request, row, path);
        } catch (e) {
          return mapError(e);
        }
      })
  );
}

/**
 * The answer for the bytes of one stored file: the headers that keep an untrusted page, PDF or file from running anything, a download or
 * an inline view, and byte ranges for players. Used for an artifact's own content and for a file of the workspace drive, so both are
 * served the same way.
 */
export async function serveArtifactFile(
  request: Request,
  row: { kind: string; mimeType: string; fileName: string },
  path: string,
) {
  const file = Bun.file(path);
  if (!(await file.exists())) return fail(404, "NOT_FOUND", "That file is not available.");
  const download = new URL(request.url).searchParams.get("download") === "1";
  const inline =
    row.kind === "html" ||
    row.kind === "pdf" ||
    row.kind === "image" ||
    row.kind === "video" ||
    row.kind === "audio";
  const headers: Record<string, string> = {
    ...(row.kind === "html"
      ? UNTRUSTED_HTML_HEADERS
      : row.kind === "pdf"
        ? PDF_SECURITY
        : UNTRUSTED_BYTES_HEADERS),
    // The preview CSP for a PDF has no sandbox, so a bot-declared type must not turn it into another document type.
    "content-type":
      row.kind === "binary"
        ? "application/octet-stream"
        : row.kind === "pdf"
          ? "application/pdf"
          : row.mimeType,
    "content-disposition": `${download || !inline ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(row.fileName)}`,
    "cache-control": "private, max-age=31536000, immutable",
    "accept-ranges": "bytes",
  };
  // A page shown in the preview gets the design system; a download stays byte for byte what the bot wrote.
  if (row.kind === "html" && !download && file.size <= MAX_HTML_STYLED) {
    const html = await file.text();
    return new Response(withDesignSystem(html, lookCss(readLook(html))), { headers });
  }
  const range = byteRange(request.headers.get("range"), file.size);
  if (range === null)
    return new Response(null, {
      status: 416,
      headers: { ...headers, "content-range": `bytes */${file.size}` },
    });
  if (!range) return new Response(file, { headers });
  // A range answer is at most RANGE_CHUNK bytes (RFC 9110 lets a server send less than asked; players ask for the rest). The bytes are
  // read here because Bun answers a sliced file in a Response with everything from the start offset on.
  const end = Math.min(range.end, range.start + RANGE_CHUNK - 1);
  return new Response(await file.slice(range.start, end + 1).arrayBuffer(), {
    status: 206,
    headers: {
      ...headers,
      "content-range": `bytes ${range.start}-${end}/${file.size}`,
      "content-length": String(end - range.start + 1),
    },
  });
}
