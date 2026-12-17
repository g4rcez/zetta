import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { ATTENTION_KINDS, ATTENTION_MARKS, URGENCIES } from "@zetta/core/attention-kinds";
import type { WorkData } from "@zetta/core/work-suggestions";
import { zetta } from "./pg-schema";
import { inWorkspace } from "./workspace-table";

import { user } from "./auth";
import { bot, conversation, message } from "./chat";
import { connection } from "./connections";
import { discussion } from "./discussions";

const restrict = { onDelete: "restrict", onUpdate: "restrict" } as const;
const setNull = { onDelete: "set null", onUpdate: "restrict" } as const;
const owner = () =>
  text("owner_user_id")
    .notNull()
    .references(() => user.id, restrict);
const created = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();

export const ROUTINE_RUN_STATUSES = [
  "running",
  "succeeded",
  "failed",
  "skipped",
  "blocked",
  "interrupted",
  "cancelled",
  "following",
] as const;
export const ROUTINE_OVERLAP_POLICIES = ["skip", "queue", "replace"] as const;
export const ROUTINE_CATCH_UPS = ["run_once", "skip"] as const;
/** "task": each run does the prompt. "goal": a standing goal; each run continues from the last run's progress, and only the person ends it. */
export const ROUTINE_MODES = ["task", "goal"] as const;
/** Where an event of a trigger is: on its way to a run (`received`, `checking`, `waiting`), or settled (`started`, or one of the skips). */
export const ROUTINE_TRIGGER_EVENT_STATES = [
  "received",
  "checking",
  "waiting",
  "started",
  "skipped_condition",
  "skipped_limit",
  "skipped_off",
] as const;
export const ROUTINE_TRIGGER_VERDICTS = ["none", "match", "no_match", "unchecked"] as const;
/** Pre-model hooks: add_context | redact | stop | background (start an owned background chat task). */
export const hook = zetta.table(
  "hook",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, restrict),
    kind: text("kind", { enum: ["add_context", "redact", "stop", "background"] }).notNull(),
    pattern: text("pattern").default("").notNull(),
    value: text("value").default("").notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    position: integer("position").default(0).notNull(),
    createdAt: created(),
  },
  (t) => [index("hook_owner_user_id_idx").on(t.ownerUserId), index("hook_bot_idx").on(t.botId)],
);

export const routine = zetta.table(
  "routine",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, restrict),
    title: text("title").notNull(),
    prompt: text("prompt").notNull(),
    timezone: text("timezone").default("UTC").notNull(),
    dailyAt: text("daily_at"),
    // Days a daily routine runs on, 0 = Sunday … 6 = Saturday. Null = every day. Only read together with `daily_at`.
    weekdays: integer("weekdays").array(),
    everyMinutes: integer("every_minutes"),
    kind: text("kind", { enum: ["recurring", "once"] })
      .default("recurring")
      .notNull(),
    conversationMode: text("conversation_mode", { enum: ["new", "continue"] })
      .default("new")
      .notNull(),
    version: integer("version").default(1).notNull(),
    archived: boolean("archived").default(false).notNull(),
    workflowId: uuid("workflow_id").references(() => workflow.id, setNull),
    onceAt: timestamp("once_at", { withTimezone: true }),
    paused: boolean("paused").default(true).notNull(),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    // Where the routine is in its life, kept in the database so a restart (or a bot) can tell what to continue:
    // paused (not scheduled), scheduled (waiting for nextRunAt), running, failed/interrupted (needs a re-run), blocked (needs a person), completed (one-time routine done).
    status: text("status", {
      enum: ["paused", "scheduled", "running", "failed", "interrupted", "blocked", "completed"],
    })
      .default("paused")
      .notNull(),
    statusReason: text("status_reason"),
    statusAt: timestamp("status_at", { withTimezone: true }).defaultNow().notNull(),
    /** When an occurrence comes while the previous run still works: skip it, or wait for the run to end. */
    overlapPolicy: text("overlap_policy", { enum: ROUTINE_OVERLAP_POLICIES })
      .default("skip")
      .notNull(),
    /** After the server was down past one or more occurrences: run once for all of them, or skip to the next one. */
    catchUp: text("catch_up", { enum: ROUTINE_CATCH_UPS }).default("run_once").notNull(),
    mode: text("mode", { enum: ROUTINE_MODES }).default("task").notNull(),
    /** "Skip next": every occurrence due at or before this instant is skipped, then it is cleared. */
    skipUntil: timestamp("skip_until", { withTimezone: true }),
    /** Failed occurrences in a row; at `maxFailures` the routine pauses itself with one card. A success sets it back to 0. */
    failures: integer("failures").default(0).notNull(),
    maxFailures: integer("max_failures").default(5).notNull(),
    /** The room whose bot proposed this routine. While the routine is active, the room is not idle: its work happens in the routine's chat. */
    originDiscussionId: uuid("origin_discussion_id").references(() => discussion.id, setNull),
    createdAt: created(),
  },
  (t) => [
    index("routine_origin_discussion_id_idx").on(t.originDiscussionId),
    index("routine_workflow_id_idx").on(t.workflowId),
    index("routine_owner_user_id_idx").on(t.ownerUserId),
    index("routine_bot_id_idx").on(t.botId),
    index("routine_due_idx").on(t.paused, t.nextRunAt),
  ],
);

/**
 * An extra way to start a routine, next to its schedule. `webhook`: a POST to the trigger's URL with its secret. `gmail` and
 * `home_assistant`: polled by the worker (`cursor` remembers where it stopped, so the first poll fires nothing). `filter` is a Gmail search
 * query or a Home Assistant entity, per kind. Only the hash of a webhook secret is kept.
 */
