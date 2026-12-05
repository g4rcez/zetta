/**
 * The bots a person can use: what each row says to that person (`botCardFor`), and the list a page at a time with the filters the web
 * pickers need. `listBots` in the service stays the whole list: MCP, the chief tools and the chat read it.
 */
import type { Database } from "@zetta/db";
import { and, eq, getTableColumns, inArray, ne, or, sql, type SQL } from "@zetta/db/query";
import { bot, conversation } from "@zetta/db/schema/chat";

import { keyset, type PageInput } from "../pagination";
import { inChatList } from "./conversation-list";

type Row = typeof bot.$inferSelect;

/**
 * `kind` in an answer says what a bot is to the person who asks. A bot shared with them as their Chief is their chief, whatever it
 * is to its owner, and a chief of their own from before is then one more bot of theirs. Owners get their full configuration; other
 * members only see the public card of team bots (no prompts, instructions or ownership).
 */
export const botCardFor = (userId: string, sharedChiefId: string | undefined) => (b: Row) => {
  const kind: Row["kind"] = !sharedChiefId
    ? b.kind
    : b.id === sharedChiefId
      ? "chief"
      : "specialist";
  return b.ownerUserId === userId
    ? { ...b, kind }
    : {
        id: b.id,
        kind,
        visibility: b.visibility,
        folderId: null,
        name: b.name,
        slug: b.slug,
        description: b.description,
        role: b.role,
        harness: b.harness,
        model: null,
        fallbackHarness: null,
        fallbackModel: null,
        personality: "",
        instructions: "",
        onboarded: b.onboarded,
        avatar: b.avatar,
        computerMode: b.computerMode,
        codeAccess: b.codeAccess,
        requiredConnections: b.requiredConnections,
        archived: false,
        version: b.version,
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
        ownerUserId: "",
      };
};

/**
 * How `q` is matched. `name`: every word is in the name (spaces may be left out). `card`: every word is in the name, role or
 * description. `handle`: the name without its spaces starts with `q`, which is what follows `@` in a text box.
 */
export const BOT_SEARCHES = ["name", "card", "handle"] as const;
/** `created`: oldest first. `recent`: the latest write of any listed chat first, then the bots with no chat, oldest first. */
export const BOT_ORDERS = ["created", "recent"] as const;

export type BotFilters = {
  q?: string | undefined;
  search?: (typeof BOT_SEARCHES)[number] | undefined;
  ids?: readonly string[] | undefined;
  kind?: Row["kind"] | undefined;
  /** `me`: only the person's own bots. */
  owner?: "me" | undefined;
  /** `ready`: only bots that finished their setup. */
  setup?: "ready" | undefined;
  harness?: Row["harness"] | undefined;
};

/** Who asks: `visible` is the service's rule for the bots this person can see. */
export type BotViewer = { userId: string; sharedChiefId: string | undefined; visible: SQL };

const like = (word: string) => word.replace(/[\\%_]/g, "\\$&");
const noSpaces = sql`regexp_replace(${bot.name}, '\\s+', '', 'g')`;

function matching(q: string | undefined, search: BotFilters["search"]) {
  const words = (q ?? "").split(/\s+/).filter(Boolean);
  if (!words.length) return undefined;
  const joined = like(words.join(""));
  if (search === "handle") return sql`${noSpaces} ilike ${`${joined}%`}`;
  if (search === "card") {
    const card = sql`(${bot.name} || ' ' || ${bot.role} || ' ' || ${bot.description})`;
    return and(...words.map((w) => sql`${card} ilike ${`%${like(w)}%`}`));
  }
  return or(
    and(...words.map((w) => sql`${bot.name} ilike ${`%${like(w)}%`}`)),
    sql`${noSpaces} ilike ${`%${joined}%`}`,
  );
}

/** The rows this person sees that pass the filters. Archived bots are never listed. */
function listed({ visible, sharedChiefId, userId }: BotViewer, f: BotFilters = {}) {
  // The effective kind of `botCardFor`. Without a shared chief, "my chief" is the one the person owns, never someone else's.
  const kind =
    f.kind === "chief"
      ? sharedChiefId
        ? eq(bot.id, sharedChiefId)
        : and(eq(bot.kind, "chief"), eq(bot.ownerUserId, userId))
      : f.kind === "specialist"
        ? sharedChiefId
          ? ne(bot.id, sharedChiefId)
          : eq(bot.kind, "specialist")
        : undefined;
  return and(
    visible,
    eq(bot.archived, false),
    kind,
    f.ids ? inArray(bot.id, [...f.ids]) : undefined,
    f.owner === "me" ? eq(bot.ownerUserId, userId) : undefined,
    f.setup === "ready" ? eq(bot.onboarded, true) : undefined,
    f.harness ? eq(bot.harness, f.harness) : undefined,
    matching(f.q, f.search),
  );
}

export async function botsPage(
  db: Database,
  viewer: BotViewer,
  {
    order = "created",
    cursor,
    limit,
    ...filters
  }: BotFilters & PageInput & { order?: (typeof BOT_ORDERS)[number] | undefined },
) {
  const card = botCardFor(viewer.userId, viewer.sharedChiefId);
  if (order === "recent") {
    // The same chats `chatsByBot` reads `activeAt` from.
    const activity = db
      .select({ at: sql<string | null>`max(${conversation.updatedAt})`.as("at") })
      .from(conversation)
      .where(and(inChatList(viewer.userId), eq(conversation.botId, bot.id)))
      .as("activity");
    const k = keyset(
      [
        { expr: sql`coalesce(${activity.at}, 'epoch'::timestamptz)`, type: "timestamptz" },
        // The keys go one way (down), and bots with no chat keep the oldest first: so the creation time is counted backwards. Fixed
        // width, so the text sorts as the number does.
        {
          expr: sql`lpad((9999999999999999 - (extract(epoch from ${bot.createdAt}) * 1000000)::bigint)::text, 16, '0')`,
          type: "text",
        },
        { expr: bot.id, type: "uuid" },
      ],
      "desc",
      { cursor, limit },
      order,
    );
    const rows = await db
      .select({ ...getTableColumns(bot), cursorKey: k.key })
      .from(bot)
      .innerJoinLateral(activity, sql`true`)
      .where(and(listed(viewer, filters), k.after))
      .orderBy(...k.orderBy)
      .limit(k.limit);
    const page = k.page(rows);
    return { items: page.items.map(card), nextCursor: page.nextCursor };
  }
  const k = keyset(
    [
      { expr: bot.createdAt, type: "timestamptz" },
      { expr: bot.id, type: "uuid" },
    ],
    "asc",
    { cursor, limit },
    order,
  );
  const rows = await db
    .select({ ...getTableColumns(bot), cursorKey: k.key })
    .from(bot)
    .where(and(listed(viewer, filters), k.after))
    .orderBy(...k.orderBy)
    .limit(k.limit);
  const page = k.page(rows);
  return { items: page.items.map(card), nextCursor: page.nextCursor };
}

/** `total`: every bot the person can use; `matching`: those the search finds. */
export async function botCounts(
  db: Database,
  viewer: BotViewer,
  filters: Pick<BotFilters, "q" | "search"> = {},
) {
  const found = matching(filters.q, filters.search);
  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      matching: found
        ? sql<number>`(count(*) filter (where ${found}))::int`
        : sql<number>`count(*)::int`,
    })
    .from(bot)
    .where(listed(viewer));
  return { total: row!.total, matching: row!.matching };
}
