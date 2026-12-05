import { existsSync, statSync } from "node:fs";
import { join, normalize, resolve, sep } from "node:path";
import { Elysia } from "elysia";

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Text worth compressing. Pictures, fonts and archives are compressed already. */
const COMPRESSIBLE = /\.(css|html|js|json|map|mjs|svg|txt|wasm|webmanifest|xml)$/i;
const MIN_GZIP_BYTES = 1024;

/**
 * A text file as gzip, compressed the first time it is asked for and kept until the file changes. For an install with no web server in
 * front to do it (the desktop app's own server): the app is more than a megabyte of scripts. Null when the file is too small to gain.
 */
function gzipCache() {
  const kept = new Map<string, { stamp: string; body: Uint8Array<ArrayBuffer> | null }>();
  return async (path: string) => {
    const info = statSync(path);
    const stamp = `${info.mtimeMs}:${info.size}`;
    let hit = kept.get(path);
    if (hit?.stamp !== stamp) {
      const body = info.size < MIN_GZIP_BYTES ? null : Bun.gzipSync(await Bun.file(path).bytes());
      hit = { stamp, body };
      kept.set(path, hit);
    }
    return hit.body;
  };
}

/** What a request path maps to inside `root`, or null when it would leave the folder. */
export function resolveWebFile(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const base = resolve(root);
  const target = resolve(join(base, normalize(decoded)));
  return target === base || target.startsWith(base + sep) ? target : null;
}

/**
 * Serves a built web app (`apps/web/dist`) from the server itself, so one address holds both the UI and the API: first-party cookies, no
 * CORS. Used by the desktop app's own server; the Docker install keeps its nginx.
 * It is registered for every method at `/*`, the least specific path there is, so any route that names a path (including an
 * `.all("/api/auth/*")`) wins over it; a `GET /*` would win over that one for GET requests and break the sign-in API. `/api/*` is never
 * answered with the page (a wrong API path stays a 404, not HTML). A path with no file, and no extension, gets `index.html` so the web
 * app's own router can handle it.
 */
export function webStaticRoutes(root: string) {
  const dir = resolve(root);
  const index = join(dir, "index.html");
  if (!existsSync(index)) throw new Error(`ZETTA_WEB_DIST has no index.html: ${dir}`);
  const gzipped = gzipCache();
  /** The file as it goes out: gzipped when it is text and the client accepts that. */
  const send = async (path: string, request: Request, cache: string) => {
    const file = Bun.file(path);
    const headers: Record<string, string> = { "cache-control": cache };
    if (COMPRESSIBLE.test(path)) {
      headers.vary = "Accept-Encoding";
      if (
        request.method === "GET" &&
        /\bgzip\b/.test(request.headers.get("accept-encoding") ?? "")
      ) {
        const body = await gzipped(path);
        if (body)
          return new Response(body, {
            headers: { ...headers, "content-type": file.type, "content-encoding": "gzip" },
          });
      }
    }
    return new Response(file, { headers });
  };
  return new Elysia({ name: "web-static" }).all("/*", ({ request, status }) => {
    if (request.method !== "GET" && request.method !== "HEAD") return status(404);
    const { pathname } = new URL(request.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) return status(404);
    const target = resolveWebFile(dir, pathname);
    if (!target) return status(404);
    // Built assets carry a content hash in their name: they never change under the same address.
    if (isFile(target))
      return send(
        target,
        request,
        pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      );
    if (/\.[A-Za-z0-9]+$/.test(pathname)) return status(404);
    return send(index, request, "no-cache");
  });
}
