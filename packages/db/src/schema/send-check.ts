import { sql } from "drizzle-orm";
import {
  bytea,
  check,
  foreignKey,
  index,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { zetta } from "./pg-schema";
import { inWorkspace } from "./workspace-table";
import { bot, conversation } from "./chat";

/** Bytes of one stored hash: 48 bits, so it is a whole JavaScript number and a chance match is about one in 10^14 per lookup. */
export const SEND_CHECK_HASH_BYTES = 6;
/** Bytes of hashes kept for one conversation and bot (131,072 hashes). Past it the oldest go first. */
export const SEND_CHECK_FACTS_BYTES_MAX = 786_432;
/**
 * `whole`: every turn of the bot in this conversation was followed since the row was made, so a check can trust what is missing.
 * `partial`: it was not (the bot had answered here before the row existed, or a turn ran on an engine that does not show what it
 * read): every step passes. Once partial, always partial.
 */
export const SEND_CHECK_COVERAGE = ["whole", "partial"] as const;
/** Whether the last turn's engine showed its tool results. A turn starts as `unreported` and becomes `reported` when the engine does. */
export const SEND_CHECK_LAST_TURN = ["reported", "unreported"] as const;

/**
 * What one bot read in one conversation, for the check of what it sends (apps/server/src/modules/chat/send-check.ts): salted 48-bit
 * hashes of the facts found in its sources, oldest first, never the text itself. `salt` is random per row. Read once when a turn
 * starts and appended in batches while it runs, so a restart or another server process sees the same facts. Goes with its
 * conversation and with its bot.
 */
export const sendCheckFact = zetta.table(
  "send_check_fact",
  {
    workspaceId: inWorkspace(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade", onUpdate: "restrict" }),
    botId: uuid("bot_id").notNull(),
    salt: bytea("salt").notNull(),
    hashes: bytea("hashes")
      // `decode`, not `'\x'::bytea`: drizzle-kit drops a trailing `::<type>` from a default.
      .default(sql`decode('', 'hex')`)
      .notNull(),
    coverage: text("coverage", { enum: SEND_CHECK_COVERAGE }).notNull(),
    lastTurn: text("last_turn", { enum: SEND_CHECK_LAST_TURN }).default("reported").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ name: "send_check_fact_pkey", columns: [t.conversationId, t.botId] }),
    foreignKey({
      name: "send_check_fact_bot_id_workspace_fkey",
      columns: [t.botId, t.workspaceId],
      foreignColumns: [bot.id, bot.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("send_check_fact_bot_idx").on(t.botId),
    check("send_check_fact_coverage_check", sql`${t.coverage} in ('whole', 'partial')`),
    check("send_check_fact_last_turn_check", sql`${t.lastTurn} in ('reported', 'unreported')`),
    check("send_check_fact_salt_check", sql`octet_length(${t.salt}) = 8`),
    check(
      "send_check_fact_hashes_check",
      sql`octet_length(${t.hashes}) <= ${sql.raw(String(SEND_CHECK_FACTS_BYTES_MAX))} and octet_length(${t.hashes}) % ${sql.raw(String(SEND_CHECK_HASH_BYTES))} = 0`,
    ),
  ],
);
