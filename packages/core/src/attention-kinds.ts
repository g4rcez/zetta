/**
 * What an attention card is about. The server stamps a kind on every card when it raises it, and the web app reads the same table to
 * decide where a card goes: a "decision" waits for you in Inbox, an "fyi" only shows up in Activity > Updates.
 *
 * Only erasable syntax here (no enums, no namespaces): the database schema, the server and the web app all import this file.
 */

export const DECISION_KINDS = [
  /** Legacy `proposal:<id>` cards. The Inbox queue reads proposals from `config_proposal`, so these rows are ignored and drain out. */
  "proposal",
  "task_ask",
  "task_follow",
  "loop_paused",
  "room_stuck",
  "room_failed",
  "room_interrupted",
  "permission_request",
  "routine_failed",
  "routine_blocked",
  "routine_interrupted",
  "trigger_failing",
  "workflow_failed",
  "workflow_interrupted",
  "sign_in",
  "connection_lost",
  "inbound_stopped",
  "inbound_unanswered",
  "inbound_rate",
  "memory_suggestion",
  "bot_ask",
  // Work cards (work-suggestions.ts): a task needs somebody. Their buttons are options, read with the card.
  "work_stuck",
  "work_blocked",
  "work_drift",
  "work_checkin",
  "work_nudge",
  /** A newer version of Zetta is published (modules/updates). Raised for the administrator only, one at a time. */
  "update_available",
  /** A member asked for an engine the server does not have (modules/engines). Raised for the person who runs the server. */
  "engine_install",
  /** A member asked for a service the server does not run yet (modules/firecrawl). Raised for the person who runs the server. */
  "service_install",
  /**
   * A request waits for the person at their own computer (the Zetta desktop app), and the app let their other devices answer it
   * (modules/devices/owner-channel.ts). Gone by itself once the computer answers it, refuses it by timeout or drops the connection.
   */
  "device_approval",
  /**
   * A run nobody was watching reached its step ceiling or its spending limit and was paused (server: modules/chat/run-pause.ts).
   * The subject is the paused reply. Keep going carries on from where it stopped; Stop here makes the bot answer from what it has.
   */
  "run_paused",
  /**
   * A bot tried twice to send or save something with a link, an address, an identifier, a quote or an amount that is in nothing it read
   * (server: modules/chat/send-check.ts). The card shows what it tried and which items had no source. Send anyway runs it as written.
   */
  "send_held",
  /**
   * A bot raised several everyday items in a row that got no answer or were marked Not useful, so it stopped raising everyday items for this
   * person (server: modules/brief/raising.ts). The subject is the bot. Turn back on lets it raise them again.
   */
  "raising_paused",
  /**
   * A video or picture waits for the person's review (server: modules/reviews). The subject is the review. Approve closes it as it is;
   * Ask for changes sends the notes to whoever made it and waits for the next version.
   */
  "review",
  /**
   * A bot spent its monthly budget and is paused until the next month (server: modules/budget). The subject is the bot. Raise it adds
   * half again to the limit; Keep paused leaves it.
   */
  "budget_reached",
] as const;

export const FYI_KINDS = [
  "background_done",
  "background_failed",
  "memory_updated",
  "memory_stale",
  "turn_slow",
  "room_idle",
  "room_withheld",
  "hook_invalid",
  "agenda_reminder",
  /** The person a manager wrote to about a task answered. */
  "work_reply",
  /** The company chart puts someone under this person, and their task stopped: read-only, the owner of the task decides. */
  "work_heads_up",
  /** A bot has used the share of its monthly budget the owner chose to be warned at (modules/budget). The subject is the bot. */
  "budget_warning",
  /** A client with a portal link approved a review or asked for changes (modules/portal). The subject is the review. */
  "portal_decision",
  /** The engine this person asked for is now installed (modules/engines). */
  "engine_ready",
  /** The service this person asked for is now running (modules/firecrawl). */
  "service_ready",
  "manual",
  "other",
] as const;

