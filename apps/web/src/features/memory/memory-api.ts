import { queryOptions } from "@tanstack/react-query";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";

import type { AvatarValue } from "@/components/bot-avatar";
import { t } from "@/i18n";
import { callPage, pageInfiniteOptions, withQuery, type PageParams } from "@/lib/page";
import { ApiError, call, errorMessage } from "../chat/chat-client";
import type { GraphData } from "./memory-graph";

export type Status = "current" | "stale" | "archived";
export type MemoryType = "solo" | "owner" | "teams" | "project" | "all";
/** What bots may do with an item: change it, only send suggestions you accept, or only read it. */
export type BotAccess = "edit" | "suggest" | "read";
export type Relation = "related" | "depends-on" | "part-of" | "supersedes";
export type Link = { slug: string; title: string; relation: Relation };
/** A bot as `/api/bots` returns it; the avatar is there so every mention of a bot can show who it is. */
export type Bot = {
  id: string;
  name: string;
  avatar?: AvatarValue | null;
  kind?: "chief" | "specialist";
};
export type TeamName = { id: string; name: string };
export type ProjectName = { id: string; name: string };
export type Author = "user" | "bot" | "system";

/** One of the person's own items, as the list returns it (no content). */
export type Row = {
  id: string;
  slug: string;
  title: string;
  type: MemoryType;
  howto: string;
  tags: string[];
  score: number;
  status: Status;
  botAccess: BotAccess;
  version: number;
  authorBotId: string | null;
  updatedByBotId: string | null;
  teams: string[];
  /** The projects of a `project` item. */
  projects: string[];
  updatedBy: Author;
  createdAt: string;
  updatedAt: string;
};
/** An item another member published. */
export type SharedRow = {
  id: string;
  slug: string;
  title: string;
  type: MemoryType;
  howto: string;
  tags: string[];
  score: number;
  status: Status;
  version: number;
  ownerName: string;
  createdAt: string;
  updatedAt: string;
};
/** One item of GET /api/memory: the person's own, or (with `access=all`) one another member published. */
export type ListRow =
  | (Row & { access: "own"; ownerName: null })
  | (SharedRow & { access: "shared" });
/** GET /api/memory-summary: what the lists cannot count from a page. `suggestions` is how many wait for your decision. */
export type Summary = {
  total: number;
  matching: number;
  tags: { tag: string; count: number }[];
  suggestions: number;
};
/** Own and shared items in one shape, for filtering and sorting. */
export type Item = {
  id: string;
  slug: string;
  title: string;
  type: MemoryType;
  howto: string;
  tags: string[];
  score: number;
  status: Status;
  /** Null for an item another member shared: their bots' access is theirs to set. */
  botAccess: BotAccess | null;
  access: "own" | "shared";
  /** Who wrote the last version; shared items only know their owner. */
  by: Author | null;
  ownerName: string | null;
  botId: string | null;
  /** The bot that created the item; null when a person or the system did. */
  authorBotId: string | null;
  teams: string[];
  /** The projects of a `project` item. Missing where the source does not know them (a search hit, a graph node, a shared item). */
  projects?: string[];
  createdAt: string;
  updatedAt: string;
  /** Set on a search result: why it matched, and the items linked to it. */
  why?: Why;
  neighbors?: { relation: Relation; direction: "out" | "in"; slug: string; title: string }[];
};
/** Which rankings found a search result. `passage` marks the matching words with \u0001 and \u0002. */
export type Why = { keyword: boolean; tags: string[]; meaning: boolean; passage: string };
/** One result of GET /api/memory?q=… */
export type Hit = {
  id: string;
  slug: string;
  title: string;
  type: MemoryType;
  howto: string;
  tags: string[];
  score: number;
  status: Status;
  botAccess: BotAccess;
  access: "own" | "shared";
  ownerName: string | null;
  updatedAt: string;
  why: Why;
  neighbors: NonNullable<Item["neighbors"]>;
};
export type Page = Omit<Row, "updatedByBotId"> & { content: string; updatedByBotId: string | null };
export type Source = {
  kind: "task" | "doc" | "artifact" | "url" | "item";
  ref: string;
  label: string;
  status: "current" | "changed" | "gone";
  checkedAt: string;
};
export type Version = {
  version: number;
  title: string;
  status: Status;
  author: Author;
  botId: string | null;
  createdAt: string;
};
export type Detail =
  | {
      access: "own";
      page: Page;
      linkedFrom: Link[];
      links: Link[];
      history: Version[];
      sources: Source[];
      /** Set when the item stands for a source the person added: its text is kept unchanged. */
      raw: { kind: "url" | "text" | "file"; origin: string; chars: number } | null;
    }
  | { access: "shared"; ownerName: string; page: Page; linkedFrom: Link[]; links: Link[] };
