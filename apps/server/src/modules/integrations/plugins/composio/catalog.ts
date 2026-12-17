import { createHash } from "node:crypto";
import { PluginError, type PluginContext } from "../registry";
import { str } from "../untrusted";
import {
  allowedToolkits,
  cfetch,
  settings,
  toolkitSlug,
  toolkitStates,
  type ToolkitState,
} from "./api";

// The catalog of apps people can connect through Composio: every toolkit the person's own project offers, browsable by text and category.
// Composio is asked once per ten minutes for the whole list (a few hundred small records); search, category and paging then happen here,
// so they do not depend on how Composio filters, and a person's clicks do not count against their Composio plan.

const TTL_MS = 10 * 60_000,
  PAGE_LIMIT = 1000,
  MAX_PAGES = 5,
  MAX_CACHED_KEYS = 20,
  DEFAULT_PAGE = 24,
  MAX_PAGE = 60,
  MAX_CATEGORIES = 40,
  MAX_TOOLKITS = 50;

export type CatalogCategory = { slug: string; name: string };
export type CatalogEntry = {
  slug: string;
  name: string;
  description: string;
  categories: CatalogCategory[];
  toolsCount: number;
  /** The app needs no sign-in at all. */
  noAuth: boolean;
};
export type CatalogItem = CatalogEntry & {
  /** On the person's allowlist: bots may use it once it is connected. */
  allowed: boolean;
  connected: boolean;
};
export type CatalogPage = {
  items: CatalogItem[];
  nextCursor: string | null;
  /** Every category of the whole catalog (not of the page), the biggest first. */
  categories: (CatalogCategory & { count: number })[];
  total: number;
};

const SLUG = /^[a-z0-9][a-z0-9_-]{0,59}$/;
const slugOf = (v: string) =>
  v
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

const categoriesOf = (meta: unknown): CatalogCategory[] => {
  const raw = (meta as { categories?: unknown } | undefined)?.categories;
  if (!Array.isArray(raw)) return [];
  const out = new Map<string, CatalogCategory>();
  for (const c of raw) {
    // Composio documents the list but not what is in it: a bare name, or a record with a slug and a name.
    const o = typeof c === "string" ? { name: c } : (c as Record<string, unknown> | null);
    const name = str(o?.name ?? o?.slug ?? o?.id, 60);
    const slug = slugOf(str(o?.slug ?? o?.id ?? name, 60));
    if (name && slug) out.set(slug, { slug, name });
  }
  return [...out.values()].slice(0, 6);
};

export const toEntry = (t: Record<string, unknown>): CatalogEntry | undefined => {
  const slug = String(t.slug ?? "");
  if (!SLUG.test(slug)) return undefined;
  const meta = (t.meta ?? {}) as Record<string, unknown>;
  return {
    slug,
    name: str(t.name, 80) || slug,
    description: str(meta.description, 300),
    categories: categoriesOf(meta),
    toolsCount: Number.isFinite(Number(meta.tools_count))
      ? Math.max(0, Number(meta.tools_count))
      : 0,
    noAuth: t.no_auth === true,
  };
};

const cache = new Map<string, { at: number; entries: CatalogEntry[] }>();
/** Test hook. */
export const clearCatalogCache = () => cache.clear();
const keyOf = (ctx: PluginContext) =>
  createHash("sha256")
    .update(ctx.config.apiKey ?? "")
    .digest("hex")
    .slice(0, 16);

/** The whole catalog of the person's Composio project, from the cache while it is fresh. */
export async function entries(ctx: PluginContext): Promise<CatalogEntry[]> {
  const key = keyOf(ctx),
    now = settings().now(),
    hit = cache.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.entries;
  const all = new Map<string, CatalogEntry>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await cfetch(ctx, "/toolkits", {
      query: { limit: String(PAGE_LIMIT), sort_by: "usage", cursor },
    });
    for (const t of Array.isArray(r.items) ? (r.items as Record<string, unknown>[]) : []) {
      const e = toEntry(t);
      if (e) all.set(e.slug, e);
    }
    cursor = typeof r.next_cursor === "string" && r.next_cursor ? r.next_cursor : undefined;
    if (!cursor) break;
  }
  if (cache.size >= MAX_CACHED_KEYS) cache.clear();
  const list = [...all.values()];
  cache.set(key, { at: now, entries: list });
  return list;
}

const offsetOf = (cursor: unknown) => {
  const n = Number(typeof cursor === "string" ? cursor : 0);
  return Number.isInteger(n) && n >= 0 ? n : 0;
};

/** One page of the catalog: filtered by text and category, the person's own state added to each app. */
export async function catalog(
  ctx: PluginContext,
  options: Record<string, unknown> = {},
): Promise<CatalogPage> {
  const all = await entries(ctx);
  const query = str(options.query, 60).toLowerCase();
  const category = typeof options.category === "string" ? slugOf(options.category) : "";
  const limit = Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(options.limit)) || DEFAULT_PAGE));
  const matched = all.filter(
    (e) =>
      (!category || e.categories.some((c) => c.slug === category)) &&
      (!query ||
        e.name.toLowerCase().includes(query) ||
        e.slug.includes(query) ||
        e.description.toLowerCase().includes(query)),
  );
  const from = offsetOf(options.cursor);
  const page = matched.slice(from, from + limit);
  const allowed = new Set(allowedToolkits(ctx.config));
  // Whether each allowed app is connected comes from Composio (one call); a failure there leaves the catalog browsable.
  let states: ToolkitState[] = [];
  if (allowed.size) states = await toolkitStates(ctx).catch(() => []);
  const connected = new Set(states.filter((s) => s.connected).map((s) => s.slug));
  const counts = new Map<string, CatalogCategory & { count: number }>();
  for (const e of all)
    for (const c of e.categories)
      counts.set(c.slug, { ...c, count: (counts.get(c.slug)?.count ?? 0) + 1 });
  return {
    items: page.map((e) => ({
      ...e,
      allowed: allowed.has(e.slug),
      connected: connected.has(e.slug),
    })),
    nextCursor: from + limit < matched.length ? String(from + limit) : null,
    categories: [...counts.values()]
      .sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug))
      .slice(0, MAX_CATEGORIES),
    total: matched.length,
  };
}

/** Puts one app of the catalog on the person's allowlist, leaving the rest of their settings as they are. */
export async function addToolkit(
  ctx: PluginContext,
  options: Record<string, unknown>,
): Promise<{ message: string }> {
  const slug = toolkitSlug(options.toolkit);
  const have = allowedToolkits(ctx.config);
  if (have.includes(slug)) return { message: "Already on the list." };
  if (!(await entries(ctx)).some((e) => e.slug === slug))
    throw new PluginError(
      "NOT_FOUND",
      "Composio has no app with that name.",
      "Search the catalog again.",
    );
  if (have.length >= MAX_TOOLKITS)
    throw new PluginError(
      "INVALID_FIELD",
      `Allow at most ${MAX_TOOLKITS} toolkits.`,
      "Remove some toolkits and add this one again.",
    );
  await ctx.setConfig({ ...ctx.config, toolkits: [...have, slug].join(",") });
  return { message: "Added." };
}
