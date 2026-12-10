import { assertPublicUrl } from "../../computer/service";
import { privateAllowed, type PrivateNetwork } from "../../settings/private-network";
import { saveOutput } from "./outputs";
import {
  PluginError,
  registerPlugin,
  type PluginContext,
  type PluginDef,
  type PluginStatus,
} from "./registry";
import { id, optStr, str } from "./rest";
import { clean, num, obj, untrustedDoc, untrustedList } from "./untrusted";

/**
 * Firecrawl (https://docs.firecrawl.dev, API v2): web pages as clean markdown. Three places it can run, chosen per person:
 *   - cloud: api.firecrawl.dev with the person's key;
 *   - local: the one this server runs for everybody (modules/firecrawl), at the address in the setting `firecrawlUrl`;
 *   - own:   a Firecrawl the person runs, at the address they typed (private addresses only when the administrator allows them).
 * The key goes to the cloud, or to the person's own server when they set one; never to Local. Every page address must be public,
 * whatever the mode, so a Firecrawl on this machine or this network cannot be used to read the network.
 */
const CLOUD = "https://api.firecrawl.dev";
const SOURCE = "Firecrawl";
/** Just under the platform's own deadline for a call. */
const TIMEOUT_MS = 55_000,
  PAGE_TIMEOUT_MS = 45_000,
  MAX_BODY = 12_000_000,
  /** Longer markdown is saved to a file, and the bot gets its start. */
  MAX_INLINE = 6_000,
  MAX_PAGES = 100;

type Mode = "cloud" | "local" | "own";
type Deps = {
  allowPrivate?: PrivateNetwork;
  /** The address of the Firecrawl this server runs (the setting `firecrawlUrl`), asked at every call. */
  installation?: () => Promise<string>;
  assertPublic?: (url: string) => Promise<void>;
};
let deps: Deps = {};
/** Called once by the MCP service with its own `allowPrivate` option; tests pass fakes. */
export const configureFirecrawl = (next: Deps) => {
  deps = next;
};
const assertPublic = (url: string) => (deps.assertPublic ?? assertPublicUrl)(url);

export const firecrawlMode = (config: Readonly<Record<string, string>>): Mode =>
  config.mode === "local" || config.mode === "own" ? config.mode : "cloud";

type Target = { mode: Mode; base: string; headers: Record<string, string> };

async function target(c: PluginContext): Promise<Target> {
  const mode = firecrawlMode(c.config);
  const key = (c.config.apiKey ?? "").trim();
  const bearer = (k: string): Record<string, string> => (k ? { Authorization: `Bearer ${k}` } : {});
  if (mode === "cloud") {
    if (!key)
      throw new PluginError(
        "NOT_CONFIGURED",
        "Firecrawl has no API key.",
        "Open the plugin and paste your key from firecrawl.dev, or choose Local.",
      );
    return { mode, base: CLOUD, headers: bearer(key) };
  }
  if (mode === "local") {
    const url = (await deps.installation?.())?.replace(/\/+$/, "");
    if (!url)
      throw new PluginError(
        "NOT_INSTALLED",
        "Firecrawl is not installed on this server yet.",
        "Ask the administrator to install it from Plugins > Firecrawl.",
      );
    // The administrator's address: nobody else can set it, so it is not checked against the private-network policy.
    return { mode, base: url, headers: {} };
  }
  const typed = (c.config.baseUrl ?? "").trim();
  let base: string;
  try {
    const u = new URL(typed);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw 0;
    base = u.origin + u.pathname.replace(/\/+$/, "");
  } catch {
    throw new PluginError(
      "BAD_URL",
      "The Firecrawl server address is not a valid http(s) URL.",
      "Open the plugin and enter an address such as https://firecrawl.example.com.",
    );
  }
  if (!(await privateAllowed(deps.allowPrivate ?? false))) {
    await assertPublic(base).catch(() => {
      throw new PluginError(
        "BLOCKED_URL",
        "That address is not allowed (private addresses must be enabled by the administrator).",
        "Ask the administrator to allow private networks in Studio > Server settings, or use a public https address.",
      );
    });
    if (!base.startsWith("https://"))
      throw new PluginError(
        "INVALID_FIELD",
        "The Firecrawl server address must start with https://.",
        "Plain http is accepted only for a server on a private network, which the administrator must enable.",
      );
  }
  // The key field holds a cloud key until the person enters their server's: a cloud key (fc-...) never leaves for another server.
  return { mode, base, headers: bearer(key.startsWith("fc-") ? "" : key) };
}