/** GET /api/memory-suggestions: what waits for your decision. */
export type Incoming = {
  id: string;
  slug: string;
  pageTitle: string;
  currentContent: string;
  pageVersion: number;
  title: string;
  content: string;
  reason: string;
  baseVersion: number;
  authorName: string;
  /** Set when one of your own bots wrote it, for an item that takes only suggestions from bots. */
  botId: string | null;
  botName: string | null;
  createdAt: string;
};
/** GET /api/memory-suggestions?direction=outgoing: what you sent to others. */
export type Outgoing = {
  id: string;
  slug: string;
  pageTitle: string;
  status: string;
  reason: string;
  createdAt: string;
};
export type Brief = { slug: string; title: string; status?: Status };
/** What the screen found in a source before a bot read it (the passages are quotes of the text). */
export type Screen = {
  verdict: "clean" | "suspicious" | "hostile";
  checked: boolean;
  note: string;
  spans: { quote: string; why: string; by: "model" | "pattern"; located: boolean }[];
};
/** What POST /api/memory-ingest answers: a running ingest has a chat to watch; a held one waits for "Ingest anyway". */
export type IngestStarted = {
  jobId: string;
  status: "running" | "blocked" | "done" | "failed";
  conversationId: string | null;
  slug: string;
  existing: boolean;
  screen: Screen | null;
};
/** What a review job works on: every check, or one group. */
export type Problem = "all" | "brokenLinks" | "unlinked" | "old" | "stale" | "unsourced";
export type Checks = {
  checks: {
    brokenLinks: { slug: string; target: string }[];
    unlinked: Brief[];
    old: Brief[];
    stale: Brief[];
    unsourced: Brief[];
    openSuggestions: number;
  };
  jobs: {
    id: string;
    kind: "learn" | "review" | "ingest";
    source: string;
    status: string;
    result: string;
    /** An ingest: what the screen found in the source, and the source item it was made for. */
    screen: Screen | null;
    sourceSlug: string | null;
    sourceTitle: string | null;
    /** A review: the group it works on. The chat of a review is `conversationId`; no chat list shows it. */
    problem: Problem;
    conversationId: string | null;
    botId: string | null;
    botName: string | null;
    createdAt: string;
  }[];
};

/** Who reads an item. "all" is set with the Share button, never in the form. */
export const TYPE_KEY = {
  solo: "memory:type.solo",
  owner: "memory:type.owner",
  teams: "memory:type.teams",
  project: "memory:type.project",
  all: "memory:type.all",
} as const satisfies Record<MemoryType, string>;
export const BOT_ACCESS_KEY = {
  edit: "memory:botAccess.edit",
  suggest: "memory:botAccess.suggest",
  read: "memory:botAccess.read",
} as const satisfies Record<BotAccess, string>;
export const RELATION_KEY = {
  related: "memory:relation.related",
  "depends-on": "memory:relation.dependsOn",
  "part-of": "memory:relation.partOf",
  supersedes: "memory:relation.supersedes",
} as const satisfies Record<Relation, string>;
export const STATUS_KEY = {
  current: "memory:status.current",
  stale: "memory:status.stale",
  archived: "memory:status.archived",
} as const satisfies Record<Status, string>;
export const SOURCE_KEY = {
  task: "memory:source.task",
  doc: "memory:source.doc",
  artifact: "memory:source.artifact",
  url: "memory:source.url",
  item: "memory:source.item",
} as const satisfies Record<Source["kind"], string>;

export const path = (slug: string) => `/api/memory/${encodeURIComponent(slug)}`;

export function memoryError(e: unknown) {
  if (e instanceof ApiError && e.code === "CONFLICT") return t("memory:errors.conflict");
  if (e instanceof ApiError && e.code === "SUGGESTION_CHANGED")
    return t("memory:errors.suggestionChanged");
  return errorMessage(e);
}

/** Saves a new item from a form; the server makes the slug from the title and version 0 refuses to overwrite an item with that name. */
export async function createItem(body: { title: string } & Record<string, unknown>) {
  try {
    await call(path(body.title.slice(0, 80)), "PUT", { ...body, expectedVersion: 0 });
  } catch (err) {
    if (err instanceof ApiError && err.code === "CONFLICT")
      throw new Error(t("memory:errors.exists"));
    throw err;
  }
}

/** What the editor help suggests (POST /api/memory-assist). Every key is optional; the person accepts each one. */
export type Ask = "tags" | "howto" | "score" | "links" | "tidy";
export type AssistSuggestions = {
  tags?: string[];
  howto?: string;
  score?: { value: number; reason: string };
  links?: { slug: string; title: string; relation: Relation; reason: string }[];
  tidy?: { content: string; summary: string };
};
export type AssistResult =
  | { kind: "ok"; suggestions: AssistSuggestions }
  | { kind: "unavailable"; reason: string };

