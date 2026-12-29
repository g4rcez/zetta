import type { ActionKind } from "@zetta/core/action-kinds";
import {
  NEVER_REMEMBERED_CALLS,
  NEVER_REMEMBERED_TOOLS,
} from "@zetta/core/approval-never-remembered";
import { PAGE_LIMIT_MAX, type Page } from "@zetta/core/page";
import type { MessagePreview } from "./preview";
import type { SummaryMode } from "@zetta/core/chat-memory";
import { uuidv7 } from "@zetta/core/uuid";
import { t } from "@/i18n";
import { serverOrigin } from "@/lib/server-origin";
import { callPage, fetchAllPages } from "@/lib/page";
import { createSealedSend, type PublishedTransportKey } from "./sealed-send";

export type BotAvatarValue =
  | { kind: "preset"; preset: string; colors: string[] }
  | { kind: "image"; src: string };
export type Bot = {
  avatar?: BotAvatarValue | null;
  id: string;
  kind: "chief" | "specialist";
  name: string;
  /** Friendly-url id, unique and fixed at creation; names the bot's database. */ slug?: string;
  description: string;
  /** One short line saying what the bot is for (60 characters at most). Empty: use `botRole(bot)` from @zetta/core/bot-role for the label. */
  role?: string;
  visibility: "private" | "people" | "team";
  canEdit: boolean;
  /** The owner, or an administrator for a bot that is not private, may change who the bot is shared with (`BotSharingPanel`). */
  canShare?: boolean;
  version: number;
  folderId?: string | null;
  onboarded: boolean;
  harness: string;
  model: string | null;
  /** Harness a turn moves to when the main one hits its limit or cannot sign in. Missing on the public card of a bot you do not own. */
  fallbackHarness?: string | null;
  fallbackModel?: string | null;
  personality: string;
  instructions: string;
  /** Tone of voice. Missing on the public card of a bot you do not own. */
  outputStyle?: OutputStyleKey;
  outputStyleId?: string | null;
  computerMode?: ComputerMode;
  autoLearn?: AutoLearn;
  /** Bytes of the chat a turn reads back; null or missing is the default (24,000). */
  contextBytes?: number | null;
  /** Chat memory (see @zetta/core/chat-memory): who writes the summary, how long it is, when it refreshes, how many hits the search gives. */
  summaryMode?: SummaryMode;
  summaryMaxChars?: number | null;
  summaryGapBytes?: number | null;
  chatSearchLimit?: number | null;
  /** The speech provider's own voice for this bot, and the language it speaks; null or missing uses the installation's. Kept on the server. */
  voice?: string | null;
  voiceLanguage?: string | null;
  codeAccess?: boolean;
  commitIdentity?: CommitIdentity;
  commitEmail?: string | null;
  requiredConnections?: RequiredConnection[];
  /** Set when the bot was imported from outside. Only the owner's own list carries it. */
  origin?: BotOrigin | null;
  /** The list comes oldest first by it. */
  createdAt?: string;
};
/** `GET /api/bots/summary`: every bot the person can use, and the ones a search finds. */
export type BotCounts = { total: number; matching: number };
/** Where an imported bot came from, and the outside apps it was built to use (matched to a Zetta plugin when one exists). */
export type BotOrigin = {
  source: "grok_marketplace";
  url: string;
  slug: string;
  creator: string;
  handle: string | null;
  importedAt: string;
  integrations: { name: string; description: string; pluginId: string | null }[];
};
/** A built-in key, or `custom` together with `outputStyleId`. A patch sends both or neither. */
export type OutputStyleKey =
  | "default"
  | "proactive"
  | "concise"
  | "explanatory"
  | "learning"
  | "custom";
/** Who a code bot's commits are signed as: the server's git config, the bot's own address, the owner's account, or `commitEmail`. */
export type CommitIdentity = "git-config" | "bot" | "account" | "custom";
export type ComputerMode = "off" | "browser" | "desktop";
export type BotStatus = "available" | "working" | "planning" | "pending" | "error" | "offline";
/** The open task a bot is on (its furthest-along one). `stepsTotal` is 0 for a task without steps. */
export type BotTask = {
  id: string;
  title: string;
  status: string;
  stepsDone: number;
  stepsTotal: number;
};
export type BotStatusEntry = {
  botId: string;
  status: BotStatus;
  reason: string;
  /** Null when the bot has no open task of its own. */
  task: BotTask | null;
  /** Open (not done) tasks of this bot, steps not counted. */
  openTasks: number;
  /** The bot's engine is not signed in for this person, and who can mend it. Null while it is. */
  signIn?: SignInNeed | null;
};
/** `connect`: the person signs in. `choose_account`: the bot names an account that stopped working. `choose_key`: the provider refused the key chosen for this bot. `owner`: only its owner can. `computer`: on the computer the bot runs on. */
export type SignInNeed = {
  engine: string;
  fix: "connect" | "choose_account" | "choose_key" | "owner" | "computer";
};
/** `compatible`: a model on the person's own server (listed in Accounts, created by its own form: it is not in `PROVIDERS` below). */
export type Provider =
  | "anthropic"
  | "openai"
  | "google"
  | "openrouter"
  | "deepseek"
  | "github"
  | "compatible";
