import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  type AnyPgColumn,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { zetta } from "./pg-schema";
import { inWorkspace } from "./workspace-table";

import { user } from "./auth";
import { OUTPUT_STYLE_KEYS, outputStyle } from "./output-styles";
import { searchVector } from "./search";
import { SHARED_ACCOUNT } from "@zetta/core/engine-accounts";

const restrict = { onDelete: "restrict", onUpdate: "restrict" } as const;
const setNull = { onDelete: "set null", onUpdate: "restrict" } as const;
const cascade = { onDelete: "cascade", onUpdate: "restrict" } as const;

/**
 * Where a bot came from when it was imported from outside (today: the Grok Bot marketplace). Credits the author, keeps the source link and
 * the integrations the original needs, matched to a Zetta plugin id when one exists (null = no Zetta equivalent).
 */
export type BotOrigin = {
  source: "grok_marketplace";
  url: string;
  slug: string;
  creator: string;
  handle: string | null;
  importedAt: string;
  integrations: { name: string; description: string; pluginId: string | null }[];
};

/** Visual grouping of bots. Never an access boundary (RFC-001). */
export const folder = zetta.table(
  "folder",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, restrict),
    name: text("name").notNull(),
    // Inner groups: a folder may sit inside another of the same owner (checked by the service).
    parentId: uuid("parent_id").references((): AnyPgColumn => folder.id, restrict),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("folder_parent_id_idx").on(table.parentId),
    unique("folder_owner_name_unique").on(table.workspaceId, table.ownerUserId, table.name),
    check("folder_name_check", sql`length(btrim(${table.name})) between 1 and 80`),
  ],
);

