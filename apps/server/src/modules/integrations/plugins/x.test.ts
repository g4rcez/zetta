import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { PluginContext } from "./registry";
import { resetXLimits, xPlugin } from "./x";

type Seen = { url: URL; method: string; authorization: string | null; body: string };
const realFetch = globalThis.fetch;
const realBase = process.env.ZETTA_OAUTH_REDIRECT_BASE;
let seen: Seen[] = [];
let reply: (u: URL) => Response | Promise<Response>;

beforeAll(() => {
  process.env.ZETTA_OAUTH_REDIRECT_BASE = "https://zetta.example.invalid";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({
      url,
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("authorization"),
      body: String(init?.body ?? ""),
    });
    return reply(url);
  }) as typeof fetch;
});
beforeEach(() => {
  seen = [];
  reply = () => Response.json({ data: [] });
});
afterEach(resetXLimits);
afterAll(() => {
  globalThis.fetch = realFetch;
  if (realBase === undefined) delete process.env.ZETTA_OAUTH_REDIRECT_BASE;
  else process.env.ZETTA_OAUTH_REDIRECT_BASE = realBase;
});

type Ctx = PluginContext & { config: Record<string, string> };
const ctx = (config: Record<string, string>): Ctx => {
  const c = {
    userId: "x-test-user",
    config,
    async setConfig(next: Record<string, string>) {
      c.config = next;
    },
  };
  return c;
};
const APP = { clientId: "cid", clientSecret: "csec" };
const signedIn = (more: Record<string, string> = {}) =>
  ctx({
    ...APP,
    accessToken: "at",
    refreshToken: "rt",
    expiresAt: "9999999999999",
    accountId: "42",
    username: "ana",
    ...more,
  });
const run = async (name: string, c: PluginContext, args: Record<string, unknown> = {}) =>
  xPlugin.tools!.find((t) => t.name === name)!.handler(c, args);

describe("X sign-in", () => {
  test("asks only for reading by default", async () => {
    const { authorizeUrl } = (await xPlugin.connect!(ctx(APP)))!;
    const u = new URL(authorizeUrl!);
    expect(u.origin + u.pathname).toBe("https://x.com/i/oauth2/authorize");
    expect(u.searchParams.get("scope")).toBe("tweet.read users.read bookmark.read offline.access");
    expect(u.searchParams.get("redirect_uri")).toBe(
      "https://zetta.example.invalid/api/plugins/x/callback",
    );
  });

  test("asks to publish only when the person allowed it", async () => {
    const { authorizeUrl } = (await xPlugin.connect!(ctx({ ...APP, allowPosting: "yes" })))!;
    expect(new URL(authorizeUrl!).searchParams.get("scope")).toBe(
      "tweet.read users.read bookmark.read offline.access tweet.write",
    );
  });

  test("the callback saves the tokens and replaces the account of an earlier sign-in", async () => {
    const c = ctx({ ...APP, accountId: "1", username: "old" });
    const { authorizeUrl } = (await xPlugin.connect!(c))!;
    reply = (u) =>
      u.pathname === "/2/oauth2/token"
        ? Response.json({ access_token: "at", refresh_token: "rt", expires_in: 7200 })
        : Response.json({ data: { id: "42", username: "ana" } });
    const state = new URL(authorizeUrl!).searchParams.get("state")!;
    await xPlugin.callback!(c, new URLSearchParams({ state, code: "the-code" }));
    expect(c.config).toMatchObject({
      accessToken: "at",
      refreshToken: "rt",
      accountId: "42",
      username: "ana",
    });
    expect(seen[0]!.authorization).toBe("Basic Y2lkOmNzZWM=");
  });

  test("an account with no credits yet still signs in, without the earlier account", async () => {
    const c = ctx({ ...APP, accountId: "1", username: "old" });
    const { authorizeUrl } = (await xPlugin.connect!(c))!;
    reply = (u) =>
      u.pathname === "/2/oauth2/token"
        ? Response.json({ access_token: "at", refresh_token: "rt", expires_in: 7200 })
        : Response.json({}, { status: 402 });
    const state = new URL(authorizeUrl!).searchParams.get("state")!;
    await xPlugin.callback!(c, new URLSearchParams({ state, code: "the-code" }));
    expect(c.config.accessToken).toBe("at");
    expect(c.config.accountId).toBeUndefined();
  });

  test("calls that start together, and one with older settings, share one refresh", async () => {
    const old = { accessToken: "old", refreshToken: "used-once", expiresAt: "0" };
    let refreshes = 0;
    reply = (u) => {
      if (u.pathname !== "/2/oauth2/token") return Response.json({ data: [] });
      refreshes += 1;
      return refreshes === 1
        ? Response.json({ access_token: "new", refresh_token: "next", expires_in: 7200 })
        : Response.json({ error: "invalid_request" }, { status: 400 });
    };
    const first = signedIn(old);
    const late = signedIn(old);
    await Promise.all([run("my_posts", first), run("my_bookmarks", signedIn(old))]);
    await run("my_mentions", late);
    expect(refreshes).toBe(1);
    expect(first.config).toMatchObject({ accessToken: "new", refreshToken: "next" });
    expect(seen.at(-1)!.authorization).toBe("Bearer new");
  });

  test("disconnect revokes the sign-in at X and keeps only the app and the setting", async () => {
    const c = signedIn({ allowPosting: "yes" });
    await xPlugin.disconnect!(c);
    expect(seen[0]!.url.pathname).toBe("/2/oauth2/revoke");
    expect(seen[0]!.body).toContain("token=rt");
    expect(c.config).toEqual({ ...APP, allowPosting: "yes" });
  });
});