export const PROVIDERS: readonly Provider[] = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "deepseek",
  "github",
];
export type RequiredConnection = { key: string; provider: Provider };
export type BotPatch = Partial<{
  avatar: BotAvatarValue | null;
  name: string;
  description: string;
  role: string;
  harness: string;
  model: string | null;
  fallbackHarness: string | null;
  fallbackModel: string | null;
  personality: string;
  instructions: string;
  outputStyle: OutputStyleKey;
  outputStyleId: string | null;
  computerMode: ComputerMode;
  autoLearn?: AutoLearn;
  contextBytes: number | null;
  summaryMode: SummaryMode;
  summaryMaxChars: number | null;
  summaryGapBytes: number | null;
  chatSearchLimit: number | null;
  voice: string | null;
  voiceLanguage: string | null;
  codeAccess: boolean;
  commitIdentity: CommitIdentity;
  commitEmail: string | null;
  requiredConnections: RequiredConnection[];
}>;
export type Conversation = {
  id: string;
  botId: string;
  title: string;
  updatedAt: string;
  pinned?: boolean;
  favorite?: boolean;
  archived?: boolean;
  kind?: "chat" | "discussion" | "inbound";
  /** The last message, on list and by-id answers; null while nobody wrote. */
  preview?: MessagePreview | null;
  createdAt?: string;
  /** By-id answers only: whether the person's own chat list holds it (a routine's or an archived chat is `unlisted`). */
  listing?: "listed" | "unlisted";
};
/** What the server reads from every chat of one bot, which no page of the list can say (`GET /api/conversations/bots`). */
export type BotChats = {
  /** The latest write of any of its chats: the sidebar orders the bots by it. */
  activeAt: string;
  /** Its first chat in list order. */
  latest: Conversation;
  /** Its first chat in list order that ends in a question nobody answered. */
  asking?: Conversation | undefined;
  /** Its chat of kind `chat` written last. */
  newest?: Conversation | undefined;
};
/** By bot id; a bot with no listed chat has no entry. */
export type BotChatMap = Record<string, BotChats>;
export type Folder = { id: string; name: string; parentId?: string | null };
export type ProposalKind =
  | "config"
  | "create_bot"
  | "create_routine"
  | "create_workflow"
  | "create_vm"
  | "open_discussion"
  | "discussion_brief"
  | "start_loop"
  | "team_goals"
  | "bot_permission"
  | "create_memory_item"
  | "install_skills"
  /** A change to the user's setup that the chief asked for (routines, teams, bots, styles...). `patch.title` says what. */
  | "chief_action"
  /** Changes a bot asked for after it read outside content (task moves, Agenda, team setup); `diff` lists them. */
  | "bot_action"
  /** A tool call that stopped for the person (an approval or a form); `patch.pause` says what. See tool-card.tsx. */
  | "tool_resume"
  /** A bot-made app whose backend would run on the server host: nothing has run until the person approves. See app-author.ts. */
  | "publish_app";
/** Autolearn: the bot saves what it learned as its own skill (auto), asks first (suggest), or not at all (off). */
export type AutoLearn = "off" | "suggest" | "auto";
export type ApprovalRule = {
  id: string;
  /** Set for "Allow in this chat": the rule holds only there. */
  conversationId?: string | null;
  kind: string;
  actionKey: string;
  label: string;
  createdAt: string;
};
/** Cards that can be answered with "Always allow for this bot" (the server keeps the same list in chat/approval-rules.ts). */
export const REMEMBERABLE: readonly ProposalKind[] = [
  "config",
  "create_bot",
  "create_routine",
  "create_workflow",
  "open_discussion",
  "start_loop",
  "team_goals",
  "create_memory_item",
  "chief_action",
  "bot_action",
];
/** Chief tools whose cards are never remembered: the one list in `@zetta/core`, which the server uses too. */
export { NEVER_REMEMBERED_TOOLS };
/** The key the server narrows a chief card by (chat/approval-rules.ts `actionKeyOf`). */
const chiefKeyOf = (patch: Record<string, unknown> | undefined) =>
  patch?.tool === "team" && (patch.op === "add_people" || patch.op === "remove_people")
    ? "team:people"
    : String(patch?.tool ?? "");