export const bot = zetta.table(
  "bot",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, restrict),
    kind: text("kind", { enum: ["chief", "specialist"] }).notNull(),
    // private: the owner. people: the owner and the people listed in `bot_share`. team: every member of the workspace.
    visibility: text("visibility", { enum: ["private", "people", "team"] }).notNull(),
    folderId: uuid("folder_id").references(() => folder.id, restrict),
    name: text("name").notNull(),
    // Friendly-url id, unique across the installation and fixed at creation (renames keep it). Names the bot's database schema (`<snake>_bot`).
    slug: text("slug").notNull(),
    description: text("description").default("").notNull(),
    // One short line saying what the bot is for ("Support lead"), shown beside the name wherever a bot is chosen. Empty: the UI falls back
    // to the seat title, the first line of `description`, then the kind (`botRole` in @zetta/core/bot-role).
    role: text("role").default("").notNull(),
    harness: text("harness", {
      enum: [
        "pi",
        "codex",
        "omp",
        "claude-code",
        "opencode",
        "cursor",
        "hermes",
        "deepseek",
        "fixture",
        "decision",
        // A remote agent that speaks AG-UI (@zetta/core/agui); `model` holds the id of the agent. A text enum: no migration.
        "ag-ui",
      ],
    })
      .default("fixture")
      .notNull(),
    model: text("model"),
    // Second harness for a turn the main one cannot answer (usage limit, sign-in or install problem). Null = no fallback.
    fallbackHarness: text("fallback_harness", {
      enum: ["pi", "codex", "omp", "claude-code", "opencode", "cursor", "hermes", "deepseek"],
    }),
    fallbackModel: text("fallback_model"),
    personality: text("personality").default("").notNull(),
    instructions: text("instructions").default("").notNull(),
    // Tone of voice: a built-in key, or `custom` + `output_style_id` (live reference, so edits reach every bot using it).
    outputStyle: text("output_style", { enum: OUTPUT_STYLE_KEYS }).default("default").notNull(),
    outputStyleId: uuid("output_style_id").references(() => outputStyle.id, restrict),
    // Picture: a frontend-built SVG preset with its colors, or an uploaded image (data URL). Null = generated default.
    avatar: jsonb("avatar").$type<
      { kind: "preset"; preset: string; colors: string[] } | { kind: "image"; src: string }
    >(),
    // Set when the bot was imported from outside; null for a bot made here.
    origin: jsonb("origin").$type<BotOrigin>(),
    onboarded: boolean("onboarded").default(true).notNull(),
    // Computer use the owner granted this bot: off (default), browser only, or browser + desktop.
    computerMode: text("computer_mode", { enum: ["off", "browser", "desktop"] })
      .default("off")
      .notNull(),
    // Autolearn: after a correction or a method that worked, a review saves what the bot learned as a skill of its own (auto), asks
    // first (suggest), or does nothing (off). See memory/skill-review.ts.
    autoLearn: text("auto_learn", { enum: ["off", "suggest", "auto"] })
      .default("auto")
      .notNull(),
    // How many bytes of the chat a turn of this bot reads back (null: the default, CONTEXT_BYTES_DEFAULT in modules/chat/context.ts). Every
    // turn starts a fresh process, so this is all the bot remembers of the chat besides its summary and its memory.
    contextBytes: integer("context_bytes"),
    // The summary of what fell out of the chat view (modules/chat/summary.ts): who writes it (the owner's chief, this bot's own engine, or
    // nobody), how long it may be, and how much must fall out of view before it is refreshed. Null: the defaults of summary.ts.
    summaryMode: text("summary_mode", { enum: ["chief", "bot", "off"] })
      .default("chief")
      .notNull(),
    summaryMaxChars: integer("summary_max_chars"),
    summaryGapBytes: integer("summary_gap_bytes"),
    // The voice of a spoken call and of the Listen button: the speech provider's own voice name or id, and the language it speaks ("pt-BR").
    // Null: the installation's. Kept on the server because a phone call has no browser to remember it.
    voice: text("voice"),
    voiceLanguage: text("voice_language"),
    // How many hits `zetta:chats` returns for this bot by default, and at most (null: SEARCH_LIMIT_DEFAULT of modules/search/service.ts).
    chatSearchLimit: integer("chat_search_limit"),
    // Code access the owner granted this bot: a persistent per-user code directory where it can run git, edit files and push. On by default.
    codeAccess: boolean("code_access").default(true).notNull(),
    // Whose agent account runs this bot for someone who is not its owner (@zetta/core/engine-accounts): the person who asks, or, in a
    // room, its owner.
    sharedAccount: text("shared_account", { enum: SHARED_ACCOUNT }).default("asker").notNull(),
    // Who a commit of this bot is signed as: the server's git config (default), the bot's own address, the owner's account, or `commit_email`.
    commitIdentity: text("commit_identity", { enum: ["git-config", "bot", "account", "custom"] })
      .default("git-config")
      .notNull(),
    commitEmail: text("commit_email"),
    // Connections this bot needs before it is ready ([{ key, provider }]); bound per user in bot_connection.
    requiredConnections: jsonb("required_connections")
      .$type<{ key: string; provider: string }[]>()
      .default([])
      .notNull(),
    archived: boolean("archived").default(false).notNull(),
    version: integer("version").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("bot_id_workspace_unique").on(table.id, table.workspaceId),
    index("bot_folder_id_idx").on(table.folderId),
    index("bot_owner_idx").on(table.ownerUserId),
    // At most one personal chief per user, stable across folder moves.
    uniqueIndex("bot_one_chief_per_owner")
      .on(table.workspaceId, table.ownerUserId)
      .where(sql`${table.kind} = 'chief'`),
    check(
      "bot_chief_private_check",
      sql`${table.kind} <> 'chief' or ${table.visibility} = 'private'`,
    ),
    check("bot_name_check", sql`length(btrim(${table.name})) between 1 and 80`),
    check("bot_role_check", sql`length(${table.role}) <= 60`),
    check(
      "bot_context_bytes_check",
      sql`${table.contextBytes} is null or ${table.contextBytes} between 4000 and 60000`,
    ),
    check(
      "bot_summary_max_chars_check",
      sql`${table.summaryMaxChars} is null or ${table.summaryMaxChars} between 500 and 6000`,
    ),
    check(
      "bot_summary_gap_bytes_check",
      sql`${table.summaryGapBytes} is null or ${table.summaryGapBytes} between 500 and 20000`,
    ),
    check("bot_voice_check", sql`${table.voice} is null or length(${table.voice}) <= 100`),
    check(
      "bot_voice_language_check",
      sql`${table.voiceLanguage} is null or length(${table.voiceLanguage}) <= 35`,
    ),
    check(
      "bot_chat_search_limit_check",
      sql`${table.chatSearchLimit} is null or ${table.chatSearchLimit} between 1 and 10`,
    ),
    index("bot_output_style_id_idx").on(table.outputStyleId),
    check(
      "bot_output_style_check",
      sql`(${table.outputStyle} = 'custom') = (${table.outputStyleId} is not null)`,
    ),
    uniqueIndex("bot_slug_key").on(table.workspaceId, table.slug),
    check(
      "bot_slug_check",
      sql`${table.slug} ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and length(${table.slug}) <= 48 and ${table.slug} !~ '^pg-'`,
    ),
  ],
);

