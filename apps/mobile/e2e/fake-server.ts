import { readFileSync } from "node:fs";
import { buildServerMeta } from "@zetta/core/server-meta";
import { CALL } from "./shell-checks";

/**
 * A stand-in for a Zetta server, for the phone app's end-to-end checks: it answers `/api/meta`, sets a sign-in cookie like the real
 * one (`Secure`, `HttpOnly`) and serves a page that tries the native channel from the main frame and from an iframe.
 * `startFakeServer` needs a certificate the simulator trusts (`bun run certs`, then the root is added to the simulator).
 */
export function startFakeServer(options: {
  port: number;
  cert: string;
  key: string;
  name: string;
}) {
  const origin = `https://localhost:${options.port}`;
  const page = (title: string, body: string) =>
    new Response(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><body>${body}`,
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );
  const server = Bun.serve({
    port: options.port,
    tls: { cert: readFileSync(options.cert), key: readFileSync(options.key) },
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/api/meta") return Response.json(buildServerMeta(origin, origin));
      if (url.pathname === "/api/whoami")
        return Response.json({ cookie: request.headers.get("cookie") ?? "" });
      if (url.pathname === "/frame")
        return page(
          "frame",
          `<script>
            (async () => {
              let answer;
              try { await (${CALL})("info"); answer = "answered"; }
              catch (error) { answer = "refused: " + (error && error.message || error); }
              parent.postMessage({ frame: answer }, "*");
            })();
          </script>`,
        );
      if (url.pathname === "/redirect-out")
        return Response.redirect("https://example.invalid/landed", 302);
      if (url.pathname === "/" || url.pathname === "/pair" || url.pathname === "/share") {
        const response = page(
          options.name,
          `<h1 id="name">${options.name}</h1>
           <a id="out" href="https://example.invalid/outside">outside</a>
           <a id="bounce" href="/redirect-out">bounce</a>
           <iframe id="frame" src="/frame"></iframe>
           <script>window.frameAnswer = null; addEventListener("message", (e) => { if (e.data && e.data.frame) window.frameAnswer = e.data.frame; });</script>`,
        );
        response.headers.append(
          "set-cookie",
          `zetta_e2e=${options.name}; Max-Age=86400; Path=/; Secure; HttpOnly; SameSite=Lax`,
        );
        return response;
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { origin, stop: () => server.stop(true) };
}
