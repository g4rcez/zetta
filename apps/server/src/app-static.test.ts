// A server that serves the web app answers hundreds of files per page load. None of them needs to know who is asking.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp, type AppAuth } from "./app";
import { fixtureOrigins } from "./test-support/fixtures";

const dist = mkdtempSync(join(tmpdir(), "zetta-static-"));
mkdirSync(join(dist, "assets"));
writeFileSync(join(dist, "index.html"), "<!doctype html><title>x</title>");
writeFileSync(join(dist, "assets", "app-1a2b.js"), "export const a = 1;");
afterAll(() => rmSync(dist, { recursive: true, force: true }));

describe("who a request is", () => {
  const lookups: string[] = [];
  let path = "";
  const auth: AppAuth = {
    api: {
      async getSession() {
        lookups.push(path);
        return null;
      },
    },
    handler: () => new Response("n/a"),
  };
  const app = createApp({ auth, ...fixtureOrigins, webDist: dist, drain: () => {} });
  const get = async (p: string) => {
    path = p;
    const res = await app.handle(
      new Request(`http://localhost${p}`, { headers: { cookie: "session=x" } }),
    );
    await res.arrayBuffer();
    return res.status;
  };

  test("is not looked up for the page or its files", async () => {
    for (const p of ["/", "/dashboard", "/assets/app-1a2b.js", "/missing.js"]) await get(p);
    expect(lookups).toEqual([]);
  });

  test("is looked up for an API request", async () => {
    lookups.length = 0;
    await get("/api/anything");
    expect(lookups).toEqual(["/api/anything"]);
  });
});