export const ATTENTION_KINDS = [...DECISION_KINDS, ...FYI_KINDS] as const;

export type DecisionKind = (typeof DECISION_KINDS)[number];
export type FyiKind = (typeof FYI_KINDS)[number];
export type AttentionKind = (typeof ATTENTION_KINDS)[number];

export const ATTENTION_CATEGORIES = ["decision", "fyi"] as const;
export type AttentionCategory = (typeof ATTENTION_CATEGORIES)[number];

/** Kinds that go in the Inbox queue. Proposals are read from their own table, so the legacy `proposal` cards stay out. */
export const QUEUE_KINDS: readonly DecisionKind[] = DECISION_KINDS.filter((k) => k !== "proposal");

const decisionSet: ReadonlySet<string> = new Set(DECISION_KINDS);

export const isAttentionKind = (v: unknown): v is AttentionKind =>
  typeof v === "string" && (ATTENTION_KINDS as readonly string[]).includes(v);

export const isDecisionKind = (kind: string): kind is DecisionKind => decisionSet.has(kind);

/** Category is derived from the kind and never stored, so the two can not drift apart. */
export const categoryOf = (kind: AttentionKind): AttentionCategory =>
  isDecisionKind(kind) ? "decision" : "fyi";

/**
 * How soon a card needs the person. `now`: a decision or a risk that cannot wait; the person is alerted at once and it goes to the top.
 * `today`: it waits for the next brief of the Chief (modules/brief) and raises no alert of its own.
 */
export const URGENCIES = ["now", "today"] as const;
export type Urgency = (typeof URGENCIES)[number];
export const isUrgency = (v: unknown): v is Urgency =>
  typeof v === "string" && (URGENCIES as readonly string[]).includes(v);

/**
 * The kinds that are `now` unless whoever raises the card says otherwise: approvals, a run or a send held for the person, and failures
 * (something that ran and broke, a connection or a channel that stopped). Everything else is `today`. A restart interrupts many runs at
 * once, so the `_interrupted` kinds wait for the brief.
 */
const NOW_KINDS: ReadonlySet<AttentionKind> = new Set<AttentionKind>([
  "proposal",
  // A paused bot is a bot that stopped doing its work: the owner is told at once.
  "budget_reached",
  "permission_request",
  "device_approval",
  "run_paused",
  "send_held",
  "sign_in",
  "room_failed",
  "routine_failed",
  "routine_blocked",
  "trigger_failing",
  "workflow_failed",
  "connection_lost",
  "inbound_stopped",
  "background_failed",
  "agenda_reminder",
]);
export const urgencyOf = (kind: AttentionKind): Urgency => (NOW_KINDS.has(kind) ? "now" : "today");

/** What the person said about a card a bot raised: worth raising, or not. */
export const ATTENTION_MARKS = ["useful", "not_useful"] as const;
export type AttentionMark = (typeof ATTENTION_MARKS)[number];

/** Which cards raise a desktop notification: the `now` ones. A card raised with its own urgency follows that, not its kind. */
export type NotifyMode = "native" | "none";
export const notifyOf = (kind: AttentionKind, urgency: Urgency = urgencyOf(kind)): NotifyMode =>
  urgency === "now" ? "native" : "none";

/** What the person can do with a decision card without leaving Inbox. */
export const ACT_ACTIONS = [
  "done",
  "resume",
  "nudge",
  "answer",
  "run_again",
  "turn_on",
  "reconnect",
  "accept",
  "open_chat",
  /** A work card: the person picks one of the card's options (see work-suggestions.ts). */
  "choose",
  /** Download an engine the server does not have. */
  "install",
] as const;
export type ActAction = (typeof ACT_ACTIONS)[number];

export const DENY_ACTIONS = [
  "wont_do",
  "stop",
  "cancel",
  "deny",
  "pause",
  "leave_off",
  "reject",
  "dismiss",
  /** A work card: nothing is done and the card comes back tomorrow, or when the task changes. */
  "not_now",
  /** A review card: ask for changes instead of approving. */
  "changes",
] as const;
export type DenyAction = (typeof DENY_ACTIONS)[number];

