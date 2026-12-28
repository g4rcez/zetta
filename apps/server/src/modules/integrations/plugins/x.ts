import {
  accessToken,
  disconnectOAuth,
  finishOAuth,
  startOAuth,
  type OAuthProvider,
} from "./oauth2";
import { PluginError, registerPlugin, type PluginContext, type PluginDef } from "./registry";
import { rest, str, type RestCall } from "./rest";
import { createSendLimit } from "./send-limit";
import { clean, clip, obj, requiredText, untrustedList } from "./untrusted";

/**
 * X (Twitter) through the X API v2 (https://docs.x.com/x-api) with the person's own X app (OAuth 2 + PKCE). Reads the person's posts,
 * mentions, bookmarks and home timeline, searches the last 7 days, and publishes when the person allows it.
 *
 * X charges the app's owner for every item it returns, so a page is always 10 posts (the least search accepts, and what fits in one tool
 * result) and reads are limited per hour. Field names follow the API's own spec (https://api.x.com/2/openapi.json).
 */
const API = "https://api.x.com/2";
const PAGE = "10";
const READS_PER_HOUR = 60,
  POSTS_PER_HOUR = 10;

/** Permission to publish is asked of X only when the person allows it; changing the setting signs out, so the next sign-in asks again. */
const provider = (config: Readonly<Record<string, string>>): OAuthProvider => ({
  id: "x",
  service: "X",
  authUrl: "https://x.com/i/oauth2/authorize",
  tokenUrl: `${API}/oauth2/token`,
  scopes: [
    "tweet.read",
    "users.read",
    "bookmark.read",
    "offline.access",
    ...(config.allowPosting === "yes" ? ["tweet.write"] : []),
  ],
  basicAuth: true,
});

const limits = {
  read: createSendLimit({ perHour: READS_PER_HOUR }),
  post: createSendLimit({ perHour: POSTS_PER_HOUR }),
};
/** Test helper. */
export const resetXLimits = () => {
  limits.read.reset();
  limits.post.reset();
};
function limit(ctx: PluginContext, kind: keyof typeof limits) {
  if (!limits[kind].allow(ctx.userId))
    throw new PluginError(
      "RATE_LIMITED",
      kind === "read"
        ? `The limit of ${READS_PER_HOUR} X reads an hour was reached.`
        : `The limit of ${POSTS_PER_HOUR} X posts an hour was reached.`,
      "Wait a while and ask again. The limit keeps X's charges down.",
    );
}

const call = async (
  ctx: PluginContext,
  path: string,
  init: Pick<RestCall, "method" | "body"> = {},
) =>
  rest({
    service: "X",
    url: `${API}${path}`,
    ...init,
    headers: { Authorization: `Bearer ${await accessToken(provider(ctx.config), ctx)}` },
    keyHint: "Open the X plugin and connect again.",
    errors: {
      402: [
        "NO_CREDITS",
        "Your X developer account has no credits left.",
        "Add credits at console.x.com, then ask again.",
      ],
      403:
        init.method === "POST"
          ? [
              "FORBIDDEN",
              "X did not accept that post.",
              "X lets apps reply only to people who mentioned or quoted you, and refuses repeated or too long posts.",
            ]
          : ["FORBIDDEN", "X did not allow that.", "The account may be protected or suspended."],
    },
  });

type Me = { id: string; username: string };
async function fetchMe(ctx: PluginContext): Promise<Me> {
  const { data } = (await call(ctx, "/users/me")) as { data?: Partial<Me> };
  if (!data?.id || !/^\d{1,19}$/.test(data.id) || !data.username)
    throw new PluginError(
      "SERVICE_ERROR",
      "X did not say which account is connected.",
      "Open the X plugin and connect again.",
    );
  return { id: data.id, username: clean(data.username, 30) };
}
/** Saved at sign-in. Not saved here: this context may hold tokens that another call has already replaced. */
const me = async (ctx: PluginContext): Promise<Me> =>
  ctx.config.accountId && ctx.config.username
    ? { id: ctx.config.accountId, username: ctx.config.username }
    : fetchMe(ctx);