async function call(
  c: PluginContext,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<Record<string, unknown>> {
  const to = await target(c);
  const where = to.mode === "cloud" ? "Firecrawl" : "The Firecrawl server";
  let res: Response;
  let text: string;
  try {
    res = await fetch(to.base + path, {
      method: init.method ?? "GET",
      headers: {
        Accept: "application/json",
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...to.headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    text = await res.text();
  } catch (e) {
    if (e instanceof Error && e.name === "TimeoutError")
      throw new PluginError("TIMEOUT", `${where} did not answer in time.`);
    throw new PluginError(
      "UNREACHABLE",
      `${where} could not be reached.`,
      to.mode === "local"
        ? "Ask the administrator to check Firecrawl in Plugins > Firecrawl."
        : "Check the address and that the server is running.",
      { cause: e },
    );
  }
  if (res.status === 401 || res.status === 403)
    throw new PluginError(
      "NEEDS_AUTH",
      `${where} did not accept the key.`,
      "Create a new key and update the plugin.",
    );
  if (res.status === 402)
    throw new PluginError(
      "NO_CREDITS",
      "Your Firecrawl account has no credits left.",
      "Add credits at firecrawl.dev, or choose Local.",
    );
  if (res.status === 408) throw new PluginError("TIMEOUT", "The page took too long to load.");
  if (res.status === 429) throw new PluginError("RATE_LIMITED", `${where} asks to slow down.`);
  if (text.length > MAX_BODY) throw new PluginError("TOO_LARGE", `${where} sent too much data.`);
  let data: Record<string, unknown> | undefined;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = undefined;
  }
  if (res.status >= 300 || !data || data.success === false) {
    // A server somebody typed could answer anything: its words never reach the bot.
    const said = to.mode === "own" ? "" : clean(data?.error, 300).trim();
    throw new PluginError(
      "SERVICE_ERROR",
      `${where} answered ${res.status}${said ? `: ${said}` : ""}.`,
    );
  }
  return data;
}

/** A page address a bot asked for: public http(s) only, in every mode. */
async function pageUrl(a: Record<string, unknown>) {
  const url = str(a, "url", 2000);
  await assertPublic(url).catch(() => {
    throw new PluginError(
      "BLOCKED_URL",
      "That address is not allowed: only public http(s) pages can be read.",
    );
  });
  return url;
}

type Page = {
  markdown?: string;
  links?: unknown[];
  metadata?: { title?: unknown; sourceURL?: unknown; statusCode?: unknown; error?: unknown };
};
const owner = (c: PluginContext) => c.actorUserId ?? c.userId;
const text = (v: unknown, max = 300) => clean(v ?? "", max).trim();
const titleOf = (p: Page) =>
  text(Array.isArray(p.metadata?.title) ? p.metadata.title[0] : p.metadata?.title);

/** Path patterns of a crawl: a short list of short strings. */
function patterns(a: Record<string, unknown>, key: string) {
  const v = a[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 20 || v.some((p) => typeof p !== "string" || p.length > 200))
    throw new PluginError("INVALID_ARGS", `"${key}" is a list of up to 20 path patterns.`);
  return v as string[];
}

async function credits(c: PluginContext) {
  const r = (await call(c, "/v2/team/credit-usage")) as {
    data?: { remainingCredits?: number; planCredits?: number };
  };
  return { remaining: r.data?.remainingCredits ?? null, plan: r.data?.planCredits ?? null };
}

/** The server answers its root when it is up (checked against the pinned image of Local). */
const reach = (c: PluginContext) => call(c, "/");

const scrape = async (c: PluginContext, a: Record<string, unknown>) => {
  const url = await pageUrl(a);
  const withLinks = a.include === "links";
  const r = (await call(c, "/v2/scrape", {
    method: "POST",
    body: {
      url,
      formats: withLinks ? ["markdown", "links"] : ["markdown"],
      onlyMainContent: a.page !== "full",
      timeout: PAGE_TIMEOUT_MS,
    },
  })) as { data?: Page };
  const page = r.data ?? {};
  const markdown = page.markdown ?? "";
  const status = page.metadata?.statusCode;
  if (!markdown.trim() && page.metadata?.error)
    throw new PluginError(
      "SERVICE_ERROR",
      `That page could not be read${typeof status === "number" ? ` (status ${status})` : ""}.`,
    );
  const links = withLinks
    ? `\n\nLinks:\n${(page.links ?? [])
        .slice(0, 100)
        .map((l) => text(l, 500))
        .join("\n")}`
    : "";
  const body = markdown + links;
  const meta: Record<string, string> = { url, title: titleOf(page) };
  if (typeof status === "number") meta.status = String(status);
  if (body.length > MAX_INLINE) {
    meta.saved = await saveOutput(
      owner(c),
      "firecrawl",
      `${new URL(url).hostname}.md`,
      new TextEncoder().encode(body),
    );
    meta.characters = String(body.length);
    return untrustedDoc(SOURCE, meta, body.slice(0, MAX_INLINE));
  }
  return untrustedDoc(SOURCE, meta, body);
};

type Crawl = {
  status?: string;
  total?: number;
  completed?: number;
  creditsUsed?: number;
  next?: string;
  data?: Page[];
};

const crawlStatus = async (c: PluginContext, a: Record<string, unknown>) => {
  const job = id(a, "id");
  let r = (await call(c, `/v2/crawl/${job}`)) as Crawl;
  const progress = { total: r.total ?? 0, completed: r.completed ?? 0 };
  if (r.status === "scraping") {
    c.progress?.({
      text: `Crawling: ${progress.completed} of ${progress.total} pages`,
      percent: progress.total ? Math.round((100 * progress.completed) / progress.total) : 0,
    });
    return { id: job, status: r.status, ...progress, next: "Ask again in a moment." };
  }
  const pages: Page[] = [...(r.data ?? [])];
  while (r.next && pages.length < MAX_PAGES) {
    // Only the path of `next` is used: the call goes to the same server as every other one.
    const next = new URL(r.next, CLOUD);
    r = (await call(c, next.pathname + next.search)) as Crawl;
    pages.push(...(r.data ?? []));
  }
  const saved = [];
  for (const [i, page] of pages.slice(0, MAX_PAGES).entries()) {
    const url = text(page.metadata?.sourceURL, 500);
    const file = await saveOutput(
      owner(c),
      `firecrawl/${job}`,
      `${i + 1}.md`,
      new TextEncoder().encode(`<!-- ${url} -->\n\n${page.markdown ?? ""}`),
    );
    saved.push({ url, title: titleOf(page), file });
  }
  return untrustedList(SOURCE, "pages", saved, {
    id: job,
    status: r.status ?? "completed",
    ...progress,
  });
};

export const firecrawlPlugin: PluginDef = registerPlugin({
  id: "firecrawl",
  name: "Firecrawl",
  description:
    "Read web pages as clean markdown, search the web, map a site and crawl it. Use the Firecrawl cloud, or run it on this server.",
  icon: "globe",
  category: "browser",
  auth: "api-key",
  docsUrl: "https://docs.firecrawl.dev",
  fields: [
    {
      key: "mode",
      label: "Where Firecrawl runs",
      kind: "select",
      optional: true,
      options: [
        { value: "cloud", label: "Cloud (firecrawl.dev)" },
        { value: "local", label: "Local (on this server)" },
        { value: "own", label: "My own Firecrawl server" },
      ],
    },
    {
      key: "apiKey",
      label: "API key",
      secret: true,
      optional: true,
      kind: "password",
      help: "Cloud: your key from firecrawl.dev (fc-...). Your own server: only if it asks for one.",
    },
    {
      key: "baseUrl",
      label: "Server address",
      optional: true,
      kind: "url",
      placeholder: "https://firecrawl.example.com",
      help: "Only for your own Firecrawl server.",
    },
  ],
  guide: () => [
    "Cloud: sign in at firecrawl.dev, copy your API key and paste it here.",
    "Local: choose Local. The administrator installs Firecrawl on this server from this page; no key is needed.",
    "Your own server: choose it, then enter its address (and its key, if it asks for one).",
  ],
  kind: "native",
  async install(c) {
    const mode = firecrawlMode(c.config);
    if (mode === "cloud") await credits(c);
    // Local may not be installed yet: the person saves the plugin and asks for it.
    else if (mode === "own") await reach(c);
  },
  async status(c): Promise<PluginStatus> {
    const mode = firecrawlMode(c.config);
    if (mode === "cloud")
      return { state: "connected", info: { mode, credits: (await credits(c)).remaining } };
    await reach(c);
    return { state: "connected", info: { mode } };
  },
  tools: [
    {
      name: "scrape",
      description:
        'One web page as markdown. page "main" (default) drops menus and footers, "full" keeps them. include "links" also lists the page\'s links. A long page is saved to a file in the code folder and only its start is returned.',
      effect: "read",
      inputSchema: obj(
        {
          url: { type: "string" },
          page: { type: "string", enum: ["main", "full"] },
          include: { type: "string", enum: ["links"] },
        },
        ["url"],
      ),
      handler: scrape,
    },
    {
      name: "search",
      description:
        'Search the web. Returns url, title and description; content "markdown" also reads each result page. Up to 20 results.',
      effect: "read",
      inputSchema: obj(
        {
          query: { type: "string" },
          limit: { type: "integer" },
          content: { type: "string", enum: ["snippets", "markdown"] },
        },
        ["query"],
      ),
      handler: async (c, a) => {
        const r = (await call(c, "/v2/search", {
          method: "POST",
          body: {
            query: str(a, "query", 500),
            limit: num(a.limit, 5, 1, 20),
            timeout: PAGE_TIMEOUT_MS,
            ...(a.content === "markdown" ? { scrapeOptions: { formats: ["markdown"] } } : {}),
          },
        })) as {
          data?: {
            web?: { url?: string; title?: string; description?: string; markdown?: string }[];
          };
        };
        return untrustedList(
          SOURCE,
          "results",
          (r.data?.web ?? []).map((w) => ({
            url: text(w.url, 500),
            title: text(w.title),
            description: text(w.description, 500),
            ...(w.markdown ? { markdown: clean(w.markdown, 1500) } : {}),
          })),
        );
      },
    },
    {
      name: "map",
      description:
        "The addresses of a site's pages (from its sitemap and links), optionally filtered by a search word. Up to 500.",
      effect: "read",
      inputSchema: obj(
        { url: { type: "string" }, search: { type: "string" }, limit: { type: "integer" } },
        ["url"],
      ),
      handler: async (c, a) => {
        const search = optStr(a, "search", 200);
        const r = (await call(c, "/v2/map", {
          method: "POST",
          body: {
            url: await pageUrl(a),
            limit: num(a.limit, 100, 1, 500),
            ...(search ? { search } : {}),
          },
        })) as { links?: (string | { url?: string; title?: string })[] };
        return untrustedList(
          SOURCE,
          "links",
          (r.links ?? []).map((l) =>
            typeof l === "string"
              ? { url: text(l, 500) }
              : { url: text(l.url, 500), ...(l.title ? { title: text(l.title) } : {}) },
          ),
        );
      },
    },
    {
      name: "crawl",
      description: `Start reading many pages of one site (default 20, up to ${MAX_PAGES}). Costs credits in the cloud. Returns the id to give to crawl_status.`,
      inputSchema: obj(
        {
          url: { type: "string" },
          limit: { type: "integer" },
          maxDepth: { type: "integer" },
          includePaths: { type: "array", items: { type: "string" } },
          excludePaths: { type: "array", items: { type: "string" } },
        },
        ["url"],
      ),
      handler: async (c, a) => {
        const include = patterns(a, "includePaths"),
          exclude = patterns(a, "excludePaths");
        const r = (await call(c, "/v2/crawl", {
          method: "POST",
          body: {
            url: await pageUrl(a),
            limit: num(a.limit, 20, 1, MAX_PAGES),
            maxDiscoveryDepth: num(a.maxDepth, 3, 0, 10),
            ...(include ? { includePaths: include } : {}),
            ...(exclude ? { excludePaths: exclude } : {}),
            scrapeOptions: { formats: ["markdown"], onlyMainContent: true },
          },
        })) as { id?: string };
        return { id: r.id ?? null, next: "Call crawl_status with this id." };
      },
    },
    {
      name: "crawl_status",
      description:
        "How a crawl is going. When it is done, saves each page to a file in the code folder and lists url, title and file.",
      effect: "read",
      inputSchema: obj({ id: { type: "string" } }, ["id"]),
      handler: crawlStatus,
    },
    {
      name: "credits",
      description: "Credits left and in your plan (Firecrawl cloud only).",
      effect: "read",
      inputSchema: obj({}),
      handler: async (c) => {
        if (firecrawlMode(c.config) !== "cloud")
          throw new PluginError("NOT_AVAILABLE", "Only the Firecrawl cloud counts credits.");
        return credits(c);
      },
    },
  ],
});