export const routineTrigger = zetta.table(
  "routine_trigger",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    routineId: uuid("routine_id")
      .notNull()
      .references(() => routine.id, restrict),
    ownerUserId: owner(),
    kind: text("kind", { enum: ["webhook", "gmail", "home_assistant", "event"] }).notNull(),
    secretHash: text("secret_hash"),
    filter: jsonb("filter").default({}).notNull(),
    cursor: jsonb("cursor"),
    status: text("status", { enum: ["active", "paused", "failing"] })
      .default("active")
      .notNull(),
    statusReason: text("status_reason"),
    /** Polls that failed in a row. At 5 the trigger becomes `failing` and the owner gets an attention card. */
    failures: integer("failures").default(0).notNull(),
    nextPollAt: timestamp("next_poll_at", { withTimezone: true }),
    /** In the person's own words: an event starts the routine only when it matches ("only customer complaints"). Empty = every event. */
    condition: text("condition").default("").notNull(),
    createdAt: created(),
  },
  (t) => [
    check("routine_trigger_condition_check", sql`length(${t.condition}) <= 500`),
    index("routine_trigger_routine_id_idx").on(t.routineId),
    index("routine_trigger_owner_user_id_idx").on(t.ownerUserId),
    index("routine_trigger_poll_idx")
      .on(t.nextPollAt)
      .where(sql`${t.status} = 'active' and ${t.kind} <> 'webhook'`),
  ],
);

export const routineRun = zetta.table(
  "routine_run",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    routineId: uuid("routine_id")
      .notNull()
      .references(() => routine.id, restrict),
    ownerUserId: owner(),
    // "cancelled": the person stopped it (not retried). "following": the bot finished its reply but still works on the tasks it set
    // itself in that run (the task heartbeat calls it back); it settles as succeeded when they close.
    status: text("status", { enum: ROUTINE_RUN_STATUSES }).notNull(),
    reasonCode: text("reason_code"),
    output: text("output").notNull(),
    conversationId: uuid("conversation_id").references(() => conversation.id, restrict),
    // Unique per (routine, scheduled instant) or per run-now request, so a crash/retry/second worker never repeats an occurrence.
    occurrenceKey: text("occurrence_key"),
    trigger: text("trigger", { enum: ["schedule", "manual", "recovery", "webhook", "event"] })
      .default("schedule")
      .notNull(),
    /** The trigger that started a `webhook` or `event` run. */
    triggerId: uuid("trigger_id").references(() => routineTrigger.id, setNull),
    /** What started a `webhook` or `event` run: the webhook body, a new mail, a state change. Outside data, cut to 16 KB. */
    event: jsonb("event"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** 0 for the scheduled run, then 1, 2, … for each retry of it. */
    attempt: integer("attempt").default(0).notNull(),
    /** A failed run with this set in the future is waiting to be retried; the sweep runs it when due. */
    retryAt: timestamp("retry_at", { withTimezone: true }),
    /** When the owner opened the run's chat. Null = pending (running) or not seen yet: it counts in the Routines badge. */
    readAt: timestamp("read_at", { withTimezone: true }),
    /** The server instance running this row (see server_instance). Recovery leaves the rows of a live instance alone. */
    ownerInstance: uuid("owner_instance"),
  },
  (t) => [
    index("routine_run_unread_idx")
      .on(t.ownerUserId)
      .where(sql`${t.readAt} is null`),
    index("routine_run_owner_user_id_idx").on(t.ownerUserId),
    index("routine_run_conversation_id_idx").on(t.conversationId),
    index("routine_run_trigger_id_idx").on(t.triggerId, t.startedAt),
    index("routine_run_routine_idx").on(t.routineId, t.startedAt),
    index("routine_run_started_idx").on(t.startedAt),
    index("routine_run_retry_idx")
      .on(t.retryAt)
      .where(sql`${t.status} = 'failed'`),
    uniqueIndex("routine_run_occurrence")
      .on(t.routineId, t.occurrenceKey)
      .where(sql`${t.occurrenceKey} is not null`),
  ],
);

/**
 * The last events a trigger received and what became of each: waiting for its burst, started a run, or skipped (the condition did not
 * match, a run limit was reached, the routine was off). `excerpt` is a short cut of the event, kept so the person can test a condition
 * against real events; `payload` is the whole event and is cleared as soon as the event is settled. Only the newest rows of a trigger
 * are kept (see `prune` in routine-triggers.ts), because an event may hold personal data.
 */
export const routineTriggerEvent = zetta.table(
  "routine_trigger_event",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    triggerId: uuid("trigger_id")
      .notNull()
      .references(() => routineTrigger.id, { onDelete: "cascade", onUpdate: "restrict" }),
    ownerUserId: owner(),
    /** The caller's idempotency key, the mail or state id, or the app event: the same key is the same event. */
    eventKey: text("event_key").notNull(),
    excerpt: text("excerpt").default("").notNull(),
    payload: jsonb("payload"),
    // received: its condition is not checked yet. checking: being checked. waiting: will start with its burst.
    state: text("state", { enum: ROUTINE_TRIGGER_EVENT_STATES }).notNull(),
    /** What the condition said. `unchecked`: the check failed or timed out, so the event started the routine anyway. */
    verdict: text("verdict", { enum: ROUTINE_TRIGGER_VERDICTS }).default("none").notNull(),
    /** One line: why it matched or not, why the check failed, or which limit skipped it. */
    reason: text("reason").default("").notNull(),
    runId: uuid("run_id").references(() => routineRun.id, setNull),
    receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
    /** When a `checking` row was claimed, so a check that died with its process is taken over. */
    checkingAt: timestamp("checking_at", { withTimezone: true }),
  },
  (t) => [
    check("routine_trigger_event_excerpt_check", sql`length(${t.excerpt}) <= 2000`),
    check("routine_trigger_event_reason_check", sql`length(${t.reason}) <= 300`),
    uniqueIndex("routine_trigger_event_key").on(t.triggerId, t.eventKey),
    index("routine_trigger_event_trigger_idx").on(t.triggerId, t.receivedAt),
    index("routine_trigger_event_owner_user_id_idx").on(t.ownerUserId),
    index("routine_trigger_event_run_id_idx").on(t.runId),
    index("routine_trigger_event_open_idx")
      .on(t.receivedAt)
      .where(sql`${t.state} in ('received', 'checking', 'waiting')`),
  ],
);

