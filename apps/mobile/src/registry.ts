import { normalizeOrigin } from "@zetta/core/server-meta";
import { uuidv7 } from "@zetta/core/uuid";

/** One server the person added. The same fields as the desktop app's list (`apps/desktop/src/bun/registry.ts`); a phone only has `remote`. */
export type ServerEntry = {
  id: string;
  name: string;
  kind: "remote";
  /** Where the app opens. Cookies are tied to it. */
  webOrigin: string;
  apiOrigin: string;
  lastOpenedAt: string | null;
};

/** Where the list is kept. The app gives the native store (only the launcher may use it); tests give a variable. */
export type RegistryStore = {
  read(): Promise<string | null>;
  /** `origins`: every origin the app's window may show, so the native side never has to read the list's format. */
  write(json: string, origins: string[]): Promise<void>;
};

const MAX_SERVERS = 50;

/** A phone reaches a server over https only: the system refuses plain http pages, and the app's native side answers https pages only. */
export const isSecureOrigin = (origin: string) => origin.startsWith("https://");

function parseEntry(value: unknown): ServerEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  const webOrigin = normalizeOrigin(row.webOrigin);
  const apiOrigin = normalizeOrigin(row.apiOrigin);
  if (typeof row.id !== "string" || !row.id || !webOrigin || !apiOrigin) return null;
  if (!isSecureOrigin(webOrigin) || !isSecureOrigin(apiOrigin)) return null;
  const name =
    typeof row.name === "string" && row.name.trim()
      ? row.name.trim().slice(0, 80)
      : new URL(webOrigin).host;
  const lastOpenedAt = typeof row.lastOpenedAt === "string" ? row.lastOpenedAt : null;
  return { id: row.id, name, kind: "remote", webOrigin, apiOrigin, lastOpenedAt };
}

/** The origins of a list, each once. */
export const originsOf = (servers: readonly ServerEntry[]): string[] => [
  ...new Set(servers.flatMap((entry) => [entry.webOrigin, entry.apiOrigin])),
];

/** The servers this phone knows. A stored list that cannot be read starts empty; the unreadable text is never written back over. */
export async function createRegistry(store: RegistryStore, now: () => Date = () => new Date()) {
  let servers: ServerEntry[] = [];
  try {
    const text = await store.read();
    const parsed = text ? (JSON.parse(text) as { servers?: unknown }) : { servers: [] };
    if (Array.isArray(parsed.servers))
      servers = parsed.servers
        .map(parseEntry)
        .filter((entry): entry is ServerEntry => entry !== null)
        .slice(0, MAX_SERVERS);
  } catch {
    servers = [];
  }

  const save = () => store.write(JSON.stringify({ version: 1, servers }), originsOf(servers));

  return {
    list: (): ServerEntry[] => servers.map((entry) => ({ ...entry })),
    get: (id: string): ServerEntry | undefined => servers.find((entry) => entry.id === id),
    findByOrigin(origin: string): ServerEntry | undefined {
      const wanted = normalizeOrigin(origin);
      return wanted
        ? servers.find((entry) => entry.webOrigin === wanted || entry.apiOrigin === wanted)
        : undefined;
    },
    /** Adds a server, or refreshes the one that already has this web origin (its id, name and history stay). */
    async add(input: {
      name?: string;
      webOrigin: string;
      apiOrigin: string;
    }): Promise<ServerEntry> {
      const webOrigin = normalizeOrigin(input.webOrigin);
      const apiOrigin = normalizeOrigin(input.apiOrigin);
      if (!webOrigin || !apiOrigin) throw new Error("INVALID_SERVER");
      if (!isSecureOrigin(webOrigin) || !isSecureOrigin(apiOrigin)) throw new Error("NOT_SECURE");
      const existing = servers.find((entry) => entry.webOrigin === webOrigin);
      if (existing) {
        existing.apiOrigin = apiOrigin;
        await save();
        return { ...existing };
      }
      if (servers.length >= MAX_SERVERS) throw new Error("TOO_MANY");
      const entry: ServerEntry = {
        id: uuidv7(),
        name: input.name?.trim().slice(0, 80) || new URL(webOrigin).host,
        kind: "remote",
        webOrigin,
        apiOrigin,
        lastOpenedAt: null,
      };
      servers = [...servers, entry];
      await save();
      return { ...entry };
    },
    async touch(id: string): Promise<void> {
      const entry = servers.find((row) => row.id === id);
      if (!entry) return;
      entry.lastOpenedAt = now().toISOString();
      await save();
    },
    async remove(id: string): Promise<boolean> {
      const before = servers.length;
      servers = servers.filter((entry) => entry.id !== id);
      if (servers.length === before) return false;
      await save();
      return true;
    },
  };
}

export type Registry = Awaited<ReturnType<typeof createRegistry>>;

/** The server the person was in last: where the app goes back to when it starts. None before the first server is opened. */
export function lastOpened(servers: readonly ServerEntry[]): ServerEntry | null {
  let last: ServerEntry | null = null;
  for (const entry of servers)
    if (entry.lastOpenedAt && (!last || entry.lastOpenedAt > last.lastOpenedAt!)) last = entry;
  return last;
}

/**
 * The other servers whose sign-in this one would replace. The phone's web view keeps cookies per host and not per port, and every Zetta
 * server names its session cookie the same.
 */
export function sharesCookiesWith(
  servers: readonly ServerEntry[],
  entry: ServerEntry,
): ServerEntry[] {
  const hosts = new Set([new URL(entry.webOrigin).hostname, new URL(entry.apiOrigin).hostname]);
  return servers.filter(
    (other) =>
      other.id !== entry.id &&
      (hosts.has(new URL(other.webOrigin).hostname) ||
        hosts.has(new URL(other.apiOrigin).hostname)),
  );
}