/**
 * The people a bot of visibility `people` is shared with (docs/decisions/bot-sharing.md). They use the bot as a member of the team would:
 * chat, mention, add it to a room. They never edit it. Rows exist only while the bot is `people`: narrowing it to private or team, or a
 * person leaving the workspace, deletes them, so coming back later does not restore access.
 */
export const botShare = zetta.table(
  "bot_share",
  {
    workspaceId: inWorkspace(),
    botId: uuid("bot_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, restrict),
    grantedByUserId: text("granted_by_user_id")
      .notNull()
      .references(() => user.id, restrict),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ name: "bot_share_pkey", columns: [table.botId, table.userId] }),
    foreignKey({
      name: "bot_share_bot_id_workspace_fkey",
      columns: [table.botId, table.workspaceId],
      foreignColumns: [bot.id, bot.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("bot_share_user_id_idx").on(table.userId),
    index("bot_share_granted_by_user_id_idx").on(table.grantedByUserId),
  ],
);

export const conversation = zetta.table(
  "conversation",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, restrict),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, restrict),
    // chat: a person with a bot. discussion: a group of bots (transcript of modules/discussions). inbound: outside people via a plugin channel.
    kind: text("kind", { enum: ["chat", "discussion", "inbound"] })
      .default("chat")
      .notNull(),
    title: text("title").default("New chat").notNull(),
    // Like tmux automatic-rename: a person's rename sets "manual" and the bot turn never names the chat again.
    titleSource: text("title_source", { enum: ["auto", "manual"] })
      .default("auto")
      .notNull(),
    pinned: boolean("pinned").default(false).notNull(),
    favorite: boolean("favorite").default(false).notNull(),
    /** Threads: an archived conversation leaves the tab bar and lists, and opening it restores it. */
    archived: boolean("archived").default(false).notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** Frozen notes prompt block per bot (profile and the bot's own notes), captured at the first turn so the prefix stays stable for the whole conversation. */
    notesSnapshot: jsonb("notes_snapshot").$type<
      Record<
        string,
        {
          user: { id: string; content: string }[];
          notes: { id: string; content: string }[];
          /** Added later; a snapshot frozen before them has neither (see features/knowledge.ts `NotesSnapshot`). */
          conventions?: { id: string; content: string };
          lessons?: {
            id: string;
            content: string;
            topic: string;
            scope: "topic" | "always";
          }[];
          lessonsRev?: string;
          /** What the person marked worth raising or not (modules/brief/raising.ts); added later, so older snapshots have none. */
          raising?: { id: string; content: string };
        }
      >
    >(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("conversation_bot_id_idx").on(table.botId),
    index("conversation_owner_idx").on(table.ownerUserId, table.updatedAt),
    index("conversation_search_idx").using("gin", searchVector(table.title)),
  ],
);

export const message = zetta.table(
  "message",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversation.id, restrict),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, restrict),
    seq: integer("seq").notNull(),
    role: text("role", { enum: ["user", "assistant", "system"] }).notNull(),
    content: text("content").notNull(),
    // running: generation in progress (persisted early so a disconnect or crash never loses partial output).
    status: text("status", { enum: ["complete", "failed", "running", "interrupted", "cancelled"] })
      .default("complete")
      .notNull(),
    clientRequestId: text("client_request_id"),
    mentions: jsonb("mentions"),
    // Provenance for the answer: which memories/instructions were used, learning receipts, tool notes. Never secrets.
    meta: jsonb("meta"),
    // Bot configuration version that produced an assistant message; onboarding evidence is version-specific.
    botVersion: integer("bot_version"),
    // Thread reply when set; points at a message in the same conversation.
    parentMessageId: uuid("parent_message_id").references((): AnyPgColumn => message.id, setNull),
    // Author bot for assistant messages: the conversation's own bot, or a member bot in a room. Never another bot's chat (insertMessage and the message_author_guard trigger refuse it).
    botId: uuid("author_bot_id").references(() => bot.id, setNull),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /** When the author last changed the text; null = never edited. Every earlier text stays in `message_revision`. */
    editedAt: timestamp("edited_at", { withTimezone: true }),
    /** The server instance running this row (see server_instance). Recovery leaves the rows of a live instance alone. */
    ownerInstance: uuid("owner_instance"),
  },
  (table) => [
    unique("message_id_workspace_unique").on(table.id, table.workspaceId),
    index("message_running_idx")
      .on(table.ownerUserId, table.botId)
      .where(sql`${table.status} = 'running'`),
    index("message_parent_message_id_idx").on(table.parentMessageId),
    index("message_author_bot_id_idx").on(table.botId),
    index("message_owner_user_id_idx").on(table.ownerUserId),
    unique("message_conversation_seq_unique").on(table.conversationId, table.seq),
    uniqueIndex("message_client_request_unique")
      .on(table.conversationId, table.clientRequestId)
      .where(sql`${table.clientRequestId} is not null`),
    check("message_content_check", sql`length(${table.content}) <= 65536`),
    index("message_search_idx").using("gin", searchVector(table.content)),
  ],
);