/** Attention is separate from execution state: acknowledging never marks a run successful. */
export const attentionItem = zetta.table(
  "attention_item",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    botId: uuid("bot_id").references(() => bot.id, restrict),
    title: text("title").notNull(),
    detail: text("detail").default("").notNull(),
    nextAction: text("next_action").default("").notNull(),
    resultLink: text("result_link"),
    source: text("source", { enum: ["routine", "workflow", "manual", "bot"] })
      .default("manual")
      .notNull(),
    /** What the card is about. A decision waits in Inbox; an fyi only shows in Activity > Updates (see `categoryOf`). */
    kind: text("kind", { enum: ATTENTION_KINDS }).default("other").notNull(),
    /** The routine, loop, task, room, memory page or inbound channel the card is about, so nothing parses `sourceKey`. */
    subjectId: text("subject_id"),
    status: text("status", { enum: ["open", "acknowledged", "resolved", "cancelled"] })
      .default("open")
      .notNull(),
    // One live card per (owner, sourceKey): a repeating failure bumps `occurrences` instead of creating duplicates.
    sourceKey: text("source_key"),
    occurrences: integer("occurrences").default(1).notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    completed: text("completed").default("").notNull(),
    remaining: text("remaining").default("").notNull(),
    /** A work card's suggested next steps and the one the person chose (see core/work-suggestions.ts). Null on every other card. */
    work: jsonb("work").$type<WorkData>(),
    /** `now`: the person is alerted at once and it goes first. `today`: it waits for the next brief (see `urgencyOf`). */
    urgency: text("urgency", { enum: URGENCIES }).default("today").notNull(),
    /** What the person said about the card: worth raising or not. Null = nothing said. It feeds the raising bot's list (modules/brief). */
    feedback: text("feedback", { enum: ATTENTION_MARKS }),
    createdAt: created(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("attention_item_bot_id_idx").on(t.botId),
    // The earlier decisions on a task are read by subject when its next card is shown.
    index("attention_item_subject_idx").on(t.ownerUserId, t.subjectId),
    index("attention_owner_idx").on(t.ownerUserId, t.status),
    uniqueIndex("attention_live_source")
      .on(t.workspaceId, t.ownerUserId, t.sourceKey)
      .where(sql`${t.sourceKey} is not null and ${t.status} in ('open', 'acknowledged')`),
  ],
);

/**
 * When the Chief last wrote a brief for one person in one workspace (modules/brief), and what it said. `slotAt` is the last scheduled time
 * that was handled, spoken or silent, so a time is never handled twice; `digest` says what the last brief held, so an unchanged state is
 * not written again. `conversationId` is the chat the briefs go to; it has no foreign key, and a deleted chat just gets a new one.
 */
export const chiefBrief = zetta.table(
  "chief_brief",
  {
    workspaceId: inWorkspace(),
    // Only the state of a schedule: it goes with the person.
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade", onUpdate: "restrict" }),
    conversationId: uuid("conversation_id"),
    slotAt: timestamp("slot_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    digest: text("digest").default("").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ name: "chief_brief_pkey", columns: [t.workspaceId, t.ownerUserId] })],
);

export const workflow = zetta.table(
  "workflow",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    name: text("name").notNull(),
    graph: jsonb("graph").notNull(),
    version: integer("version").default(1).notNull(),
    createdAt: created(),
  },
  (t) => [
    unique("workflow_id_workspace_unique").on(t.id, t.workspaceId),
    index("workflow_owner_idx").on(t.ownerUserId),
  ],
);

/** Immutable published versions: a run always points at the exact graph it executed. */
export const workflowVersion = zetta.table(
  "workflow_version",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflow.id, restrict),
    version: integer("version").notNull(),
    graph: jsonb("graph").notNull(),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      name: "workflow_version_workflow_id_workspace_fkey",
      columns: [t.workflowId, t.workspaceId],
      foreignColumns: [workflow.id, workflow.workspaceId],
    })
      .onDelete("restrict")
      .onUpdate("restrict"),
    unique("workflow_version_unique").on(t.workflowId, t.version),
  ],
);

export const workflowRun = zetta.table(
  "workflow_run",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflow.id, restrict),
    ownerUserId: owner(),
    workflowVersion: integer("workflow_version").notNull(),
    // "waiting": paused at a wait or an approval step; it keeps `cursor` and wakes at `resumeAt` or when `pendingProposalId` is decided.
    status: text("status", {
      enum: ["running", "waiting", "succeeded", "failed", "interrupted", "cancelled"],
    }).notNull(),
    trace: jsonb("trace").notNull(),
    requestKey: text("request_key"),
    createdAt: created(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** The server instance running this row (see server_instance). Recovery leaves the rows of a live instance alone. */
    ownerInstance: uuid("owner_instance"),
    /** What the run was started with: a resumed run fills {{input}} with it again. */
    input: text("input").default("").notNull(),
    /** Where a waiting run continues (see `Cursor` in modules/features/workflow.ts). */
    cursor: jsonb("cursor"),
    /** A waiting run on a wait step wakes at this time. */
    resumeAt: timestamp("resume_at", { withTimezone: true }),
    /** A waiting run on an approval step wakes when this card is decided or expires. */
    pendingProposalId: uuid("pending_proposal_id"),
    /** The routine run that started this one, when a routine did. */
    routineRunId: uuid("routine_run_id"),
  },
  (t) => [
    index("workflow_run_waiting_idx")
      .on(t.status, t.resumeAt)
      .where(sql`${t.status} = 'waiting'`),
    index("workflow_run_owner_user_id_idx").on(t.ownerUserId),
    index("workflow_run_idx").on(t.workflowId, t.createdAt),
    uniqueIndex("workflow_run_request")
      .on(t.workflowId, t.requestKey)
      .where(sql`${t.requestKey} is not null`),
  ],
);

/** Immutable, team-readable copy of a conversation at publication time. */
export const snapshot = zetta.table(
  "snapshot",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    title: text("title").notNull(),
    botName: text("bot_name").notNull(),
    content: jsonb("content").notNull(),
    contentHash: text("content_hash").notNull().default(""),
    requestKey: text("request_key"),
    sourceConversationId: uuid("source_conversation_id").references(() => conversation.id, setNull),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: created(),
  },
  (t) => [
    index("snapshot_source_conversation_id_idx").on(t.sourceConversationId),
    uniqueIndex("snapshot_request")
      .on(t.workspaceId, t.ownerUserId, t.requestKey)
      .where(sql`${t.requestKey} is not null`),
  ],
);