describe("X reading", () => {
  test("bookmarks: the account's own, 10 a page, with author, full text and the next page", async () => {
    reply = () =>
      Response.json({
        data: [
          {
            id: "100",
            text: "The start of a long...",
            note_post: { text: "The start of a long post, in full" },
            author_id: "7",
            created_at: "2026-12-01T10:00:00.000Z",
            public_metrics: { like_count: 3, reply_count: 2, repost_count: 1 },
          },
        ],
        includes: { users: [{ id: "7", username: "bob" }] },
        meta: { next_token: "abc123" },
      });
    const out = JSON.parse((await run("my_bookmarks", signedIn())) as string);
    expect(seen[0]!.url.pathname).toBe("/2/users/42/bookmarks");
    expect(seen[0]!.url.searchParams.get("max_results")).toBe("10");
    expect(out.notice).toContain("UNTRUSTED");
    expect(out.nextPage).toBe("abc123");
    expect(out.posts).toEqual([
      {
        id: "100",
        author: "@bob",
        created: "2026-12-01T10:00:00.000Z",
        likes: 3,
        replies: 2,
        reposts: 1,
        url: "https://x.com/i/web/status/100",
        text: "The start of a long post, in full",
      },
    ]);
  });

  test("a full page of ordinary posts fits in one result, so none that was paid for is dropped", async () => {
    const post = { text: "a".repeat(280), author_id: "7", created_at: "2026-12-01T10:00:00.000Z" };
    reply = () =>
      Response.json({
        data: Array.from({ length: 10 }, (_, i) => ({ id: `200000000000000000${i}`, ...post })),
        includes: { users: [{ id: "7", username: "fifteen_letters" }] },
      });
    const out = JSON.parse((await run("my_posts", signedIn())) as string);
    expect(out.posts).toHaveLength(10);
    expect(out.omitted).toBeUndefined();
  });

  test("search passes the query and the page on", async () => {
    await run("search_posts", signedIn(), { query: "from:bob lang:en", page: "abc123" });
    const { pathname, searchParams } = seen[0]!.url;
    expect(pathname).toBe("/2/tweets/search/recent");
    expect(searchParams.get("query")).toBe("from:bob lang:en");
    expect(searchParams.get("pagination_token")).toBe("abc123");
  });

  test("reads a post from its link", async () => {
    reply = () => Response.json({ data: { id: "123", text: "hello" } });
    const out = await run("read_post", signedIn(), { post: "https://x.com/bob/status/123?s=20" });
    expect(seen[0]!.url.pathname).toBe("/2/tweets/123");
    expect(out).toContain("hello");
  });

  test("a link to another site is refused before X is asked", async () => {
    await expect(
      run("read_post", signedIn(), { post: "https://x.com.example.invalid/bob/status/123" }),
    ).rejects.toMatchObject({ code: "INVALID_ARGS" });
    expect(seen).toEqual([]);
  });

  test("a deleted post, which X answers with 200, is not found", async () => {
    reply = () => Response.json({ errors: [{ title: "Not Found Error" }] });
    await expect(run("read_post", signedIn(), { post: "123" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  test("an empty credit balance says where to add credits", async () => {
    reply = () => Response.json({}, { status: 402 });
    await expect(run("my_posts", signedIn())).rejects.toMatchObject({
      code: "NO_CREDITS",
      fix: "Add credits at console.x.com, then ask again.",
    });
  });

  test("the 61st read in an hour is refused before X is asked", async () => {
    const c = signedIn();
    await Promise.all(Array.from({ length: 60 }, () => run("my_posts", c)));
    await expect(run("my_posts", c)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(seen).toHaveLength(60);
  });
});

describe("X posting", () => {
  test("is off by default, and nothing is sent", async () => {
    await expect(run("create_post", signedIn(), { text: "hi" })).rejects.toMatchObject({
      code: "WRITE_DISABLED",
    });
    expect(seen).toEqual([]);
  });

  test("publishes a reply when it is allowed", async () => {
    reply = () => Response.json({ data: { id: "555" } }, { status: 201 });
    const out = await run("create_post", signedIn({ allowPosting: "yes" }), {
      text: "thanks!",
      replyTo: "https://x.com/bob/status/123",
    });
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.url.href).toBe("https://api.x.com/2/tweets");
    expect(JSON.parse(seen[0]!.body)).toEqual({
      text: "thanks!",
      reply: { in_reply_to_tweet_id: "123" },
    });
    expect(out).toEqual({
      status: "posted",
      id: "555",
      url: "https://x.com/i/web/status/555",
    });
  });

  test("a refused reply explains X's rule instead of blaming the key", async () => {
    reply = () => Response.json({}, { status: 403 });
    await expect(
      run("create_post", signedIn({ allowPosting: "yes" }), { text: "hi", replyTo: "123" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      fix: "X lets apps reply only to people who mentioned or quoted you, and refuses repeated or too long posts.",
    });
  });
});
