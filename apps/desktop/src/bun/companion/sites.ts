import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Sites that load from several names; the person is asked once for the family, under its first name. */
const FAMILIES: Record<string, string> = {
  "youtube.com": "youtube.com",
  "youtu.be": "youtube.com",
  "youtube-nocookie.com": "youtube.com",
  "googlevideo.com": "youtube.com",
  "ytimg.com": "youtube.com",
  "ggpht.com": "youtube.com",
  "x.com": "x.com",
  "twitter.com": "x.com",
  "twimg.com": "x.com",
  "t.co": "x.com",
  "instagram.com": "instagram.com",
  "cdninstagram.com": "instagram.com",
  "fbcdn.net": "instagram.com",
  "tiktok.com": "tiktok.com",
  "tiktokcdn.com": "tiktok.com",
  "tiktokv.com": "tiktok.com",
  "vimeo.com": "vimeo.com",
  "vimeocdn.com": "vimeo.com",
};

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);

/**
 * Hosting names where every subdomain is a different owner (a person's page, a company's bucket): one of them being allowed must not
 * allow the rest, so each acts as a top-level domain and the site is one label below it. Not a full public-suffix list.
 */
const TENANT_SUFFIXES = new Set([
  "github.io",
  "gitlab.io",
  "githubusercontent.com",
  "vercel.app",
  "netlify.app",
  "pages.dev",
  "workers.dev",
  "r2.dev",
  "herokuapp.com",
  "cloudfront.net",
  "fly.dev",
  "onrender.com",
  "web.app",
  "firebaseapp.com",
  "appspot.com",
  "blogspot.com",
  "wordpress.com",
  "azurewebsites.net",
  "azureedge.net",
  "googleusercontent.com",
  "ngrok-free.app",
  "ngrok.io",
  "trycloudflare.com",
  "repl.co",
  "glitch.me",
  "surge.sh",
]);
/** Cloud hosts whose names are many layers deep (bucket.s3.region.amazonaws.com): each full name is its own site. */
const OWN_SITE_SUFFIXES = ["amazonaws.com", "windows.net", "digitaloceanspaces.com"];

/** The name the person is asked about for a host: its registrable domain, with known families joined. */
export function siteOf(rawHost: string): string {
  const host = rawHost
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.$/, "");
  if (/^[\d.]+$/.test(host) || host.includes(":")) return host;
  const labels = host.split(".");
  if (OWN_SITE_SUFFIXES.some((s) => host.endsWith(`.${s}`))) return host;
  for (let i = 1; i < labels.length; i++)
    if (TENANT_SUFFIXES.has(labels.slice(i).join("."))) return labels.slice(i - 1).join(".");
  if (labels.length <= 2) return FAMILIES[host] ?? host;
  const last = labels[labels.length - 1]!;
  const second = labels[labels.length - 2]!;
  // A country code with a short second level (co.uk, ne.jp, com.br, gov.au) is the suffix, so the site is one label deeper.
  const take =
    last.length === 2 && (SECOND_LEVEL.has(second) || second.length <= 2) && labels.length >= 3
      ? 3
      : 2;
  const site = labels.slice(-take).join(".");
  return FAMILIES[site] ?? site;
}

const readJson = (file: string, now: () => number): Record<string, unknown> | null => {
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch {
    renameSync(file, `${file}.unreadable-${now()}`);
    return null;
  }
};

const writeJson = (file: string, value: unknown) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
};

/** How long a "once" answer for a site lasts, so a page that opens many connections asks one question. */
export const ONCE_MS = 5 * 60_000;

/**
 * Sites the person allowed a server's bots to reach through this computer. `always` is kept in a file; `once` lasts a few minutes in
 * memory. A file that cannot be read is moved aside and every site asks again.
 */
export function createSiteGrants(file: string, now: () => number = Date.now) {
  let always: Record<string, string[]> = {};
  const parsed = readJson(file, now);
  if (parsed?.sites && typeof parsed.sites === "object")
    for (const [serverId, sites] of Object.entries(parsed.sites as Record<string, unknown>))
      if (Array.isArray(sites))
        always[serverId] = sites.filter((s): s is string => typeof s === "string").slice(0, 200);
  const once = new Map<string, number>();
  const key = (serverId: string, site: string) => `${serverId}\n${site}`;
  const save = () => writeJson(file, { version: 1, sites: always });
  return {
    allows(serverId: string, site: string) {
      if (always[serverId]?.includes(site)) return true;
      const until = once.get(key(serverId, site));
      if (until === undefined) return false;
      if (until > now()) return true;
      once.delete(key(serverId, site));
      return false;
    },
    allow(serverId: string, site: string, kind: "once" | "always") {
      if (kind === "once") return void once.set(key(serverId, site), now() + ONCE_MS);
      const sites = (always[serverId] ??= []);
      if (!sites.includes(site)) sites.push(site);
      save();
    },
    revoke(serverId: string, site: string) {
      once.delete(key(serverId, site));
      const sites = always[serverId];
      if (!sites?.includes(site)) return false;
      always[serverId] = sites.filter((s) => s !== site);
      save();
      return true;
    },
    revokeServer(serverId: string) {
      for (const k of once.keys()) if (k.startsWith(`${serverId}\n`)) once.delete(k);
      if (!always[serverId]) return;
      delete always[serverId];
      save();
    },
    list: () =>
      Object.entries(always).flatMap(([serverId, sites]) =>
        sites.map((site) => ({ serverId, site })),
      ),
  };
}
export type SiteGrants = ReturnType<typeof createSiteGrants>;

/** The most a computer carries for one server in a day, until the person changes it. */
export const DEFAULT_DAILY_CAP = 2 * 1024 ** 3;

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Bytes carried per server today, and the daily cap per server. Both survive a restart. */
export function createUsage(file: string, now: () => number = Date.now) {
  let day = dayOf(now());
  let used: Record<string, number> = {};
  let caps: Record<string, number> = {};
  const parsed = readJson(file, now);
  if (parsed) {
    if (parsed.caps && typeof parsed.caps === "object")
      for (const [id, v] of Object.entries(parsed.caps as Record<string, unknown>))
        if (typeof v === "number" && v >= 0) caps[id] = v;
    if (parsed.day === day && parsed.used && typeof parsed.used === "object")
      for (const [id, v] of Object.entries(parsed.used as Record<string, unknown>))
        if (typeof v === "number" && v >= 0) used[id] = v;
  }
  let dirty = false;
  const roll = () => {
    const today = dayOf(now());
    if (today === day) return;
    day = today;
    used = {};
    dirty = true;
  };
  const save = () => {
    dirty = false;
    writeJson(file, { version: 1, day, used, caps });
  };
  return {
    cap: (serverId: string) => caps[serverId] ?? DEFAULT_DAILY_CAP,
    setCap(serverId: string, bytes: number) {
      caps[serverId] = Math.max(0, Math.floor(bytes));
      save();
    },
    used(serverId: string) {
      roll();
      return used[serverId] ?? 0;
    },
    remaining(serverId: string) {
      roll();
      return Math.max(0, (caps[serverId] ?? DEFAULT_DAILY_CAP) - (used[serverId] ?? 0));
    },
    add(serverId: string, bytes: number) {
      roll();
      used[serverId] = (used[serverId] ?? 0) + bytes;
      dirty = true;
    },
    /** Writes what was counted since the last write (called on a timer and when a connection ends). */
    flush() {
      if (dirty) save();
    },
  };
}
export type Usage = ReturnType<typeof createUsage>;