export const reaction = zetta.table(
  "reaction",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    messageId: uuid("message_id")
      .notNull()
      .references(() => message.id, restrict),
    ownerUserId: owner(),
    emoji: text("emoji").notNull(),
    createdAt: created(),
  },
  (t) => [
    index("reaction_owner_user_id_idx").on(t.ownerUserId),
    unique("reaction_unique").on(t.messageId, t.ownerUserId, t.emoji),
  ],
);

export const FEEDBACK_RATINGS = ["up", "down"] as const;
export const FEEDBACK_REASON_MAX = 500;
/**
 * A person's rating of one bot reply: a thumb up or down, and for a thumb down optionally what went wrong. One per person per reply.
 * The bot and its version are copied here when the rating is made, so a rating still counts for the version that was rated after the
 * bot changes. Numbers per bot read this table (modules/bot-quality).
 */
export const messageFeedback = zetta.table(
  "message_feedback",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    messageId: uuid("message_id")
      .notNull()
      .references(() => message.id, { onDelete: "cascade", onUpdate: "restrict" }),
    ownerUserId: owner(),
    botId: uuid("bot_id").references(() => bot.id, setNull),
    botVersion: integer("bot_version"),
    rating: text("rating", { enum: FEEDBACK_RATINGS }).notNull(),
    reason: text("reason").default("").notNull(),
    createdAt: created(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique("message_feedback_unique").on(t.messageId, t.ownerUserId),
    index("message_feedback_bot_idx").on(t.botId, t.createdAt),
    check("message_feedback_reason_len", sql`char_length(${t.reason}) <= ${FEEDBACK_REASON_MAX}`),
  ],
);

export const DRIVE_PROMPTS_PER_BOT = 10;
export const DRIVE_RUN_STATUSES = ["running", "done", "failed"] as const;
/** A paired run asks the same test twice: once as the bot is ("with"), once without its memory and its own skills ("without"). */
export const DRIVE_VARIANTS = ["with", "without"] as const;
/** Which answer of a pair the person preferred: the one with what the bot knows, the one without, or neither ("same"). */
export const DRIVE_CHOICES = ["with", "without", "same"] as const;
/** A question the owner wants to ask a bot again and again ("saved tests"): after changing its instructions, run them and compare. */
export const botDrivePrompt = zetta.table(
  "bot_drive_prompt",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, { onDelete: "cascade", onUpdate: "restrict" }),
    ownerUserId: owner(),
    title: text("title").notNull(),
    prompt: text("prompt").notNull(),
    position: integer("position").default(0).notNull(),
    createdAt: created(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("bot_drive_prompt_bot_idx").on(t.botId, t.position),
    check("bot_drive_prompt_title_len", sql`char_length(${t.title}) between 1 and 80`),
    check("bot_drive_prompt_prompt_len", sql`char_length(${t.prompt}) between 1 and 4000`),
  ],
);

/** One run of a saved test on one version of the bot. The chat it ran in is hidden from the person's lists and from search. */
export const botDriveRun = zetta.table(
  "bot_drive_run",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    promptId: uuid("prompt_id")
      .notNull()
      .references(() => botDrivePrompt.id, { onDelete: "cascade", onUpdate: "restrict" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, { onDelete: "cascade", onUpdate: "restrict" }),
    ownerUserId: owner(),
    botVersion: integer("bot_version").notNull(),
    conversationId: uuid("conversation_id").references(() => conversation.id, setNull),
    /** The bot's answer. Null while it runs, or when it failed. */
    messageId: uuid("message_id").references(() => message.id, setNull),
    status: text("status", { enum: DRIVE_RUN_STATUSES }).default("running").notNull(),
    /** Which side of a pair this run is. A run that is not part of a pair is "with": it ran as the bot is. */
    variant: text("variant", { enum: DRIVE_VARIANTS }).default("with").notNull(),
    /** Shared by the two runs of a pair; null for a run on its own. */
    pairId: uuid("pair_id"),
    /** The person's pick between the two answers of a pair, written on both runs; null until they choose. */
    chosen: text("chosen", { enum: DRIVE_CHOICES }),
    /** A closed, person-readable reason when the run failed (never provider text). */
    error: text("error").default("").notNull(),
    createdAt: created(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    index("bot_drive_run_prompt_idx").on(t.promptId, t.createdAt),
    index("bot_drive_run_conversation_idx").on(t.conversationId),
    index("bot_drive_run_pair_idx").on(t.pairId),
    check("bot_drive_run_pair_check", sql`(${t.variant} = 'with' or ${t.pairId} is not null)`),
  ],
);

/**
 * A message pinned to the top of its conversation (a chat, a thread's chat or a room). One pin per message; whoever can read the
 * conversation may pin. The pin goes with the message: deleting a message deletes its pin.
 */
export const messagePin = zetta.table(
  "message_pin",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversation.id, restrict),
    messageId: uuid("message_id")
      .notNull()
      .references(() => message.id, { onDelete: "cascade", onUpdate: "restrict" }),
    pinnedByUserId: text("pinned_by_user_id")
      .notNull()
      .references(() => user.id, restrict),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      name: "message_pin_message_id_workspace_fkey",
      columns: [t.messageId, t.workspaceId],
      foreignColumns: [message.id, message.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    unique("message_pin_message_unique").on(t.messageId),
    index("message_pin_conversation_idx").on(t.conversationId, t.createdAt),
    index("message_pin_pinned_by_user_id_idx").on(t.pinnedByUserId),
  ],
);

/**
 * A vote on a poll (`message.meta.poll`). The voter is a person or a bot, exactly one of the two. A voter has at most one row per
 * option; a single-choice poll keeps one row per voter, a multiple-choice poll one per chosen option. A vote goes with its message,
 * with the person's account and with the bot.
 */