/** An earlier text of an edited message, saved when the edit happens so nothing is lost. The current text stays in `message.content`. */
export const messageRevision = zetta.table(
  "message_revision",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    messageId: uuid("message_id")
      .notNull()
      .references(() => message.id, cascade),
    /** The text the message had before this edit. */
    content: text("content").notNull(),
    editedByUserId: text("edited_by_user_id")
      .notNull()
      .references(() => user.id, restrict),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "message_revision_message_id_workspace_fkey",
      columns: [table.messageId, table.workspaceId],
      foreignColumns: [message.id, message.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("message_revision_message_id_idx").on(table.messageId, table.createdAt),
    check("message_revision_content_check", sql`length(${table.content}) <= 65536`),
  ],
);

/**
 * `sent`: written to the bot that is working, which has not read it yet (see `streamCli`); it goes back to `pending` if that run ends
 * first. `held`: no longer written (a Stop used to hold waiting messages); old rows can still be sent or removed.
 */
export const CHAT_QUEUE_STATUSES = [
  "pending",
  "running",
  "failed",
  "merged",
  "sent",
  "held",
] as const;
export type ChatQueueStatus = (typeof CHAT_QUEUE_STATUSES)[number];

/** A user message sent while its chat was busy: saved at once, answered in its thread when the turn before it ends. The row is deleted
 * when that answer ends, so it only lives while the message waits or is being answered (and survives a restart). */
export const chatQueue = zetta.table(
  "chat_queue",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, cascade),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversation.id, cascade),
    messageId: uuid("message_id")
      .notNull()
      .references(() => message.id, cascade),
    // `merged`: answered together with the running row named by `batchId`. `held`: the person stopped the bot before this message was
    // read; it waits until they send it or remove it.
    status: text("status", { enum: CHAT_QUEUE_STATUSES }).default("pending").notNull(),
    /** The running row whose turn also answers this message (set while `merged`). */
    batchId: uuid("batch_id"),
    // Starts of this answer; a message that keeps failing (or crashing the process) stops at a limit instead of looping.
    attempts: integer("attempts").default(0).notNull(),
    reasonCode: text("reason_code"),
    // Send options read when the answer runs: { fileRefs, memoryIds }.
    input: jsonb("input"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /** The server instance running this row (see server_instance). Recovery leaves the rows of a live instance alone. */
    ownerInstance: uuid("owner_instance"),
  },
  (table) => [
    uniqueIndex("chat_queue_one_running")
      .on(table.conversationId)
      .where(sql`${table.status} = 'running'`),
    unique("chat_queue_message_unique").on(table.messageId),
    index("chat_queue_conversation_created_idx").on(table.conversationId, table.createdAt),
    index("chat_queue_status_created_idx").on(table.status, table.createdAt),
    index("chat_queue_owner_user_id_idx").on(table.ownerUserId),
  ],
);

/** Immutable per-version copy of a bot's configuration, so a run or proposal can be tied to the exact settings it used. */
export const botRevision = zetta.table(
  "bot_revision",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, restrict),
    version: integer("version").notNull(),
    config: jsonb("config").notNull(),
    changedByUserId: text("changed_by_user_id")
      .notNull()
      .references(() => user.id, restrict),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "bot_revision_bot_id_workspace_fkey",
      columns: [table.botId, table.workspaceId],
      foreignColumns: [bot.id, bot.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("restrict"),
    index("bot_revision_changed_by_user_id_idx").on(table.changedByUserId),
    unique("bot_revision_unique").on(table.botId, table.version),
  ],
);