/** What `/api/memory/:slug/graph` returns: the items one or two links away. */
export type Neighbors = {
  slug: string;
  nodes: { slug: string; title: string }[];
  edges: { from: string; to: string; relation: Relation }[];
};

type Waiter = { resolve: (row: ListRow | null) => void; reject: (error: unknown) => void };
let waiting = new Map<string, Waiter[]>();
/** Slugs asked at once: more would make an address too long. */
const SLUGS_PER_READ = 50;

function readWaiting() {
  const batch = waiting;
  waiting = new Map();
  const slugs = [...batch.keys()];
  for (let at = 0; at < slugs.length; at += SLUGS_PER_READ) {
    const chunk = slugs.slice(at, at + SLUGS_PER_READ);
    const answer = (each: (waiter: Waiter, slug: string) => void) =>
      chunk.forEach((slug) => batch.get(slug)!.forEach((waiter) => each(waiter, slug)));
    // A person's own item and a shared one can have the same slug: room for both of every slug.
    callPage<ListRow>("/api/memory", {
      access: "all",
      slugs: chunk.join(","),
      limit: PAGE_LIMIT_MAX,
    }).then(
      ({ items }) => {
        // The person's own item wins.
        const found = new Map(
          [...items]
            .sort((a, b) => Number(a.access === "own") - Number(b.access === "own"))
            .map((i) => [i.slug, i]),
        );
        answer((waiter, slug) => waiter.resolve(found.get(slug) ?? null));
      },
      (error) => answer((waiter) => waiter.reject(error)),
    );
  }
}

/** One item by slug, for a `[[slug]]`. The slugs asked for in one turn of the event loop share a request. */
const loadSlug = (slug: string) =>
  new Promise<ListRow | null>((resolve, reject) => {
    if (!waiting.size) setTimeout(readWaiting, 0);
    waiting.set(slug, [...(waiting.get(slug) ?? []), { resolve, reject }]);
  });

/**
 * Every memory read has one key under `["memory"]`, so a write invalidates the whole prefix and
 * every screen that shows the memory (list, item, graph, health) follows.
 */
export const memoryQueries = {
  /** The items the person can see, a page at a time. `params` are those of GET /api/memory (see `listParams`). */
  list: (params: PageParams) =>
    pageInfiniteOptions<ListRow>(["memory", "list", params], "/api/memory", params),
  /** The first page only, for a picker that shows a few and searches the server for the rest. */
  candidates: (params: PageParams) =>
    queryOptions({
      queryKey: ["memory", "candidates", params],
      queryFn: () => callPage<ListRow>("/api/memory", params),
    }),
  /** Null: no item of this slug for this person. */
  link: (slug: string) =>
    queryOptions({
      queryKey: ["memory", "link", slug],
      // No item has a slug longer than the server's 80, and asking for one would fail the whole shared request.
      queryFn: () => (slug.length > 80 ? Promise.resolve(null) : loadSlug(slug)),
    }),
  summary: (params: PageParams) =>
    queryOptions({
      queryKey: ["memory", "summary", params],
      queryFn: () => call<Summary>(withQuery("/api/memory-summary", params)),
    }),
  /** `query` is the search string from the address (see `searchQuery`). The ranked results fit one page. */
  search: (query: string) =>
    queryOptions({
      queryKey: ["memory", "search", query],
      queryFn: () => callPage<Hit, { meaning: boolean }>(`/api/memory?${query}`),
    }),
  graph: () =>
    queryOptions({
      queryKey: ["memory", "graph"],
      queryFn: () => call<GraphData>("/api/memory-graph"),
    }),
  item: (slug: string) =>
    queryOptions({ queryKey: ["memory", "item", slug], queryFn: () => call<Detail>(path(slug)) }),
  neighbors: (slug: string, depth: 1 | 2) =>
    queryOptions({
      queryKey: ["memory", "item", slug, "graph", depth],
      queryFn: () => call<Neighbors>(`${path(slug)}/graph?depth=${depth}`),
    }),
  checks: () =>
    queryOptions({
      queryKey: ["memory", "checks"],
      queryFn: () => call<Checks>("/api/memory-checks"),
    }),
  incoming: () =>
    pageInfiniteOptions<Incoming>(
      ["memory", "suggestions", "incoming"],
      "/api/memory-suggestions",
      { direction: "incoming" },
    ),
  outgoing: () =>
    pageInfiniteOptions<Outgoing>(
      ["memory", "suggestions", "outgoing"],
      "/api/memory-suggestions",
      { direction: "outgoing" },
    ),
};