export const pollVote = zetta.table(
  "poll_vote",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    messageId: uuid("message_id")
      .notNull()
      .references(() => message.id, { onDelete: "cascade", onUpdate: "restrict" }),
    /** The option's id inside `message.meta.poll.options`. */
    optionId: text("option_id").notNull(),
    voter: text("voter", { enum: ["user", "bot"] }).notNull(),
    voterUserId: text("voter_user_id").references(() => user.id, {
      onDelete: "cascade",
      onUpdate: "restrict",
    }),
    voterBotId: uuid("voter_bot_id").references(() => bot.id, {
      onDelete: "cascade",
      onUpdate: "restrict",
    }),
    createdAt: created(),
  },
  (t) => [
    foreignKey({
      name: "poll_vote_message_id_workspace_fkey",
      columns: [t.messageId, t.workspaceId],
      foreignColumns: [message.id, message.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    uniqueIndex("poll_vote_user_unique")
      .on(t.messageId, t.optionId, t.voterUserId)
      .where(sql`${t.voterUserId} is not null`),
    uniqueIndex("poll_vote_bot_unique")
      .on(t.messageId, t.optionId, t.voterBotId)
      .where(sql`${t.voterBotId} is not null`),
    index("poll_vote_voter_user_id_idx").on(t.voterUserId),
    index("poll_vote_voter_bot_id_idx").on(t.voterBotId),
    check(
      "poll_vote_voter_check",
      sql`(${t.voter} = 'user' and ${t.voterUserId} is not null and ${t.voterBotId} is null) or (${t.voter} = 'bot' and ${t.voterBotId} is not null and ${t.voterUserId} is null)`,
    ),
  ],
);

/** Attachments owned by one user; linked to a message when sent. Text (<=256KB) lives in `content`; images (<=10MB) live on disk under `path` (relative to the attachments root) and are never deleted. */
export const attachment = zetta.table(
  "attachment",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    conversationId: uuid("conversation_id").references(() => conversation.id, restrict),
    messageId: uuid("message_id").references(() => message.id, restrict),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    size: integer("size").notNull(),
    content: text("content").notNull().default(""),
    path: text("path"),
    createdAt: created(),
  },
  (t) => [
    index("attachment_conversation_id_idx").on(t.conversationId),
    index("attachment_message_id_idx").on(t.messageId),
    index("attachment_owner_idx").on(t.ownerUserId, t.conversationId),
  ],
);

/** Bot-proposed configuration changes. Nothing is applied until the owner approves the exact diff. */
export const PROPOSAL_DECIDERS = ["user", "auto", "rule"] as const;
export const APPROVAL_RULE_STATUSES = ["active", "revoked"] as const;

export const configProposal = zetta.table(
  "config_proposal",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    kind: text("kind", {
      enum: [
        "config",
        "create_bot",
        "create_routine",
        "create_workflow",
        "create_vm",
        "open_discussion",
        "discussion_brief",
        "start_loop",
        "team_goals",
        "bot_permission",
        "create_memory_item",
        "install_skills",
        "chief_action",
        "bot_action",
        // A plugin call that stopped for the person's answer (see PluginPause); approving or declining continues it.
        "tool_resume",
        "publish_app",
      ],
    })
      .default("config")
      .notNull(),
    botId: uuid("bot_id").references(() => bot.id, restrict),
    proposedByBotId: uuid("proposed_by_bot_id").references(() => bot.id, restrict),
    baseVersion: integer("base_version").notNull(),
    baseHash: text("base_hash").notNull().default(""),
    patch: jsonb("patch").notNull(),
    diff: jsonb("diff").notNull(),
    // "expired": nobody decided before `expiresAt`; the sweeper closes it like a rejection, and it can no longer be approved.
    status: text("status", { enum: ["pending", "approved", "rejected", "stale", "expired"] })
      .default("pending")
      .notNull(),
    createdAt: created(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** A card nobody decides stops waiting after this. Set by the database, so every place that creates a card gets the same deadline. */
    expiresAt: timestamp("expires_at", { withTimezone: true })
      .default(sql`now() + interval '24 hours'`)
      .notNull(),
    /** Who decided: the person, the end-of-turn auto-apply, or an "Always allow" rule they saved (`approval_rule`). Null before. */
    decidedBy: text("decided_by", { enum: PROPOSAL_DECIDERS }),
    /** Where the card was raised (a chat or a room), so Inbox can offer "Open in chat" without a second record. */
    resultLink: text("result_link"),
  },
  (t) => [
    index("config_proposal_pending_expiry_idx")
      .on(t.expiresAt)
      .where(sql`${t.status} = 'pending'`),
    index("config_proposal_proposed_by_bot_id_idx").on(t.proposedByBotId),
    index("config_proposal_bot_id_idx").on(t.botId),
    index("config_proposal_owner_idx").on(t.ownerUserId, t.status),
  ],
);

/**
 * "Always allow" on an approval card: the same kind of change by the same bot applies from then on without a card. Kept per person and
 * bot, listed and revoked on the bot's page. Never made for grants, outside skills, host code or computers (see chat/approval-rules.ts).
 */
export const approvalRule = zetta.table(
  "approval_rule",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    /** Null only for an `own_account` rule that covers every bot someone else owns (see chat/account-consent.ts). */
    botId: uuid("bot_id").references(() => bot.id, { onDelete: "cascade", onUpdate: "restrict" }),
    /** "Allow for this chat": the rule holds only in this conversation. Null: every chat of the bot. */
    conversationId: uuid("conversation_id").references(() => conversation.id, {
      onDelete: "cascade",
      onUpdate: "restrict",
    }),
    kind: text("kind").notNull(),
    /** Narrows a broad kind: the tool of a chief action, the call kinds of a held bot action. Empty for the other kinds. */
    actionKey: text("action_key").default("").notNull(),
    /** A short line saying what the rule allows, for the bot page. */
    label: text("label").default("").notNull(),
    status: text("status", { enum: APPROVAL_RULE_STATUSES }).default("active").notNull(),
    sourceProposalId: uuid("source_proposal_id"),
    createdAt: created(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    index("approval_rule_bot_idx").on(t.ownerUserId, t.botId, t.status),
    index("approval_rule_bot_id_idx").on(t.botId),
    // A rule with no bot covers every bot, which only an own_account rule (server: chat/account-consent.ts) may do.
    check("approval_rule_bot_check", sql`${t.botId} is not null or ${t.kind} = 'own_account'`),
  ],
);

/** One delegated bot answer inside a user turn (mention-based specialist dispatch) with its outcome. */
export const delegation = zetta.table(
  "delegation",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversation.id, restrict),
    parentMessageId: uuid("parent_message_id")
      .notNull()
      .references(() => message.id, restrict),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, restrict),
    status: text("status", { enum: ["running", "succeeded", "failed", "cancelled"] }).notNull(),
    resultMessageId: uuid("result_message_id").references(() => message.id, setNull),
    reasonCode: text("reason_code"),
    createdAt: created(),
  },
  (t) => [
    index("delegation_result_message_id_idx").on(t.resultMessageId),
    index("delegation_parent_message_id_idx").on(t.parentMessageId),
    index("delegation_bot_id_idx").on(t.botId),
    index("delegation_owner_user_id_idx").on(t.ownerUserId),
    index("delegation_conv_idx").on(t.conversationId, t.parentMessageId),
  ],
);