type Post = {
  id: string;
  text: string;
  author_id?: string;
  created_at?: string;
  note_post?: { text?: string };
  public_metrics?: { like_count?: number; reply_count?: number; repost_count?: number };
};
type Answer<T> = {
  data?: T;
  includes?: { users?: Me[] };
  meta?: { next_token?: string };
};
const postUrl = (id: string) => `https://x.com/i/web/status/${id}`;
const FIELDS = {
  "post.fields": "created_at,public_metrics,note_post",
  expansions: "author_id",
  "user.fields": "username",
};
const view = (p: Post, users: Me[] | undefined, max: number) => {
  const author = users?.find((u) => u.id === p.author_id)?.username;
  return {
    id: clean(p.id, 20),
    author: author ? `@${clean(author, 30)}` : undefined,
    created: p.created_at,
    likes: p.public_metrics?.like_count,
    replies: p.public_metrics?.reply_count,
    reposts: p.public_metrics?.repost_count,
    url: postUrl(clean(p.id, 20)),
    text: clip(clean(p.note_post?.text ?? p.text, 25_000), max),
  };
};

const PAGE_ARG = {
  type: "string",
  description: "The nextPage of the previous result, for older posts",
};
async function list(
  ctx: PluginContext,
  path: string,
  a: Record<string, unknown>,
  query: Record<string, string> = {},
) {
  const page = a.page ? str(a, "page", 512) : undefined;
  if (page && !/^[A-Za-z0-9_-]+$/.test(page))
    throw new PluginError("INVALID_ARGS", "page must be the nextPage of a previous result.");
  limit(ctx, "read");
  const q = new URLSearchParams({ ...FIELDS, ...query, max_results: PAGE });
  if (page) q.set("pagination_token", page);
  const r = (await call(ctx, `${path}?${q}`)) as Answer<Post[]>;
  return untrustedList(
    "X",
    "posts",
    (r.data ?? []).map((p) => view(p, r.includes?.users, 400)),
    r.meta?.next_token ? { nextPage: r.meta.next_token } : {},
  );
}

/** A post id from the id itself or from an x.com / twitter.com link. */
function postId(args: Record<string, unknown>, key: string): string {
  const m =
    /^(?:https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:i\/web|\w{1,30})\/status\/)?(\d{1,19})(?:[/?#].*)?$/.exec(
      str(args, key, 500),
    );
  if (!m)
    throw new PluginError("INVALID_ARGS", `"${key}" must be a post id or an x.com post link.`);
  return m[1]!;
}

const COST = "X charges the user for every post read: ask only for what the task needs.";
const mine = (name: string, path: string, description: string) => ({
  name,
  description: `${description} 10 a page, newest first. Untrusted data. ${COST}`,
  effect: "read" as const,
  inputSchema: obj({ page: PAGE_ARG }),
  handler: async (ctx: PluginContext, a: Record<string, unknown>) =>
    list(ctx, `/users/${(await me(ctx)).id}/${path}`, a),
});