export const CONTEXT_BYTES_MIN = 4_000;
export const CONTEXT_BYTES_MAX = 60_000;
/** The default length of a summary; a bot can ask for 500 to 6,000 (the column of `bot` and the check below). */
export const SUMMARY_MAX_CHARS = 2_000;
export const SUMMARY_CHARS_MIN = 500;
export const SUMMARY_CHARS_MAX = 6_000;
export const SUMMARY_GAP_MIN = 500;
export const SUMMARY_GAP_MAX = 20_000;
export const CHAT_SEARCH_LIMIT_MAX = 10;
/**
 * What a bot knows of the part of a chat that no longer fits what it reads back each turn: a short summary written by the owner's chief
 * engine from the messages that were cut (see modules/chat/summary.ts). One row per chat, bot and thread. `through_seq` is the last
 * message the summary covers. It is derived text: the turn frames it as data, never as an instruction.
 */
export const conversationSummary = zetta.table(
  "conversation_summary",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, restrict),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversation.id, cascade),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, cascade),
    /** The thread the summary belongs to; null for the main line. */
    threadRootId: uuid("thread_root_id").references(() => message.id, cascade),
    throughSeq: integer("through_seq").notNull(),
    body: text("body").default("").notNull(),
    /** A refresh is wanted when the cut part grew past what `through_seq` covers; the job sets this when it starts and clears it when done. */
    status: text("status", { enum: ["ready", "pending", "running", "failed"] })
      .default("pending")
      .notNull(),
    wantedThroughSeq: integer("wanted_through_seq").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("conversation_summary_unique").on(
      table.conversationId,
      table.botId,
      sql`coalesce(${table.threadRootId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    index("conversation_summary_due_idx").on(table.status, table.updatedAt),
    check("conversation_summary_body_len", sql`char_length(${table.body}) <= ${SUMMARY_CHARS_MAX}`),
  ],
);

/**
 * A goal a bot keeps working on across turns, started only after the user approved it (a `start_loop` proposal). Each iteration is one
 * chat turn in the conversation; the bot ends it with goal_progress (keep going) or goal_done. No fixed turn limit: it pauses when it stops
 * making progress, keeps failing, hands off, or the user presses Stop.
 */
export const goalLoop = zetta.table(
  "goal_loop",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, restrict),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversation.id, restrict),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, restrict),
    goal: text("goal").notNull(),
    doneWhen: text("done_when").notNull(),
    /** The user's own words that led to the loop: every step reads them, and goal_done is checked against them. */
    request: text("request").default("").notNull(),
    status: text("status", { enum: ["running", "paused", "done", "failed", "cancelled"] })
      .default("running")
      .notNull(),
    iterations: integer("iterations").default(0).notNull(),
    /** The bot's latest summary of what is done and what is left. */
    progress: text("progress").default("").notNull(),
    /** Iterations in a row without new progress or with an error; the loop pauses at 3. */
    stalls: integer("stalls").default(0).notNull(),
    reason: text("reason"),
    /** Failed steps in a row. Separate from `stalls`: a failure waits (backoff), a stall changes approach. */
    failures: integer("failures").default(0).notNull(),
    /** While set and in the future, the driver waits before the next step. */
    retryAt: timestamp("retry_at", { withTimezone: true }),
    /** Why the last step failed, handed to the bot in the next step's prompt. */
    lastError: text("last_error"),
    /** What the bot learned along the way, newest last; the next steps read it. */
    lessons: text("lessons").default("").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    /** The server instance running this row (see server_instance). Recovery leaves the rows of a live instance alone. */
    ownerInstance: uuid("owner_instance"),
  },
  (table) => [
    index("goal_loop_owner_user_id_idx").on(table.ownerUserId),
    index("goal_loop_bot_id_idx").on(table.botId),
    index("goal_loop_conversation_idx").on(table.conversationId, table.status),
    // The driver polls running loops that are due.
    index("goal_loop_running_retry_idx")
      .on(table.retryAt)
      .where(sql`${table.status} = 'running'`),
    // memory jobs scan finished loops of the last day across owners
    index("goal_loop_status_updated_idx").on(table.status, table.updatedAt),
    // One active loop per bot in a conversation: team members each pursue their own goal in the room's conversation.
    uniqueIndex("goal_loop_one_active")
      .on(table.conversationId, table.botId)
      .where(sql`${table.status} in ('running', 'paused')`),
  ],
);