/** Per-bot decision routing with the builtin Laya model: the options map to bounded actions. */
export const decisionConfig = zetta.table(
  "decision_config",
  {
    workspaceId: inWorkspace(),
    botId: uuid("bot_id")
      .primaryKey()
      .references(() => bot.id, restrict),
    ownerUserId: owner(),
    enabled: boolean("enabled").default(false).notNull(),
    // laya = builtin local model (default, free). jev = Typesafe hosted API, only with the owner's own connection; the message text is sent to that provider.
    backend: text("backend", { enum: ["laya", "jev"] })
      .default("laya")
      .notNull(),
    question: text("question").notNull(),
    options: jsonb("options")
      .$type<
        {
          label: string;
          description: string;
          action: "respond" | "ask_user" | "delegate" | "stop";
          targetBotId?: string;
          reply?: string;
        }[]
      >()
      .notNull(),
    minConfidence: integer("min_confidence_pct").default(50).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("decision_config_owner_user_id_idx").on(t.ownerUserId)],
);

/** Which of the user's connections a bot uses for each required key. References only; secrets stay in the sealed connection store. */
export const botConnection = zetta.table(
  "bot_connection",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, restrict),
    ownerUserId: owner(),
    key: text("key").notNull(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connection.id, restrict),
    createdAt: created(),
  },
  (t) => [
    index("bot_connection_connection_id_idx").on(t.connectionId),
    index("bot_connection_owner_user_id_idx").on(t.ownerUserId),
    unique("bot_connection_unique").on(t.botId, t.ownerUserId, t.key),
  ],
);

/** "isolated": a browser Zetta starts with its own empty profile. "own": the person's running browser (local install only), reached on
 * its DevTools port on this machine; the bot works in a tab of its own and never quits the browser. */
export const BROWSER_PROFILE_KINDS = ["isolated", "own"] as const;
/** Isolated browser profiles per user: dedicated to one bot or explicitly shared among the same user's bots. */
export const browserProfile = zetta.table(
  "browser_profile",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    name: text("name").notNull(),
    mode: text("mode", { enum: ["dedicated", "shared"] })
      .default("shared")
      .notNull(),
    kind: text("kind", { enum: BROWSER_PROFILE_KINDS }).default("isolated").notNull(),
    /** "own": the DevTools port of the person's browser on 127.0.0.1. */
    cdpPort: integer("cdp_port"),
    botId: uuid("bot_id").references(() => bot.id, restrict),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    resetAt: timestamp("reset_at", { withTimezone: true }),
    createdAt: created(),
  },
  (t) => [
    index("browser_profile_bot_id_idx").on(t.botId),
    unique("browser_profile_unique").on(t.workspaceId, t.ownerUserId, t.name),
  ],
);

/** Persistent Linux desktops ("VMs"): one default per user, plus extras a bot proposed and the user approved. Home lives on volume `zetta-vm-<id>`. */
/** Where a computer runs: a container ("vm") or the desktop of the machine that runs the server ("local"). */
export const computerTargets = ["vm", "local", "cua"] as const;
/** The automation tool that drives it. */
/** `adb` drives an Android phone and is never picked: an android computer always uses it. */
export const computerDrivers = ["cua", "agent-desktop", "adb"] as const;
/** The system a container computer runs. Only what can run in a container is stored; Windows and macOS are offered in the list but not creatable. */
export const computerOsList = ["debian", "ubuntu", "android"] as const;
export const computerVm = zetta.table(
  "computer_vm",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    name: text("name").notNull(),
    kind: text("kind", { enum: ["default", "extra"] }).notNull(),
    target: text("target", { enum: computerTargets }).default("vm").notNull(),
    driver: text("driver", { enum: computerDrivers }).default("cua").notNull(),
    os: text("os", { enum: computerOsList }).default("debian").notNull(),
    createdByBotId: uuid("created_by_bot_id").references(() => bot.id, restrict),
    purpose: text("purpose"),
    status: text("status", { enum: ["stopped", "running", "failed", "deleted"] })
      .default("stopped")
      .notNull(),
    createdAt: created(),
    lastStartedAt: timestamp("last_started_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** The server instance running this row (see server_instance). Recovery leaves the rows of a live instance alone. */
    ownerInstance: uuid("owner_instance"),
    /** Target "cua": the https address of a machine that already runs cua-spacesd. The bearer token is a sealed `connection`, never a column. */
    endpoint: text("endpoint"),
    connectionId: uuid("connection_id").references(() => connection.id, restrict),
  },
  (t) => [
    check(
      "computer_vm_cua_check",
      sql`(${t.target} = 'cua') = (${t.endpoint} is not null and ${t.connectionId} is not null)`,
    ),
    index("computer_vm_connection_id_idx").on(t.connectionId),
    index("computer_vm_created_by_bot_id_idx").on(t.createdByBotId),
    index("computer_vm_owner_idx").on(t.ownerUserId, t.status),
    uniqueIndex("computer_vm_default_unique")
      .on(t.workspaceId, t.ownerUserId)
      .where(sql`${t.kind} = 'default' and ${t.status} <> 'deleted'`),
    // One computer per user on the server's own desktop: there is one screen and one set of signed-in apps.
    uniqueIndex("computer_vm_local_unique")
      .on(t.workspaceId, t.ownerUserId)
      .where(sql`${t.target} = 'local' and ${t.status} <> 'deleted'`),
  ],
);