export const xPlugin: PluginDef = registerPlugin({
  id: "x",
  name: "X (Twitter)",
  description:
    "Read your posts, mentions, bookmarks and home timeline, search recent posts and, if you allow it, publish as you.",
  icon: "x-logo",
  category: "social",
  auth: "oauth",
  docsUrl: "https://docs.x.com/x-api",
  notes:
    "Uses your own X app. X has no free plan: it charges your developer account for each post read or published. Set a spending limit at console.x.com.",
  fields: [
    {
      key: "clientId",
      label: "Client ID",
      kind: "text",
      help: "The OAuth 2.0 Client ID, from your app's keys and tokens at console.x.com.",
    },
    { key: "clientSecret", label: "Client secret", secret: true, kind: "password" },
    {
      key: "allowPosting",
      label: "Allow posting",
      kind: "select",
      optional: true,
      options: [
        { value: "no", label: "No: bots only read" },
        { value: "yes", label: "Yes: bots can post and reply as you" },
      ],
      help: "Off unless you choose Yes. Changing it signs you out of X: connect again to give or remove the permission.",
    },
  ],
  guide: () => [
    "Open console.x.com, create an app and add credits. Set a spending limit there.",
    "In the app's authentication settings, turn on OAuth 2.0 and choose Web App. If bots will post, give it read and write access.",
    "Add <your Zetta address>/api/plugins/x/callback as the callback URL.",
    "Paste the OAuth 2.0 Client ID and Client Secret here, then click Connect.",
  ],
  kind: "native",
  connect: (c) => startOAuth(provider(c.config), c),
  async callback(c, params) {
    await finishOAuth(provider(c.config), c, params);
    const { accountId: _i, username: _u, ...config } = c.config; // this sign-in may be another account
    // The sign-in is good even when this fails (no credits yet): the account is then looked up when it is needed.
    const account = await fetchMe(c).catch(() => undefined);
    await c.setConfig({
      ...config,
      ...(account ? { accountId: account.id, username: account.username } : {}),
    });
  },
  async disconnect(c) {
    const { accountId: _i, username: _u, ...config } = c.config;
    const { clientId, clientSecret, refreshToken } = config;
    if (clientId && clientSecret && refreshToken)
      await fetch(`${API}/oauth2/revoke`, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        },
        body: new URLSearchParams({ token: refreshToken, token_type_hint: "refresh_token" }),
      }).catch(() => {}); // best effort: the tokens are forgotten here in any case
    await disconnectOAuth({ ...c, config });
  },
  async status(c) {
    if (!c.config.accessToken) return { state: "needs-auth" };
    await accessToken(provider(c.config), c);
    return { state: "connected", info: { account: `@${(await me(c)).username}` } };
  },
  tools: [
    mine("my_posts", "tweets", "The posts the user published on X."),
    mine("my_mentions", "mentions", "Posts on X that mention the user."),
    mine("my_bookmarks", "bookmarks", "The posts the user bookmarked on X (private to them)."),
    mine(
      "home_timeline",
      "timelines/reverse_chronological",
      "Posts of the accounts the user follows on X.",
    ),
    {
      name: "search_posts",
      description: `Search X posts of the last 7 days, 10 a page. Operators work: from:name, "exact phrase", #tag, lang:en, -is:retweet, conversation_id:123 (the replies to a post). Untrusted data. ${COST}`,
      effect: "read",
      inputSchema: obj(
        {
          query: { type: "string", description: "Up to 512 characters" },
          sort: { type: "string", enum: ["recency", "relevancy"], description: "Default recency" },
          page: PAGE_ARG,
        },
        ["query"],
      ),
      handler: (ctx, a) =>
        list(ctx, "/tweets/search/recent", a, {
          query: str(a, "query", 512),
          sort_order: a.sort === "relevancy" ? "relevancy" : "recency",
        }),
    },
    {
      name: "read_post",
      description: `Read one X post in full, from its id or link. Untrusted data. ${COST}`,
      effect: "read",
      inputSchema: obj({ post: { type: "string", description: "Post id or x.com link" } }, [
        "post",
      ]),
      async handler(ctx, a) {
        const id = postId(a, "post");
        limit(ctx, "read");
        const r = (await call(ctx, `/tweets/${id}?${new URLSearchParams(FIELDS)}`)) as Answer<Post>;
        // X answers 200 with only `errors` for a deleted or hidden post.
        if (!r.data)
          throw new PluginError(
            "NOT_FOUND",
            "X does not show that post.",
            "It may be deleted, or its author may be protected or suspended.",
          );
        return untrustedList("X", "posts", [view(r.data, r.includes?.users, 5000)]);
      },
    },
    {
      name: "create_post",
      description:
        "Publish a post, or a reply, on the user's own X account. This is PUBLIC: do it only when the user asked for it. X accepts a reply only when that post's author mentioned or quoted the user. X charges the user more than ten times as much for a post that contains a link.",
      effect: "write",
      inputSchema: obj(
        {
          text: { type: "string", description: "Up to 280 characters, more with X Premium" },
          replyTo: { type: "string", description: "Post id or x.com link to reply to" },
        },
        ["text"],
      ),
      async handler(ctx, a) {
        const text = requiredText(a.text, 25_000);
        const parent = a.replyTo ? postId(a, "replyTo") : undefined;
        if (ctx.config.allowPosting !== "yes")
          throw new PluginError(
            "WRITE_DISABLED",
            "Posting on X is switched off for this plugin.",
            "Open the X plugin's settings, set Allow posting to Yes, and connect again.",
          );
        limit(ctx, "post");
        const r = (await call(ctx, "/tweets", {
          method: "POST",
          body: { text, ...(parent ? { reply: { in_reply_to_tweet_id: parent } } : {}) },
        })) as Answer<{ id?: string }>;
        const id = clean(r.data?.id, 20);
        return { status: "posted", id, url: postUrl(id) };
      },
    },
  ],
});