/** `none`: one click. `text`: the person must type something. `optional_text`: a reply may be typed. `proposal`: the card is a pending approval. */
export type ActInput = "none" | "text" | "optional_text" | "proposal";

export type DecisionActions = {
  act: ActAction;
  actLabel: string;
  deny: DenyAction;
  denyLabel: string;
  input: ActInput;
};

const a = (
  act: ActAction,
  actLabel: string,
  deny: DenyAction,
  denyLabel: string,
  input: ActInput = "none",
): DecisionActions => ({ act, actLabel, deny, denyLabel, input });

export const ACTIONS: Record<DecisionKind, DecisionActions> = {
  proposal: a("accept", "Approve", "reject", "Deny", "proposal"),
  task_ask: a("done", "Done", "wont_do", "Won't do", "optional_text"),
  task_follow: a("resume", "Keep following", "stop", "Stop following"),
  loop_paused: a("resume", "Resume", "stop", "Stop loop", "optional_text"),
  room_stuck: a("nudge", "Nudge", "cancel", "Cancel room", "text"),
  room_failed: a("nudge", "Nudge", "cancel", "Cancel room", "text"),
  room_interrupted: a("resume", "Resume", "cancel", "Cancel room"),
  permission_request: a("answer", "Answer", "deny", "Deny", "text"),
  routine_failed: a("run_again", "Run again", "pause", "Pause routine"),
  routine_blocked: a("turn_on", "Turn back on", "leave_off", "Leave paused"),
  routine_interrupted: a("run_again", "Run again", "dismiss", "Dismiss"),
  trigger_failing: a("turn_on", "Turn trigger on", "leave_off", "Leave off"),
  workflow_failed: a("run_again", "Run again", "dismiss", "Dismiss"),
  workflow_interrupted: a("run_again", "Run again", "dismiss", "Dismiss"),
  sign_in: a("open_chat", "Open the browser", "dismiss", "Dismiss"),
  connection_lost: a("reconnect", "Check again", "dismiss", "Dismiss"),
  inbound_stopped: a("turn_on", "Turn on again", "leave_off", "Leave off"),
  inbound_unanswered: a("open_chat", "Open chat", "dismiss", "Dismiss"),
  inbound_rate: a("open_chat", "Open chat", "dismiss", "Dismiss"),
  memory_suggestion: a("accept", "Accept", "reject", "Reject"),
  bot_ask: a("open_chat", "Open chat", "dismiss", "Dismiss"),
  work_stuck: a("choose", "Choose", "not_now", "Not now", "optional_text"),
  work_blocked: a("choose", "Choose", "not_now", "Not now", "optional_text"),
  work_drift: a("choose", "Choose", "not_now", "Not now", "optional_text"),
  work_checkin: a("choose", "Choose", "not_now", "Not now", "optional_text"),
  work_nudge: a("choose", "Choose", "not_now", "Not now", "optional_text"),
  // "See the update" opens the Update page (the card's link); nothing is run here.
  update_available: a("open_chat", "See the update", "dismiss", "Dismiss"),
  engine_install: a("install", "Install", "dismiss", "Dismiss"),
  service_install: a("install", "Install", "dismiss", "Dismiss"),
  // "Always" is not offered here: it changes what runs without asking, and stays a choice made at the computer.
  device_approval: a("accept", "Allow once", "deny", "Deny"),
  run_paused: a("resume", "Keep going", "stop", "Stop here"),
  send_held: a("accept", "Send anyway", "dismiss", "Drop it"),
  raising_paused: a("turn_on", "Turn back on", "leave_off", "Leave paused"),
  review: a("accept", "Approve", "changes", "Ask for changes"),
  budget_reached: a("accept", "Raise the limit by half", "dismiss", "Keep paused"),
};