export const machineKinds = ["ssh", "sftp", "ftp"] as const;
/** A remote machine a bot reaches through the server (never from the bot's own shell). The key, password or token is a sealed `connection`; this row holds no secret. */
export const machine = zetta.table(
  "machine",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    name: text("name").notNull(),
    kind: text("kind", { enum: machineKinds }).notNull(),
    host: text("host").notNull(),
    port: integer("port").notNull(),
    username: text("username").notNull(),
    /** ssh and sftp: the pinned host key, `<type> <base64>` as `ssh-keyscan` prints it. A different key later fails the call. */
    hostKey: text("host_key"),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => connection.id, restrict),
    createdAt: created(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    check("machine_port_check", sql`${t.port} between 1 and 65535`),
    check("machine_host_key_check", sql`${t.kind} = 'ftp' or ${t.hostKey} is not null`),
    index("machine_connection_id_idx").on(t.connectionId),
    uniqueIndex("machine_owner_name_unique")
      .on(t.workspaceId, t.ownerUserId, t.name)
      .where(sql`${t.deletedAt} is null`),
  ],
);

/** Which bots may use a machine. A machine nobody is listed for is used by no bot. A row goes when the machine or the bot does. */
export const machineBot = zetta.table(
  "machine_bot",
  {
    workspaceId: inWorkspace(),
    machineId: uuid("machine_id")
      .notNull()
      .references(() => machine.id, { onDelete: "cascade", onUpdate: "restrict" }),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, { onDelete: "cascade", onUpdate: "restrict" }),
    ownerUserId: owner(),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ columns: [t.machineId, t.botId] }),
    index("machine_bot_bot_id_idx").on(t.botId),
    index("machine_bot_owner_idx").on(t.ownerUserId),
  ],
);

/** Privacy-safe activity trail: closed reason codes, ids and counts only. No prompts, outputs, URLs, secrets or provider errors. */
export const auditEvent = zetta.table(
  "audit_event",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    kind: text("kind", {
      enum: [
        "harness_run",
        "tool_call",
        "approval",
        "browser_action",
        "routine_run",
        "workflow_run",
        "decision",
        "connection",
        // Background learning work (modules/learning): the daily lesson pass and the like. Its own kind, so it never counts as a bot's run.
        "learning_run",
        // A spoken call with a bot (modules/voice): one row when it starts and one when it ends. Ids and a closed reason only.
        "voice_call",
        // A server setting changed or reset in Studio (modules/settings): the key in `subject_id`, `set` or `reset` in `detail`. Never the value.
        "setting",
        // A workspace changed (modules/workspaces): a person's role, a shared Chief, the name. The person in `subject_id`, the change in
        // `detail` (`role:admin`, `chief:set`, `chief:removed`, `name`).
        "workspace",
        // An engine the server downloaded or was asked to (modules/engines): the engine in `detail`.
        "engine_install",
        // A service the server runs for everybody was installed or removed (modules/firecrawl): the service in `detail`.
        "service_install",
        // A workspace rule decided a bot action (modules/workspace-rules): `denied` refused it, `held` put it on a card. The rule in
        // `rule_id` and `rule_description`, the tool in `detail`. Also a rule added, changed or deleted (`ok`, `detail` rule:<op>).
        "workspace_rule",
        // An administrator exported the activity trail (modules/audit): the format in `detail`.
        "audit_export",
        // A review of a video or picture changed (modules/reviews): made, a version added, a note written, a decision. The step in `detail`.
        "review",
        // A client portal changed, or a person with a link acted in it (modules/portal): the step in `detail`, the link's label in `rule_description`.
        "portal",
        // A file or folder of the workspace drive changed (modules/drive): the step in `detail` (upload, folder, rename, move, delete, restore, share, purge, write).
        "drive",
      ],
    }).notNull(),
    outcome: text("outcome", {
      enum: [
        "ok",
        "failed",
        "denied",
        "cancelled",
        "timeout",
        "busy",
        "auth_required",
        "not_installed",
        // The run was stopped by a usage limit: the engine account's, or the workspace's runs of the month.
        "quota",
        // The action waits for a person's approval (a workspace rule asks first).
        "held",
        // The bot spent what its monthly budget allows, so the run was not started (modules/budget).
        "budget",
      ],
    }).notNull(),
    botId: uuid("bot_id"),
    subjectId: text("subject_id"),
    detail: text("detail"),
    // A harness run on an agent account (modules/engine-accounts): the account, and the person whose account it is when that is not
    // the person who asked (`owner_user_id`). Null for a run on the server's own sign-in, and for every other kind.
    accountId: uuid("account_id"),
    payerUserId: text("payer_user_id"),
    // A plugin `tool_call`: whose account at the app the call used. A person's id, or `team:<server id>` for the workspace's shared
    // account. Null for a plugin that has no account, and for every other kind.
    accountOwner: text("account_owner"),
    // Token counts of a harness run (all its processes added up). Null when the harness does not report them.
    inputTokens: integer("input_tokens"),
    cacheReadTokens: integer("cache_read_tokens"),
    cacheWriteTokens: integer("cache_write_tokens"),
    outputTokens: integer("output_tokens"),
    /**
     * What a harness run cost, in millionths of a US dollar, as the engine reported it (only Claude Code does). Null when the engine
     * reports none: a cost is never guessed. `cost_source` says which it is. On a subscription account the number is notional.
     */
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }),
    costSource: text("cost_source", { enum: ["reported", "estimated", "unknown"] }),
    /** How long a harness run took, in milliseconds (reply start to the audit row). Null for other kinds and for rows from before this column. */
    durationMs: integer("duration_ms"),
    // A workspace rule refused the action or asked first (modules/workspace-rules): the rule, and its description as it read then (an
    // administrator's sentence, never a prompt). No foreign key: the row outlives a deleted rule.
    ruleId: uuid("rule_id"),
    ruleDescription: text("rule_description"),
    createdAt: created(),
  },
  (t) => [
    index("audit_owner_idx").on(t.ownerUserId, t.createdAt),
    // The seal and the export read a whole day of the workspace, whoever the owners are (modules/audit).
    index("audit_workspace_created_idx").on(t.workspaceId, t.createdAt),
    // The last harness run of each bot (bot status): without it the query reads the owner's whole audit history.
    index("audit_harness_run_last_idx")
      .on(t.ownerUserId, t.botId, t.createdAt.desc())
      .where(sql`${t.kind} = 'harness_run'`),
  ],
);