export type Proposal = {
  id: string;
  /** The bot the change is about. */
  botId: string | null;
  /** The bot that asked; the card shows it. Absent on old rows: then the card is the target bot's. */
  proposedByBotId?: string | null;
  kind?: ProposalKind;
  diff: { field: string; from: unknown; to: unknown }[];
  patch?: Record<string, unknown>;
  /** When nobody has decided by then, the server closes the card. */
  expiresAt?: string;
  /** `hold`: the card widens what a bot may do, so Approve is a press-and-hold. Absent on old servers: a click. */
  confirm?: "hold" | "click";
  /** The asking bot belongs to this person, not to the one answering: such a card is answered each time. */
  sharedFrom?: string;
  /** The kinds of action the card has (`@zetta/core/action-kinds`): the card says them in words. Absent or empty: none. */
  actionKinds?: ActionKind[];
  /** What the server will take as an answer. `once`: allow this time or deny. Absent on old servers: the rules below decide alone. */
  answers?: "once" | "remember";
  /** The kinds the workspace set to ask every time: the reason `answers` is `once`, when there is one. */
  askEveryTime?: ActionKind[];
};
/** A held bot action that runs a saved script is never remembered (the server keeps the same rule in chat/approval-rules.ts). */
const runsSavedScript = (p: Pick<Proposal, "kind" | "patch">): boolean =>
  p.kind === "bot_action" &&
  Array.isArray(p.patch?.calls) &&
  p.patch.calls.some(
    (c: { kind?: string; args?: { action?: string } } | null) =>
      c?.kind === "playground" && c.args?.action === "run",
  );
/**
 * Whether a card offers "Always allow" and "Allow in this chat": its kind may be remembered, a chief tool must not be on the never list,
 * the bot must be the person's own, and the server must not have said the answer is for this time only (the workspace asks every time
 * for one of the card's kinds of action).
 */
export const canRememberProposal = (
  p: Pick<Proposal, "kind" | "patch" | "sharedFrom" | "answers">,
): boolean =>
  p.answers !== "once" &&
  !p.sharedFrom &&
  !!p.kind &&
  REMEMBERABLE.includes(p.kind) &&
  !runsSavedScript(p) &&
  !(
    p.kind === "bot_action" &&
    Array.isArray(p.patch?.calls) &&
    p.patch.calls.some((c: { kind?: string } | null) => NEVER_REMEMBERED_CALLS.has(c?.kind ?? ""))
  ) &&
  !(p.kind === "chief_action" && NEVER_REMEMBERED_TOOLS.has(chiefKeyOf(p.patch)));
/** Where a list of approvals is asked for: a chat, a room, or a chat that has no conversation yet. */
export type ProposalPlace = { chatId?: string; roomId?: string; newChat?: boolean };
export type DecisionResult = {
  status: "approved" | "rejected" | "stale";
  /** A line for the person when the change worked only in part (for example a routine that stays paused). */
  note?: string;
  /** Only for a proposal to save a memory item: the item it saved, so the page can link to it. */
  memory?: { slug: string; title: string; created: boolean };
  /** Only for a proposal to install skills: what was installed and where. */
  skills?: {
    installed: string[];
    /** Skills that were already installed and were given to more bots. */
    attached: string[];
    failed: { path: string; code: string }[];
    attachError: string | null;
    bots: number;
    skippedBots: number;
  };
};
export type Hook = {
  id: string;
  kind: "add_context" | "redact" | "stop" | "background";
  pattern: string;
  value: string;
  enabled?: boolean;
  position?: number;
};
export type HookDryRun = {
  text: string;
  stopped: boolean;
  stopMessage?: string | null;
  addedContext: string[];
  backgroundTasks: number;
  skippedInvalid: number;
};
export type Attachment = { id: string; name: string; size: number; mimeType?: string };
export const isImage = (a: { mimeType?: string | undefined }) => !!a.mimeType?.startsWith("image/");
export type Reaction = { emoji: string; count: number; mine: boolean };
export type Receipt = {
  kind:
    /** Notes saved in older answers. */
    | "note"
    | "proposal"
    | "computer"
    | "agenda"
    | "task"
    | "discussion"
    | "artifact"
    | "playground"
    | "app"
    | "memory"
    | "bot"
    | "team"
    | "skill";
  id: string;
  text: string;
  created?: boolean;
  avatar?: BotAvatarValue | null;
  /** A task the chief handed to a member of a team room: who has it and how it is done. */
  assignee?: { botId: string; name: string };
  doneWhen?: string;
  /** Memory receipts: the version this write made (Undo restores the one before, or archives a new item). */
  version?: number;
  /** Skill receipts from autolearn: the bot created or revised one of its own skills, or suggests one (`id` is then the review). */
  learn?: "created" | "revised" | "suggested";
};
/** The checklist a bot announced with zetta:plan; each update carries the whole list. */
export type PlanStep = { id: string; title: string; status: "pending" | "active" | "done" };
/** A poll, kept on its message: what is asked, how many options a voter may pick, and whether it still takes votes. */
export type PollView = {
  question: string;
  mode: "single" | "multiple";
  status: "open" | "closed";
  options: { id: string; label: string }[];
  closedAt?: string;
};
/** What each option has so far: how many picked it, whether the viewer did, and which bots did. */
export type PollVotes = Record<string, { count: number; mine: boolean; botIds: string[] }>;

