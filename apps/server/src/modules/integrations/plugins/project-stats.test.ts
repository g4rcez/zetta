import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { projectStatsPlugin } from "./project-stats";
import type { PluginContext } from "./registry";

const realFetch = globalThis.fetch;
let seen: { url: URL; authorization: string | null }[] = [];
let reply: (u: URL) => Response;
beforeAll(() => {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ url, authorization: new Headers(init?.headers).get("authorization") });
    return reply(url);
  }) as typeof fetch;
});
beforeEach(() => {
  seen = [];
  reply = () => Response.json({}, { status: 404 });
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

const ctx = (config: Record<string, string>): PluginContext => ({
  userId: "stats-test-user",
  config,
  setConfig: async () => {},
});
const BOTH = { npmUser: "ana", githubUser: "ana" };
const run = async (name: string, config: Record<string, string>, args = {}) =>
  JSON.parse(
    (await projectStatsPlugin
      .tools!.find((t) => t.name === name)!
      .handler(ctx(config), args)) as string,
  );
/** 16 days: two of 100, the week before with 2 a day, the last week with 3 a day. */
const DAYS = [100, 100, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3].map((downloads, i) => ({
  day: `2026-12-${String(i + 1).padStart(2, "0")}`,
  downloads,
}));
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

describe("npm downloads", () => {
  test("plain names share one request, scoped ones get their own, and the order is kept", async () => {
    reply = (u) =>
      u.pathname.endsWith("/@ana/ui")
        ? Response.json({ package: "@ana/ui", downloads: DAYS })
        : Response.json({ mask: { downloads: DAYS }, gone: null });
    const out = await run("npm_downloads", {}, { packages: ["mask", "@ana/ui", "gone"] });
    expect(seen.map((s) => s.url.href)).toEqual([
      "https://api.npmjs.org/downloads/range/last-month/mask,gone",
      "https://api.npmjs.org/downloads/range/last-month/@ana/ui",
    ]);
    expect(out.packages).toEqual([
      { package: "mask", last7Days: 21, previous7Days: 14, last30Days: 235, until: "2026-12-16" },
      {
        package: "@ana/ui",
        last7Days: 21,
        previous7Days: 14,
        last30Days: 235,
        until: "2026-12-16",
      },
      { package: "gone", note: "npm has no download count for it" },
    ]);
  });

  test("one plain name, which npm answers in another shape", async () => {
    reply = () => Response.json({ package: "mask", downloads: DAYS });
    const out = await run("npm_downloads", {}, { packages: ["mask"] });
    expect(out.packages[0].last7Days).toBe(21);
  });

  test("without names, the packages the user maintains, and no maintainer's e-mail", async () => {
    reply = (u) =>
      u.pathname === "/-/v1/search"
        ? Response.json({
            objects: [
              {
                downloads: { monthly: 9 },
                package: { name: "mask", maintainers: [{ email: "ana@example.invalid" }] },
              },
            ],
          })
        : Response.json({ package: "mask", downloads: DAYS });
    const out = await run("npm_downloads", BOTH);
    expect(seen[0]!.url.searchParams.get("text")).toBe("maintainer:ana");
    expect(out.maintained).toBe(1);
    expect(JSON.stringify(out)).not.toContain("example.invalid");
  });

  test("a name that is a path is refused before npm is asked", async () => {
    await expect(run("npm_downloads", {}, { packages: ["../../x"] })).rejects.toMatchObject({
      code: "INVALID_ARGS",
    });
    expect(seen).toEqual([]);
  });
});

describe("GitHub", () => {
  test("repositories: the most stars first, without forks and archived ones", async () => {
    reply = () =>
      Response.json([
        { full_name: "ana/small", stargazers_count: 1 },
        { full_name: "ana/fork", stargazers_count: 900, fork: true },
        { full_name: "ana/old", stargazers_count: 800, archived: true },
        { full_name: "ana/big", stargazers_count: 50 },
      ]);
    const out = await run("github_repos", BOTH);
    expect(out.repos.map((r: { repo: string }) => r.repo)).toEqual(["ana/big", "ana/small"]);
  });

  test("release downloads do not count checksums", async () => {
    reply = () =>
      Response.json([
        {
          tag_name: "v1.0.0",
          published_at: "2026-12-01T00:00:00Z",
          assets: [
            { name: "app.tar.gz", download_count: 4 },
            { name: "app.tar.gz.sha256", download_count: 3 },
          ],
        },
      ]);
    const out = await run("release_downloads", BOTH, { repo: "app" });
    expect(seen[0]!.url.pathname).toBe("/repos/ana/app/releases");
    expect(out.releases[0]).toMatchObject({
      downloads: 4,
      files: [{ name: "app.tar.gz", downloads: 4 }],
    });
  });

  test("traffic needs a token, and sends it only to GitHub", async () => {
    await expect(run("github_traffic", BOTH, { repo: "app" })).rejects.toMatchObject({
      code: "NOT_CONFIGURED",
    });
    expect(seen).toEqual([]);
    reply = (u) =>
      u.pathname.endsWith("/referrers")
        ? Response.json([{ referrer: "news.example.invalid", count: 8, uniques: 5 }])
        : Response.json({ count: 20, uniques: 10 });
    const out = await run(
      "github_traffic",
      { ...BOTH, githubToken: "test-token" },
      { repo: "app" },
    );
    expect(out).toMatchObject({
      repo: "ana/app",
      views: { total: 20, visitors: 10 },
      clones: { total: 20, cloners: 10 },
      referrers: [{ site: "news.example.invalid", views: 8, visitors: 5 }],
    });
    expect(new Set(seen.map((s) => `${s.url.host} ${s.authorization}`))).toEqual(
      new Set(["api.github.com Bearer test-token"]),
    );
  });

  test("a repository name cannot leave the repository's own address", async () => {
    await expect(run("release_downloads", BOTH, { repo: "ana/.." })).rejects.toMatchObject({
      code: "INVALID_ARGS",
    });
    await expect(run("release_downloads", BOTH, { repo: "a/b/c" })).rejects.toMatchObject({
      code: "INVALID_ARGS",
    });
    expect(seen).toEqual([]);
  });

  test("a refusal without a token says how to get a higher limit", async () => {
    reply = () => Response.json({}, { status: 403 });
    await expect(run("github_repos", BOTH)).rejects.toMatchObject({
      code: "FORBIDDEN",
      fix: "Without a token GitHub allows 60 requests an hour. Wait, or add a token in the plugin's settings.",
    });
  });
});

test("recently shipped: only what is inside the days asked, newest first", async () => {
  reply = (u) => {
    if (u.pathname === "/-/v1/search")
      return Response.json({
        objects: [
          { package: { name: "mask", version: "2.0.0", date: daysAgo(3) } },
          { package: { name: "stale", version: "1.0.0", date: daysAgo(90) } },
        ],
      });
    if (u.pathname === "/users/ana/repos")
      return Response.json([
        { full_name: "ana/app", pushed_at: daysAgo(1) },
        { full_name: "ana/quiet", pushed_at: daysAgo(60) },
      ]);
    return Response.json([
      { tag_name: "v3", published_at: null, draft: true },
      { tag_name: "v2", published_at: daysAgo(1), body: "Adds tabs" },
      { tag_name: "v1", published_at: daysAgo(40), body: "Old" },
    ]);
  };
  const out = await run("recently_shipped", BOTH, { days: 7 });
  expect(
    out.shipped.map((s: { name: string; version: string; notes: string }) => [
      s.name,
      s.version,
      s.notes,
    ]),
  ).toEqual([
    ["ana/app", "v2", "Adds tabs"],
    ["mask", "2.0.0", ""],
  ]);
  expect(seen.some((s) => s.url.pathname.includes("quiet"))).toBe(false);
});

test("installing without any username is refused", async () => {
  await expect(projectStatsPlugin.install!(ctx({}))).rejects.toMatchObject({
    code: "INVALID_FIELD",
  });
});
