/**
 * The chats a person's lists hold, a page at a time, and what a screen needs from all of them at once (`chatsByBot`), which no page can
 * answer. Every query keeps `inChatList`, so the pages, the per-bot answer and the by-id `listing` agree on what a listed chat is.
 */
import type { Database } from "@zetta/db";
import { and, asc, desc, eq, ne, sql } from "@zetta/db/query";
import { conversation } from "@zetta/db/schema/chat";

import { keyset, type PageInput } from "../pagination";
import { lastMessageOf, lastMessages } from "./last-messages";

/** A conversation as the API answers it. No `notesSnapshot`: it is large and only read by the server. */
export const conversationRow = {
  id: conversation.id,
  ownerUserId: conversation.ownerUserId,
  botId: conversation.botId,
  kind: conversation.kind,
  title: conversation.title,
  pinned: conversation.pinned,
  favorite: conversation.favorite,
  archived: conversation.archived,
  archivedAt: conversation.archivedAt,
  createdAt: conversation.createdAt,
  updatedAt: conversation.updatedAt,
};

export type ChatFilters = {
  botId?: string | undefined;
  kind?: "chat" | "discussion" | "inbound" | undefined;
  archived?: boolean | undefined;
  /** Part of the title. */
  q?: string | undefined;
};
/** `listed`: pinned, then favorite, then the latest write. `recent`: the latest write alone. */
export type ChatSort = "listed" | "recent";

/** Group discussion transcripts are listed on their own page, so they are left out unless asked for. */
export const inChatList = (userId: string, { botId, kind, archived, q }: ChatFilters = {}) =>
  and(
    eq(conversation.ownerUserId, userId),
    eq(conversation.archived, archived ?? false),
    botId ? eq(conversation.botId, botId) : undefined,
    kind ? eq(conversation.kind, kind) : ne(conversation.kind, "discussion"),
    // A routine's chat is opened from Routines, not from a bot's list.
    sql`not exists (select 1 from routine_run rr where rr.conversation_id = ${conversation.id})`,
    // The chat of a memory review ("Ask the chief to fix") is opened from the Memory item.
    sql`not exists (select 1 from memory_job wj where wj.conversation_id = ${conversation.id} and wj.kind = 'review')`,
    // A saved test's chat is read from the bot's settings (Saved tests), not from its chat list.
    sql`not exists (select 1 from bot_drive_run dr where dr.conversation_id = ${conversation.id})`,
    q ? sql`${conversation.title} ilike ${`%${q.replace(/[\\%_]/g, "\\$&")}%`}` : undefined,
  );

/** Pinned and favorite first, so a limit never hides them behind newer chats. */
export const LIST_ORDER = [
  desc(conversation.pinned),
  desc(conversation.favorite),
  desc(conversation.updatedAt),
  desc(conversation.id),
];

export async function conversationsPage(
  db: Database,
  userId: string,
  { sort = "listed", cursor, limit, ...filters }: ChatFilters & PageInput & { sort?: ChatSort },
) {
  const recent = [
    { expr: conversation.updatedAt, type: "timestamptz" },
    { expr: conversation.id, type: "uuid" },
  ] as const;
  const k = keyset(
    sort === "recent"
      ? recent
      : [
          { expr: conversation.pinned, type: "boolean" },
          { expr: conversation.favorite, type: "boolean" },
          ...recent,
        ],
    "desc",
    { cursor, limit },
    sort,
  );
  const rows = await db
    .select({ ...conversationRow, cursorKey: k.key })
    .from(conversation)
    .where(and(inChatList(userId, filters), k.after))
    .orderBy(...k.orderBy)
    .limit(k.limit);
  return k.page(rows);
}

/**
 * For each bot with a listed chat, what the sidebar and its neighbours read from the whole list:
 * - `activeAt`: the latest write of any of its chats (the sidebar orders the bots by it);
 * - `latest`: its first chat in list order;
 * - `asking`: its first chat in list order that ends in a question nobody answered;
 * - `newest`: its chat of kind `chat` written last.
 *
 * One entry a bot, so it is bounded by the bots and not by the chats.
 */
export async function chatsByBot(db: Database, userId: string) {
  const listed = inChatList(userId);
  const last = lastMessageOf(db);
  const byBot = asc(conversation.botId);
  const lastWritten = [desc(conversation.updatedAt), desc(conversation.id)];
  const [latest, active, newest, asking] = await Promise.all([
    db
      .selectDistinctOn([conversation.botId], conversationRow)
      .from(conversation)
      .where(listed)
      .orderBy(byBot, ...LIST_ORDER),
    db
      .selectDistinctOn([conversation.botId], conversationRow)
      .from(conversation)
      .where(listed)
      .orderBy(byBot, ...lastWritten),
    db
      .selectDistinctOn([conversation.botId], conversationRow)
      .from(conversation)
      .where(inChatList(userId, { kind: "chat" }))
      .orderBy(byBot, ...lastWritten),
    db
      .selectDistinctOn([conversation.botId], conversationRow)
      .from(conversation)
      .innerJoinLateral(last, sql`true`)
      .where(and(listed, sql`${last.asks}`))
      .orderBy(byBot, ...LIST_ORDER),
  ]);
  const previews = await lastMessages(db, [
    ...new Set([...latest, ...newest, ...asking].map((row) => row.id)),
  ]);
  const withPreview = (row: (typeof latest)[number]) => ({
    ...row,
    preview: previews.get(row.id) ?? null,
  });
  const newestOf = new Map(newest.map((row) => [row.botId, withPreview(row)]));
  const askingOf = new Map(asking.map((row) => [row.botId, withPreview(row)]));
  const activeOf = new Map(active.map((row) => [row.botId, row.updatedAt]));
  return Object.fromEntries(
    latest.map((row) => [
      row.botId,
      {
        activeAt: activeOf.get(row.botId) ?? row.updatedAt,
        latest: withPreview(row),
        newest: newestOf.get(row.botId),
        asking: askingOf.get(row.botId),
      },
    ]),
  );
}