export type MessageMeta = {
  /** Why the reply failed (a harness error code). */
  error?: string;
  /** With `error`, when an engine failed: which one. */
  engine?: string;
  /** With `engine`: its own error code (`ENOENT`, `401 authentication_error`) and a line of what it said, with nothing private in it. */
  reason?: { code: string; text?: string };
  /** `notice`: the text is the server's own sentence about the failure, not the bot's words. The page says it in the person's language. */
  body?: "notice";
  /** With `error: "quota"`: the window that ran out and when it starts over, when the engine said. */
  limit?: { window?: string; resetsAt?: string };
  poll?: PollView;
  used?: {
    notes?: string[];
    instructions?: string[];
    items?: string[];
    /** Company documents the bot was shown, in citation order. */ docs?: {
      docId: string;
      chunkId: string;
    }[];
  };
  receipts?: Receipt[];
  /** A phone call a bot placed, reported by the server: how it went and the chat that holds its words. */
  phone?: {
    callId: string;
    outgoing?: boolean;
    outcome?: "done" | "declined" | "no_answer" | "voicemail" | "failed";
    seconds?: number;
    conversationId?: string | null;
  };
  plan?: PlanStep[];
  /** A message sent while a bot worked, read by that bot at its next step (`replyId` is the reply that used it) instead of getting its own answer. */
  steer?: { replyId: string; at: number };
  /** The person typed "stop" while work was going on: what the stop did. */
  stop?: { unread?: number; held?: number; rooms: number };
  /** On a reply that is still running: what the bot is doing now, saved every few seconds for a reader without the live stream. */
  activity?: string;
  /** What the bot did while it worked, oldest first (`at` is epoch ms). */ timeline?: {
    at: number;
    label: string;
  }[];
  decision?: { action: string; choice?: string; confidence?: number };
  /** GitHub repositories (`owner/repo`) this code run worked in, most recent first: where `#12` and commit ids of the reply point. */
  repos?: string[];
  /** Written by outside people through a channel plugin (WhatsApp, Telegram...). */ inbound?: {
    plugin: string;
    label: string;
    chat: string;
    chatName: string;
  };
  /** The message this one replies to in the channel (a snapshot, not a thread). */ quote?: {
    id: string;
    role: "user" | "assistant";
    botId: string | null;
    excerpt: string;
    /** The excerpt is a part the person selected, not the start of the message. */
    part?: true;
  };
  /** A `/command` the person typed, or the bot's reply to it (no model ran). */ command?: {
    name: string;
    of?: string;
    output?: { title: string; text: string };
  };
  /** A group discussion this chat started reported back. */ discussion?: {
    id: string;
    title: string;
    status: string;
  };
} | null;
/** A message pinned to the top of its conversation: who wrote it, its first words, and who pinned it and when. */
export type Pin = {
  messageId: string;
  role: "user" | "assistant";
  botId: string | null;
  excerpt: string;
  pinnedByUserId: string;
  pinnedAt: string;
};