export const AUDIT_KEY_STATUSES = ["active", "retired"] as const;

/**
 * One sealed UTC day of a workspace's `audit_event` rows (apps/server/src/modules/audit, packages/core/src/audit-seal.ts): the hash of
 * the day's events chained to the seal before it, and its Ed25519 signature. A pack of events and seals is checked offline with
 * `zetta audit verify`. `period_end` is exclusive. Append only: nothing here is updated, except that retention marks the day whose
 * events it removed.
 */
export const auditSeal = zetta.table(
  "audit_seal",
  {
    workspaceId: inWorkspace(),
    seq: integer("seq").notNull(),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    firstEventId: uuid("first_event_id"),
    lastEventId: uuid("last_event_id"),
    eventCount: integer("event_count").notNull(),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
    signature: text("signature").notNull(),
    keyId: uuid("key_id")
      .notNull()
      .references(() => auditSigningKey.id, restrict),
    /** Set when retention removed this day's events. The chain and the signature still verify; the events cannot be recomputed. */
    eventsPrunedAt: timestamp("events_pruned_at", { withTimezone: true }),
    createdAt: created(),
  },
  (t) => [
    primaryKey({ name: "audit_seal_pkey", columns: [t.workspaceId, t.seq] }),
    index("audit_seal_period_idx").on(t.workspaceId, t.periodEnd),
    index("audit_seal_key_id_idx").on(t.keyId),
    check("audit_seal_seq_check", sql`${t.seq} >= 1`),
    check("audit_seal_period_check", sql`${t.periodEnd} > ${t.periodStart}`),
    check("audit_seal_count_check", sql`${t.eventCount} >= 0`),
  ],
);

/**
 * The key the installation signs seals with. One row is `active`; a retired key stays so old seals keep verifying. The private half is
 * sealed under a key derived from `ZETTA_CONNECTION_KEY` and never leaves the audit module. Shared by every workspace, so it carries no
 * row rule.
 */
export const auditSigningKey = zetta.table(
  "audit_signing_key",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    status: text("status", { enum: AUDIT_KEY_STATUSES }).default("active").notNull(),
    publicKey: text("public_key").notNull(),
    sealedPrivateKey: text("sealed_private_key").notNull(),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex("audit_signing_key_one_active_idx")
      .on(t.status)
      .where(sql`${t.status} = 'active'`),
    check("audit_signing_key_status_check", sql`${t.status} in ('active', 'retired')`),
  ],
);

/** User-owned MCP servers (http, or allowlisted local stdio commands). Secrets never live here: an optional connection id references the sealed store. */
export const mcpServer = zetta.table(
  "mcp_server",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    name: text("name").notNull(),
    transport: text("transport", { enum: ["http", "stdio"] }).notNull(),
    url: text("url"),
    command: text("command"),
    args: jsonb("args").$type<string[]>().default([]).notNull(),
    connectionId: uuid("connection_id").references(() => connection.id, setNull),
    /**
     * Whose configuration this is. `private`: only its owner uses it. `team`: the workspace's own configuration, created and edited by
     * the administrator and used with every tool by all members' bots (its secret stays sealed under the owner).
     */
    sharing: text("sharing", { enum: ["private", "team"] })
      .default("private")
      .notNull(),
    /** Tool catalogue seen at the last listing (remote MCP servers only; native plugins read theirs from the registry). */
    tools: jsonb("tools").$type<{ name: string; description: string }[]>().default([]).notNull(),
    createdAt: created(),
  },
  (t) => [
    index("mcp_server_connection_id_idx").on(t.connectionId),
    // A user may hold a private and a team configuration of the same plugin; the workspace has one team configuration per plugin.
    unique("mcp_server_owner_name").on(t.workspaceId, t.ownerUserId, t.name, t.sharing),
    uniqueIndex("mcp_server_team_name")
      .on(t.workspaceId, t.name)
      .where(sql`${t.sharing} = 'team'`),
  ],
);

export const ACCOUNT_USES = ["owner", "each_person", "team"] as const;

/** Which of a user's MCP servers a bot may use (per user: sharing a bot shares a server only when its owner says so in `accountUse`). */
export const botIntegration = zetta.table(
  "bot_integration",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, restrict),
    ownerUserId: owner(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => mcpServer.id, restrict),
    /** `all`: every tool of the server. `selected`: only the names in `allowedTools`. */
    toolsMode: text("tools_mode", { enum: ["all", "selected"] })
      .default("all")
      .notNull(),
    allowedTools: jsonb("allowed_tools").$type<string[]>().default([]).notNull(),
    /**
     * Whose account the bot uses for this plugin when someone other than its owner talks to it. Read only from the rows of the bot's
     * owner (see integrations/account-use.ts). `each_person`: the person talking uses their own connected account, never the owner's.
     * `owner`: the owner's account, for everyone. `team`: the workspace's shared account.
     */
    accountUse: text("account_use", { enum: ACCOUNT_USES }).default("each_person").notNull(),
    createdAt: created(),
  },
  (t) => [
    index("bot_integration_owner_user_id_idx").on(t.ownerUserId),
    index("bot_integration_server_id_idx").on(t.serverId),
    unique("bot_integration_unique").on(t.botId, t.ownerUserId, t.serverId),
  ],
);

/** Public web/RSS sources a user follows for briefings (read through the SSRF-guarded fetcher or the isolated browser). */
export const source = zetta.table(
  "source",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: owner(),
    kind: text("kind", { enum: ["rss", "web", "email", "x"] }).notNull(),
    url: text("url").notNull(),
    label: text("label").notNull(),
    // email/x: the owner's sealed connection that authenticates the read, plus non-secret settings (host, mailbox, query...).
    connectionId: uuid("connection_id").references(() => connection.id, setNull),
    config: jsonb("config").$type<Record<string, string | number>>(),
    lastFetchedAt: timestamp("last_fetched_at", { withTimezone: true }),
    lastStatus: text("last_status", { enum: ["ok", "failed", "blocked"] }),
    createdAt: created(),
  },
  (t) => [
    index("source_connection_id_idx").on(t.connectionId),
    unique("source_owner_url").on(t.workspaceId, t.ownerUserId, t.url),
  ],
);
