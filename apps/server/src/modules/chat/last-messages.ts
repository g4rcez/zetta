import type { Database } from "@zetta/db";
import { and, desc, eq, inArray, ne, sql } from "@zetta/db/query";
import { conversation, message } from "@zetta/db/schema/chat";

/** The last message of a conversation, for a list row: who wrote it and its first words as plain text. */
export type MessagePreview = {
  role: "user" | "assistant";
  /** The bot that wrote an assistant message; null for the person's own. */
  botId: string | null;
  text: string;
  /** The conversation ends in a bot's question (```zetta:ask) that nobody answered. Left out otherwise. */
  asks?: true | undefined;
};

const PREVIEW_CHARS = 140;
/** How much of the stored text is read: enough to fill the preview after the marks are taken out. */
const READ_CHARS = 600;

/**
 * Markdown as one line of plain text. Fenced blocks (code, `zetta:` cards, charts) are dropped, also one cut off by the read limit;
 * links and mention tokens keep their words.
 */
export function previewText(content: string) {
  const text = content
    .replace(/(```|~~~)[\s\S]*?(\1|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/(\*\*|~~|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(text);
  return chars.length > PREVIEW_CHARS
    ? `${chars
        .slice(0, PREVIEW_CHARS - 1)
        .join("")
        .trimEnd()}…`
    : text;
}

/** A finished reply with a question block. Read on the whole text: the block usually ends a message longer than the preview. */
const asksSql = sql<boolean>`(${message.role} = 'assistant' and ${message.status} = 'complete' and ${message.content} ~ '(^|\\n)\`\`\`zetta:ask[ \\t\\r]*\\n')`;

/**
 * The last message with text of the conversation in the outer query, to join laterally. A reply still empty is passed over.
 */
export const lastMessageOf = (db: Database) =>
  db
    .select({
      role: message.role,
      botId: message.botId,
      content: sql<string>`left(${message.content}, ${READ_CHARS})`.as("content"),
      asks: asksSql.as("asks"),
    })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversation.id),
        inArray(message.role, ["user", "assistant"]),
        ne(message.content, ""),
      ),
    )
    .orderBy(desc(message.seq))
    .limit(1)
    .as("last_message");

/**
 * The last message with text in each of these conversations, one index lookup per conversation.
 * It does not check access: give it only conversations the person was already allowed to list.
 */
export async function lastMessages(db: Database, conversationIds: string[]) {
  const found = new Map<string, MessagePreview>();
  if (!conversationIds.length) return found;
  const last = lastMessageOf(db);
  const rows = await db
    .select({
      id: conversation.id,
      role: last.role,
      botId: last.botId,
      content: last.content,
      asks: last.asks,
    })
    .from(conversation)
    .innerJoinLateral(last, sql`true`)
    .where(inArray(conversation.id, conversationIds));
  for (const row of rows) {
    // A reply that is only a question block has no text of its own.
    const text = previewText(row.content) || (row.asks ? "Asked you a question" : "");
    if (text)
      found.set(row.id, {
        role: row.role === "assistant" ? "assistant" : "user",
        botId: row.role === "assistant" ? row.botId : null,
        text,
        ...(row.asks && { asks: true as const }),
      });
  }
  return found;
}