export type Message = {
  attachments?: Attachment[];
  botId?: string | null;
  parentMessageId?: string | null;
  id: string;
  seq: number;
  role: "user" | "assistant" | "system";
  content: string;
  /** When the author last changed the text; null or missing: never edited. */
  editedAt?: string | null;
  status: "complete" | "failed" | "running" | "interrupted" | "cancelled";
  reactions?: Reaction[];
  meta?: MessageMeta;
  createdAt?: string;
  replyCount?: number;
  /** On a person's message: the bots that have picked it up (see the server's `seen.ts`). Empty until one has. */
  seenBy?: string[];
  /** On a poll: the votes so far. */
  pollVotes?: PollVotes;
  /**
   * Sent while the chat was busy. `pending`: the bot has not read it yet. `running`: being answered. `merged`: being answered
   * together with the messages sent after it. `failed`: not answered. `held`: only on messages an older Stop held.
   */
  queue?: "pending" | "running" | "failed" | "merged" | "held";
  /** On a `pending` message the running reply cannot read while it works: it is answered when that reply ends. */
  waits?: "after_reply";
};
/** An earlier text of an edited message. */
export type Revision = { id: string; content: string; createdAt: string };
export type UsedKnowledge = {
  notes: { id: string; content: string }[];
  items: { id: string; slug: string; title: string }[];
};
export type ConnectionState = "active" | "revoked" | string;
export type Connection = {
  id: string;
  provider: Provider;
  label: string;
  state: ConnectionState;
  revision: number;
};
/** What `GET /api/connections` says beside its page of accounts. */
export type ConnectionsMeta = {
  configured: boolean;
  providers: Provider[];
};
export type Requirement = {
  key: string;
  provider: Provider;
  status: "ready" | "missing" | "unusable";
  /** The person's own account chosen for it. */
  connection: { id: string; label: string } | null;
};
export type DecisionOption = {
  label: string;
  description: string;
  action: "respond" | "ask_user" | "delegate" | "stop";
  targetBotId?: string;
  reply?: string;
};
export type DecisionConfig = {
  backend?: "laya" | "jev";
  enabled: boolean;
  question: string;
  options: DecisionOption[];
  minConfidencePct: number;
};
export type Route = {
  action: "respond" | "ask_user" | "delegate" | "stop";
  reason?: string;
  choice?: string;
  confidence?: number;
  reply?: string;
  targetBotId?: string;
};
export type PreviewPart = {
  seq: number;
  role: string;
  author?: string;
  content: string;
  thread?: number;
  attachments?: string[];
  reactions?: Record<string, number>;
};
export type SnapshotPreview = {
  title: string;
  botName: string;
  parts: PreviewPart[];
  previewHash: string;
};
export type AttentionSummary = { open: number; unread: number; acknowledged: number };

/** An error from the server. `message` is already plain-language; `code` is the stable machine code. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}
const fallbackMessage = (status: number) =>
  status === 401
    ? t("chat:error.sessionEnded")
    : status === 404
      ? t("chat:error.unavailable")
      : status === 403
        ? t("chat:error.forbidden")
        : t("chat:error.generic");
export async function toApiError(response: Response): Promise<ApiError> {
  let body: { error?: { code?: string; message?: string } & Record<string, unknown> } | undefined;
  try {
    body = await response.json();
  } catch {
    /* not JSON */
  }
  const { code, message, ...details } = body?.error ?? {};
  return new ApiError(
    response.status === 401
      ? fallbackMessage(401)
      : typeof message === "string" && message
        ? message
        : fallbackMessage(response.status),
    response.status,
    typeof code === "string" ? code : "UNKNOWN",
    details,
  );
}
export const errorMessage = (e: unknown, fallback: string = t("chat:error.generic")) =>
  e instanceof Error && e.message ? e.message : fallback;
export const errorCode = (e: unknown) => (e instanceof ApiError ? e.code : undefined);

