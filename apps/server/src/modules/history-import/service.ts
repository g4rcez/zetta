// Brings a person's chat history from another assistant into Zetta: every conversation of the export becomes a chat with the bot they
// picked, with its title, its messages in order and its dates. Conversations only; what the other assistant remembered is not read.
import { topics } from "@zetta/core/live-topics";
import type { Database } from "@zetta/db";
import { and, eq, sql } from "@zetta/db/query";
import { conversation, message } from "@zetta/db/schema/chat";

import { MAX_MESSAGE } from "../chat/messages";
import { events } from "../events/bus";
import type { ActiveActor } from "../identity/access";
import { readConversationsFile, type ArchiveLimits } from "./archive";
import { neutralize, parseExportText, type ParsedConversation, type ParseLimits } from "./parse";

export type HistoryImportLimits = ArchiveLimits &
  ParseLimits & {
    /** New chats one import makes. Conversations that are already there do not count, so importing a long file again goes on. */
    conversations: number;
  };

export const HISTORY_IMPORT_LIMITS: HistoryImportLimits = {
  // base64 of 10 MB is 13.4 MB: the server's body limit (16 MB) is the outer wall, this is the exact one.
  uploadBytes: 10 * 1024 * 1024,
  unpackedBytes: 64 * 1024 * 1024,
  entries: 20_000,
  conversations: 500,
  messagesPerConversation: 2000,
  messageChars: MAX_MESSAGE,
};

export type HistoryImportResult = {
  conversations: {
    imported: number;
    /** Imported before into this bot by this person (or twice in the file). */
    alreadyThere: number;
    skipped: {
      /** No message of the person or of the assistant with text. */
      empty: number;
      /** Not a conversation of a known shape. */
      invalid: number;
      /** Past the number of chats one import makes. */
      overLimit: number;
    };
  };
  messages: {
    imported: number;
    skipped: { tooLong: number; overLimit: number };
  };
};

/**
 * The mark of an imported chat, kept in `meta` of its first message (the conversation row has no free-form column): the key of the
 * source conversation. A second import of the same conversation into the same bot by the same person finds it and adds nothing.
 */
export type HistoryImportMark = { historyImport: { key: string } };
const markKey = sql<string | null>`${message.meta}->'historyImport'->>'key'`;

const INSERT_BATCH = 200;

export type HistoryImportDeps = {
  db: Database;
  /** The chat service's rule for a bot the person can see and use; throws NOT_FOUND otherwise. */
  visibleBot: (actor: ActiveActor, botId: string) => Promise<{ id: string }>;
  limits?: Partial<HistoryImportLimits>;
};

export function createHistoryImport({ db, visibleBot, limits: custom }: HistoryImportDeps) {
  const limits = { ...HISTORY_IMPORT_LIMITS, ...custom };

  /** One chat with its messages. The dates are the source's; a message without one takes the date of the one before it. */
  async function insertChat(
    tx: Pick<Database, "insert">,
    userId: string,
    botId: string,
    c: ParsedConversation,
    now: Date,
  ) {
    const first = c.messages[0]?.at;
    const last = c.messages.findLast((m) => m.at)?.at;
    const createdAt = c.createdAt ?? first ?? now;
    const [row] = await tx
      .insert(conversation)
      .values({
        ownerUserId: userId,
        botId,
        title: c.title,
        // The title is the one the person knows; the bot's next turn does not rename the chat.
        titleSource: "manual",
        createdAt,
        updatedAt: c.updatedAt ?? last ?? createdAt,
      })
      .returning({ id: conversation.id });
    let at = createdAt;
    const rows = c.messages.map((m, i) => {
      at = m.at ?? at;
      return {
        ownerUserId: userId,
        conversationId: row!.id,
        seq: i + 1,
        role: m.role,
        content: neutralize(m.text),
        botId: m.role === "assistant" ? botId : null,
        meta: i === 0 ? ({ historyImport: { key: c.key } } satisfies HistoryImportMark) : null,
        createdAt: at,
      };
    });
    for (let i = 0; i < rows.length; i += INSERT_BATCH)
      await tx.insert(message).values(rows.slice(i, i + INSERT_BATCH));
  }

  return {
    limits,
    /**
     * Imports an uploaded export (the archive, or the conversations file inside it) into chats with `botId`. All or nothing: a file
     * that fails half way leaves no chat behind.
     */
    async importFile(
      actor: ActiveActor,
      botId: string,
      bytes: Uint8Array,
    ): Promise<HistoryImportResult> {
      await visibleBot(actor, botId);
      const parsed = parseExportText(readConversationsFile(bytes, limits), limits);
      const result: HistoryImportResult = {
        conversations: {
          imported: 0,
          alreadyThere: 0,
          skipped: { empty: 0, invalid: parsed.invalid, overLimit: 0 },
        },
        messages: { imported: 0, skipped: { tooLong: 0, overLimit: 0 } },
      };
      const now = new Date();
      await db.transaction(async (tx) => {
        // One import at a time for a person and a bot, on every server: two at once would both find nothing and both write.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`zetta:history-import:${actor.userId}:${botId}`}))`,
        );
        const there = new Set(
          (
            await tx
              .select({ key: markKey })
              .from(message)
              .innerJoin(conversation, eq(conversation.id, message.conversationId))
              .where(
                and(
                  eq(conversation.ownerUserId, actor.userId),
                  eq(conversation.botId, botId),
                  eq(message.seq, 1),
                  sql`${markKey} is not null`,
                ),
              )
          ).map((r) => r.key),
        );
        for (const c of parsed.conversations) {
          if (!c.messages.length) result.conversations.skipped.empty++;
          else if (there.has(c.key)) result.conversations.alreadyThere++;
          else if (result.conversations.imported >= limits.conversations)
            result.conversations.skipped.overLimit++;
          else {
            await insertChat(tx, actor.userId, botId, c, now);
            there.add(c.key);
            result.conversations.imported++;
            result.messages.imported += c.messages.length;
            result.messages.skipped.tooLong += c.skipped.tooLong;
            result.messages.skipped.overLimit += c.skipped.overLimit;
          }
        }
      });
      if (result.conversations.imported) events.publish([actor.userId], topics.conversations);
      return result;
    },
  };
}

export type HistoryImport = ReturnType<typeof createHistoryImport>;