/** A read that never answers must surface as an error instead of an endless spinner (writes can legitimately run long). */
const REQUEST_TIMEOUT_MS = 30_000;
/** Reads that several components share go through the query cache (`lib/query-client.ts`), which sends one request per key. */
export async function call<T>(path: string, method = "GET", body?: object): Promise<T> {
  const response = await fetch(new URL(path, serverOrigin()), {
    method,
    credentials: "include",
    // The server marks most answers `no-store`, so those are never kept. The polled lists carry an ETag: the browser asks
    // `If-None-Match` and the server answers 304 when nothing changed.
    cache: "no-cache",
    ...(method === "GET" ? { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) } : {}),
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw await toApiError(response);
  return response.json() as Promise<T>;
}

/** Sends a credential sealed to the server's transport key (see ./sealed-send): the raw secret never appears in a request body. */
export const sendSealed = createSealedSend(() =>
  call<PublishedTransportKey>("/api/connections/transport-key"),
);

export type InterviewInput = {
  harness: string;
  model?: string | null;
  name: string;
  description?: string;
  transcript: { question: string; answer: string }[];
  /** The style picked so far, so the engine keeps it or a custom one. */
  outputStyle?: OutputStyleKey;
  refine?: { personality: string; instructions: string; change: string };
};
export type InterviewResult =
  | { kind: "question"; question: string; suggestions: string[] }
  | {
      kind: "draft";
      personality: string;
      instructions: string;
      summary: string[];
      /** The built-in style the engine recommends; absent when it chose none. */
      outputStyle?: Exclude<OutputStyleKey, "custom">;
    }
  | { kind: "unavailable"; reason: string };

/** Server-sent events with what a command of the running turn prints (see apps/server/src/modules/chat/step-output.ts). */
export const stepOutputUrl = (conversationId: string, stepId: string) =>
  new URL(
    `/api/conversations/${conversationId}/steps/${encodeURIComponent(stepId)}/output`,
    serverOrigin(),
  ).toString();

/** What a chat shown beside a page tells the server about that page: the mail conversation that is open. Ids only. */
export type ChatContext = { kind: "mail"; mailboxId: string; conversationId: string };

export const chatClient = {
  /** One bot, or NOT_FOUND. Lists are read through `use-bots.ts`. */
  bot: (id: string) => call<{ bot: Bot }>(`/api/bots/${id}`).then((r) => r.bot),
  /** What the person can pick for this bot with `/`: names and descriptions, no instructions. One page; `q` searches both. */
  botSkills: (id: string, q?: string) =>
    callPage<{ name: string; description: string }>(`/api/bots/${id}/skills`, { q }),
  /** The statuses of these bots (at most one page of ids). */
  botStatuses: (ids: readonly string[]) =>
    callPage<BotStatusEntry>("/api/bots/status", {
      ids: ids.join(","),
      limit: PAGE_LIMIT_MAX,
    }).then((r) => r.items),
  createBot: (input: {
    avatar?: BotAvatarValue | null;
    name: string;
    description?: string;
    role?: string;
    visibility?: "private" | "team";
    harness?: string;
    model?: string | null;
    personality?: string;
    instructions?: string;
    outputStyle?: OutputStyleKey;
    outputStyleId?: string | null;
    computerMode?: "off" | "browser" | "desktop";
    codeAccess?: boolean;
  }) => call<{ bot: Bot }>("/api/bots", "POST", input).then((r) => r.bot),
  interviewBot: (input: InterviewInput) =>
    call<InterviewResult>("/api/bots/interview", "POST", input),
  updateBot: (id: string, expectedVersion: number, patch: BotPatch) =>
    call<{ bot: Bot }>(`/api/bots/${id}`, "PATCH", { expectedVersion, patch }).then((r) => r.bot),
  deleteBot: (id: string) => call<{ bot: Bot }>(`/api/bots/${id}`, "DELETE").then((r) => r.bot),
  botChats: () => call<{ bots: BotChatMap }>("/api/conversations/bots").then((r) => r.bots),
  /** One chat by id, also one beyond the loaded pages of the list, and a routine's chat that the list leaves out. */
  conversation: (id: string) =>
    call<{ conversation: Conversation }>(`/api/conversations/${id}`).then((r) => r.conversation),
  deleteConversation: (id: string) => call(`/api/conversations/${id}`, "DELETE"),
  startConversation: (botId: string) =>
    call<{ conversation: Conversation }>("/api/conversations", "POST", { botId }).then(
      (r) => r.conversation,
    ),
  updateConversation: (
    id: string,
    patch: {
      title?: string;
      pinned?: boolean;
      favorite?: boolean;
      archived?: boolean;
      botId?: string;
    },
  ) =>
    call<{ conversation: Conversation }>(`/api/conversations/${id}`, "PATCH", patch).then(
      (r) => r.conversation,
    ),
  /** The latest messages, oldest first. `nextCursor` reads the ones before them (`chatQueries.messages` holds the pages). */
  latestMessages: (id: string, limit?: number) =>
    callPage<Message>(`/api/conversations/${id}/messages`, { limit }),
  /** Changes the text of the person's own message in a chat. Returns it as the list shows it. */
  editMessage: (id: string, messageId: string, content: string) =>
    call<{ message: Message }>(`/api/conversations/${id}/messages/${messageId}`, "PATCH", {
      content,
    }).then((r) => r.message),
  /** The earlier texts of a message the person wrote, newest first, a page at a time. */
  revisions: (id: string, messageId: string, cursor?: string) =>
    callPage<Revision>(`/api/conversations/${id}/messages/${messageId}/revisions`, { cursor }),
  /** Saves a message while the chat is busy; the server answers it, with whatever else waits, when the turn before it ends. */
  enqueue: (
    id: string,
    body: {
      clientRequestId: string;
      content: string;
      parentMessageId?: string;
      quotedMessageId?: string;
      quoteExcerpt?: string;
      poll?: { options: string[]; mode: "single" | "multiple" };
      attachmentIds?: string[];
      fileRefs?: string[];
      memoryIds?: string[];
      skills?: string[];
      context?: ChatContext;
    },
  ) =>
    call<{ message: Message }>(`/api/conversations/${id}/queue`, "POST", body).then(
      (r) => r.message,
    ),
  removeQueued: (id: string, messageId: string) =>
    call(`/api/conversations/${id}/queue/${messageId}`, "DELETE"),
  retryQueued: (id: string, messageId: string) =>
    call(`/api/conversations/${id}/queue/${messageId}/retry`, "POST"),
  /** Every folder: the sidebar draws them as a tree, so none may be missing. */
  folders: () => fetchAllPages<Folder>("/api/folders"),
  createFolder: (name: string, parentId?: string) =>
    call<{ folder: Folder }>("/api/folders", "POST", {
      name,
      ...(parentId ? { parentId } : {}),
    }).then((r) => r.folder),
  /**
   * With `botId`, only what that bot asked. With `place`, only the cards raised there: a chat (or the not yet started chat of the bot)
   * and a room show their own approvals, never those of the bot's other chats.
   */
  // Every page: each pending card must show, or the bot waits on an approval nobody can see.
  proposals: (botId?: string, place: ProposalPlace = {}) =>
    fetchAllPages<Proposal>("/api/proposals", {
      botId,
      chatId: place.chatId,
      roomId: place.roomId,
      newChat: place.newChat ? "1" : undefined,
    }),
  decide: (
    id: string,
    approve: boolean,
    selection?: { paths: string[]; target: "bot" | "all" | "picked" },
    answer?: Record<string, string | number | boolean>,
    /** "bot": also allow this kind of change by this bot from now on; "chat": only in `conversationId`. */
    // "all": only on a card that asks to use the person's own account, for every bot someone else owns.
    remember?: "none" | "bot" | "chat" | "all",
    conversationId?: string,
  ) =>
    call<DecisionResult>(`/api/proposals/${id}/decision`, "POST", {
      approve,
      ...(selection ? { selection } : {}),
      ...(answer ? { answer } : {}),
      ...(remember === "bot" || remember === "chat" || remember === "all" ? { remember } : {}),
      ...(remember === "chat" && conversationId ? { conversationId } : {}),
    }),
  revokeApprovalRule: (id: string) => call(`/api/approval-rules/${id}`, "DELETE"),
  moveBot: (id: string, folderId: string | null) =>
    call<{ bot: Bot }>(`/api/bots/${id}/folder`, "POST", { folderId }).then((r) => r.bot),
  /** Every hook: moving one writes the position of all of them. */
  hooks: (id: string) => fetchAllPages<Hook>(`/api/bots/${id}/hooks`),
  addHook: (id: string, hook: { kind: Hook["kind"]; pattern?: string; value?: string }) =>
    call<{ hook: Hook }>(`/api/bots/${id}/hooks`, "POST", hook).then((r) => r.hook),
  updateHook: (
    id: string,
    patch: { enabled?: boolean; position?: number; pattern?: string; value?: string },
  ) => call<{ hook: Hook }>(`/api/hooks/${id}`, "PATCH", patch).then((r) => r.hook),
  deleteHook: (id: string) => call(`/api/hooks/${id}`, "DELETE"),
  dryRunHooks: (botId: string, text: string) =>
    call<{ result: HookDryRun }>(`/api/bots/${botId}/hooks/dry-run`, "POST", { text }).then(
      (r) => r.result,
    ),
  previewSnapshot: (conversationId: string) =>
    call<{ preview: SnapshotPreview }>("/api/snapshots/preview", "POST", { conversationId }).then(
      (r) => r.preview,
    ),
  publishSnapshot: (conversationId: string, previewHash: string) =>
    call("/api/snapshots", "POST", {
      conversationId,
      previewHash,
      requestKey: uuidv7(),
    }),
  /** Sets the viewer's whole choice on a poll (the option ids; empty takes the vote back). */
  votePoll: (conversationId: string, messageId: string, options: string[]) =>
    call(`/api/conversations/${conversationId}/messages/${messageId}/poll/vote`, "PUT", {
      options,
    }),
  closePoll: (conversationId: string, messageId: string) =>
    call(`/api/conversations/${conversationId}/messages/${messageId}/poll/close`, "POST", {}),
  /** The pinned messages of a conversation (a chat or a room), newest first. */
  // Every page: the bar lists all the pins and each pinned row says so (a conversation holds at most 50).
  pins: (conversationId: string) => fetchAllPages<Pin>(`/api/conversations/${conversationId}/pins`),
  // A write answers the whole list as one page.
  pin: (conversationId: string, messageId: string) =>
    call<Page<Pin>>(`/api/conversations/${conversationId}/pins`, "POST", { messageId }).then(
      (r) => r.items,
    ),
  unpin: (conversationId: string, messageId: string) =>
    call<Page<Pin>>(`/api/conversations/${conversationId}/pins/${messageId}`, "DELETE").then(
      (r) => r.items,
    ),
  react: (messageId: string, emoji: string) =>
    call(`/api/messages/${messageId}/reactions`, "POST", { emoji }),
  unreact: (messageId: string, emoji: string) =>
    call(`/api/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`, "DELETE"),
  // One page holds them all: an answer is given a handful of documents.
  sources: (messageId: string) =>
    callPage<{ n: number; docId: string; name: string; link: string | null; snippet: string }>(
      `/api/messages/${messageId}/sources`,
      { limit: PAGE_LIMIT_MAX },
    ).then((r) => r.items),
  usedKnowledge: (messageId: string) => call<UsedKnowledge>(`/api/messages/${messageId}/knowledge`),
  /** Saves text as a memory procedure (tag instruction) the bots find when a similar task comes up. */
  saveToMemory: (title: string, content: string) =>
    call<{ slug: string }>(`/api/memory/${encodeURIComponent(title.slice(0, 80))}`, "PUT", {
      title,
      content,
      tags: ["instruction"],
      expectedVersion: 0,
    }),
  /** A bot names at most 8 accounts, so one page holds them all. */
  requirements: (botId: string) =>
    call<{ items: Requirement[] }>(`/api/bots/${botId}/connections?limit=${PAGE_LIMIT_MAX}`).then(
      (r) => r.items,
    ),
  bindConnection: (botId: string, key: string, connectionId: string) =>
    call(`/api/bots/${botId}/connections/${encodeURIComponent(key)}`, "PUT", { connectionId }),
  decisionConfig: (botId: string) =>
    call<{ decision: DecisionConfig | null }>(`/api/bots/${botId}/decision`).then(
      (r) => r.decision,
    ),
  saveDecisionConfig: (botId: string, config: DecisionConfig) =>
    call<{ decision: DecisionConfig }>(`/api/bots/${botId}/decision`, "PUT", config).then(
      (r) => r.decision,
    ),
  previewDecision: (botId: string, text: string) =>
    call<{ route: Route }>(`/api/bots/${botId}/decision/preview`, "POST", { text }).then(
      (r) => r.route,
    ),
  attentionSummary: () =>
    call<{ summary: AttentionSummary }>("/api/attention/summary").then((r) => r.summary),
};

export const cancelTurn = (conversationId: string) =>
  call(`/api/conversations/${conversationId}/cancel`, "POST");
/** A goal a bot keeps working on across turns after the user approved it (server: modules/chat/loops.ts). */
export type GoalLoop = {
  id: string;
  conversationId: string;
  botId: string;
  goal: string;
  doneWhen: string;
  status: "running" | "paused" | "done" | "failed" | "cancelled";
  iterations: number;
  progress: string;
  reason: string | null;
  /** While in the future, the loop waits before its next try (a failed step is retried with backoff). */
  retryAt: string | null;
  updatedAt: string;
};
/** The newest loops (one page): the banner shows the latest and the active ones, which are the newest. */
export const loopsOf = (conversationId: string) =>
  callPage<GoalLoop>(`/api/conversations/${conversationId}/loops`).then((r) => r.items);
export const setLoop = (id: string, to: "stop" | "resume") =>
  call<{ loop: GoalLoop }>(`/api/loops/${id}/${to}`, "POST").then((r) => r.loop);
export const uploadAttachment = (name: string, text: string, conversationId?: string) =>
  call<{ attachment: Attachment }>("/api/attachments", "POST", {
    name,
    mimeType: "text/plain",
    text,
    ...(conversationId ? { conversationId } : {}),
  }).then((r) => r.attachment);
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const toBase64 = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
/** Documents a bot can read the text of (the server extracts it): PDF, Word, PowerPoint, Excel, CSV and TSV. */
export const DOCUMENT_EXTENSIONS = ["pdf", "docx", "pptx", "xlsx", "csv", "tsv"] as const;
export const DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;
export const isDocumentFile = (file: Pick<File, "name">) => {
  const ext = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return ext !== undefined && (DOCUMENT_EXTENSIONS as readonly string[]).includes(ext);
};
export const uploadDocument = async (file: File, conversationId?: string) =>
  call<{ attachment: Attachment & { note?: string } }>("/api/attachments", "POST", {
    name: file.name,
    mimeType: file.type || "application/octet-stream",
    dataBase64: await toBase64(file),
    ...(conversationId ? { conversationId } : {}),
  }).then((r) => r.attachment);
export const uploadImage = async (file: File, conversationId?: string) =>
  call<{ attachment: Attachment }>("/api/attachments", "POST", {
    name: file.name || "image.png",
    mimeType: file.type,
    dataBase64: await toBase64(file),
    ...(conversationId ? { conversationId } : {}),
  }).then((r) => r.attachment);
export type FileEntry = { name: string; kind: "file" | "dir" };
/** One page of a server folder, in name order. */
export const listFiles = (path: string, cursor?: string) =>
  callPage<FileEntry>("/api/files", { path, cursor });
