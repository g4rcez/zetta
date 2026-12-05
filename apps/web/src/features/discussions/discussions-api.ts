import type { MessagePreview } from "../chat/preview";
import { queryOptions } from "@tanstack/react-query";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";

import { call, type Message } from "../chat/chat-client";
import { callPage, fetchAllPages, pageInfiniteOptions } from "@/lib/page";

export type DiscussionStatus = "open" | "paused" | "stalled" | "resolved" | "cancelled";
/** `room`: a team or user room. `help` and `permissions`: made by the Chief to solve a bot's issue. */
/** `bots`: a hidden room a bot opened for the bots to talk; it is not in the sidebar, only in All rooms > Bot issues and from the chat that opened it. */
export type RoomKind = "room" | "help" | "permissions" | "bots";
export type Discussion = {
  id: string;
  conversationId: string;
  title: string;
  goal: string;
  context: string;
  contextVersion: number;
  status: DiscussionStatus;
  kind: RoomKind;
  tainted: boolean;
  turnsUsed: number;
  summary: string;
  /** How far the work is, as the room's lead last reported it (0-100); null until the first report. */
  progressPercent: number | null;
  progressNote: string;
  progressBotId: string | null;
  progressAt: string | null;
  version: number;
  createdByBotId: string | null;
  /** Set for a team room: `createdByBotId` is the team's chief. */
  teamId: string | null;
  originConversationId: string | null;
  originInbound: { plugin: string; chat: string; chatName: string } | null;
  createdAt: string;
  updatedAt: string;
};
export type DiscussionListItem = Discussion & {
  members: { botId: string; name: string }[];
  /** The last thing said in the room; null while nobody wrote. */
  preview?: MessagePreview | null;
  queued: number;
  running: boolean;
  awaitingApproval: boolean;
};
export type DiscussionMember = {
  botId: string;
  name: string;
  role: string;
  requireApproval: boolean;
  turns: number;
  code: boolean;
};
export type DiscussionTurn = {
  id: string;
  botId: string;
  kind: "reply" | "wrapup";
  status:
    | "queued"
    | "awaiting_approval"
    | "running"
    | "done"
    | "failed"
    | "skipped"
    | "interrupted"
    | "cancelled";
  reasonCode: string | null;
  createdAt: string;
};
export type DiscussionDetail = {
  discussion: Discussion;
  /** Who owns the room. A team member who is not the owner reads the room and cannot change it. */
  owner: { userId: string; name: string };
  members: DiscussionMember[];
  /** Routines made in this room: their work runs in their own chat, not in the room. */
  routines: { id: string; title: string; status: string }[];
};
/** What narrows or orders the rooms, as `GET /api/discussions` takes it. Without `sort`, the latest change first. */
export type RoomFilters = {
  state?: "active" | "closed";
  /** `help`: the Chief's help and permission rooms. `issues`: every room that is not a plain one. */
  kind?: "room" | "help" | "issues";
  q?: string | undefined;
  sort?: "name";
  /** Comma separated, at most one page of them. */
  ids?: string;
};
/** What the sidebar counts over every room, which a page cannot. */
export type RoomsSummary = {
  waiting: number;
  busy: boolean;
  issues: number;
  teamIds: string[];
};
/** How many tasks of a room each bot has in each status. */
export type RoomTaskCounts = Record<string, Partial<Record<RoomTaskStatus, number>>>;
export type TurnStep = {
  at: string;
  kind: "activity" | "computer" | "tool" | "post" | "report" | "error";
  label: string;
  detail?: string;
};
export type RoomTurn = Pick<DiscussionTurn, "id" | "botId" | "kind" | "status" | "createdAt"> & {
  finishedAt: string | null;
  steps: TurnStep[];
};
export type RoomTaskStatus = "backlog" | "in_progress" | "blocked" | "review" | "done";
export type RoomTask = {
  id: string;
  title: string;
  description: string;
  status: RoomTaskStatus;
  botId: string | null;
};
export type NewDiscussion = {
  title: string;
  goal: string;
  context: string;
  members: { bot: string; role?: string }[];
  firstMessage?: string;
};

/** A page as large as the server gives: a room screen draws from the newest ones. */
const FULL = { limit: PAGE_LIMIT_MAX };

export const discussionsApi = {
  /** The room whose transcript is this conversation, or null. */
  idOfChat: (conversationId: string) =>
    callPage<DiscussionListItem>("/api/discussions", { conversationId }).then(
      (r) => r.items[0]?.id ?? null,
    ),
  summary: () => call<{ summary: RoomsSummary }>("/api/discussions/summary").then((r) => r.summary),
  running: () => call<{ running: number }>("/api/discussions/running").then((r) => r.running),
  get: (id: string) => call<DiscussionDetail>(`/api/discussions/${id}`),
  seen: (id: string) => call(`/api/discussions/${id}/seen`, "POST", {}),
  startLoop: (id: string, v: { goal: string; doneWhen: string }) =>
    call(`/api/discussions/${id}/loop`, "POST", v),
  /** The turns that run or wait, the running ones first. A room has one page of them at most. */
  openTurns: (id: string) =>
    callPage<DiscussionTurn>(`/api/discussions/${id}/turns`, { ...FULL, state: "open" }).then(
      (r) => r.items,
    ),
  /** The newest turns with their steps. */
  steps: (id: string) => callPage<RoomTurn>(`/api/discussions/${id}/steps`, FULL),
  /** The room's tasks, the unfinished ones first. */
  tasks: (id: string) => callPage<RoomTask>(`/api/discussions/${id}/tasks`, FULL),
  taskCounts: (id: string) =>
    call<{ summary: { byBot: RoomTaskCounts } }>(`/api/discussions/${id}/tasks/summary`).then(
      (r) => r.summary.byBot,
    ),
  create: (v: NewDiscussion) =>
    call<{ discussion: Discussion }>("/api/discussions", "POST", v).then((r) => r.discussion),
  update: (
    id: string,
    expectedVersion: number,
    v: { title?: string; goal?: string; context?: string },
  ) =>
    call<{ discussion: Discussion }>(`/api/discussions/${id}`, "PATCH", {
      expectedVersion,
      ...v,
    }).then((r) => r.discussion),
  /** Moves a room into a team (its chief becomes the facilitator) or out of it (`null`). */
  setTeam: (id: string, teamId: string | null) =>
    call<{ discussion: Discussion }>(`/api/discussions/${id}/team`, "PUT", { teamId }).then(
      (r) => r.discussion,
    ),
  post: (
    id: string,
    content: string,
    files: {
      attachmentIds?: string[];
      fileRefs?: string[];
      memoryIds?: string[];
      skills?: { botId: string; name: string }[];
      /** A message of this room the post replies to. */
      quotedMessageId?: string;
      /** The part of the quoted message the person selected. */
      quoteExcerpt?: string;
      /** The post is a poll: `content` is its question. */
      poll?: { options: string[]; mode: "single" | "multiple" };
    } = {},
  ) =>
    call(`/api/discussions/${id}/messages`, "POST", {
      content,
      ...(files.attachmentIds?.length ? { attachmentIds: files.attachmentIds } : {}),
      ...(files.fileRefs?.length ? { fileRefs: files.fileRefs } : {}),
      ...(files.memoryIds?.length ? { memoryIds: files.memoryIds } : {}),
      ...(files.skills?.length ? { skills: files.skills } : {}),
      ...(files.quotedMessageId ? { quotedMessageId: files.quotedMessageId } : {}),
      ...(files.quoteExcerpt ? { quoteExcerpt: files.quoteExcerpt } : {}),
      ...(files.poll ? { poll: files.poll } : {}),
    }),
  /** Changes the text of the owner's own post in a room. Returns it as the message list shows it. */
  editMessage: (id: string, messageId: string, content: string) =>
    call<{ message: Message }>(`/api/discussions/${id}/messages/${messageId}`, "PATCH", {
      content,
    }).then((r) => r.message),
  act: (id: string, action: "pause" | "resume" | "cancel") =>
    call<{ discussion: Discussion }>(`/api/discussions/${id}/${action}`, "POST", {}).then(
      (r) => r.discussion,
    ),
  silence: (id: string) =>
    call<{ discussion: Discussion }>(`/api/discussions/${id}/silence`, "POST", {}).then(
      (r) => r.discussion,
    ),
  stopGoals: (id: string) =>
    call<{ discussion: Discussion }>(`/api/discussions/${id}/stop-goals`, "POST", {}).then(
      (r) => r.discussion,
    ),
  remove: (id: string) =>
    call<{ discussion: Discussion }>(`/api/discussions/${id}/delete`, "POST", {}).then(
      (r) => r.discussion,
    ),
  resolve: (id: string, summary: string) =>
    call<{ discussion: Discussion }>(`/api/discussions/${id}/resolve`, "POST", { summary }).then(
      (r) => r.discussion,
    ),
  setApproval: (id: string, botId: string, requireApproval: boolean) =>
    call(`/api/discussions/${id}/members/${botId}`, "PUT", { requireApproval }),
  /** Every peer: the list is saved whole, so one left unread would be removed. */
  peers: (botId: string) => fetchAllPages<{ id: string; name: string }>(`/api/bots/${botId}/peers`),
  setPeers: (botId: string, peerBotIds: string[]) =>
    call<{ peers: { id: string; name: string }[] }>(`/api/bots/${botId}/peers`, "PUT", {
      peerBotIds,
    }).then((r) => r.peers),
};

export const STATUS_KEY = {
  open: "discussions:status.open",
  paused: "discussions:status.paused",
  stalled: "discussions:status.stalled",
  resolved: "discussions:status.resolved",
  cancelled: "discussions:status.cancelled",
} as const satisfies Record<DiscussionStatus, string>;

/** Reads as cache entries: `["discussions"]` is the prefix of every room read, so one invalidation refreshes list and detail. */
export const discussionsQueries = {
  /** The rooms, a page at a time. */
  list: (filters: RoomFilters = {}) =>
    pageInfiniteOptions<DiscussionListItem>(
      ["discussions", "list", filters],
      "/api/discussions",
      filters,
    ),
  idOfChat: (conversationId: string) =>
    queryOptions({
      queryKey: ["discussions", "list", "of-chat", conversationId],
      queryFn: () => discussionsApi.idOfChat(conversationId),
    }),
  summary: () =>
    queryOptions({ queryKey: ["discussions", "summary"], queryFn: () => discussionsApi.summary() }),
  running: () =>
    queryOptions({ queryKey: ["discussions", "running"], queryFn: () => discussionsApi.running() }),
  detail: (id: string) =>
    queryOptions({ queryKey: ["discussions", id], queryFn: () => discussionsApi.get(id) }),
  turns: (id: string) =>
    queryOptions({
      queryKey: ["discussions", id, "turns"],
      queryFn: () => discussionsApi.openTurns(id),
    }),
  steps: (id: string) =>
    pageInfiniteOptions<RoomTurn>(
      ["discussions", id, "steps"],
      `/api/discussions/${id}/steps`,
      FULL,
    ),
  tasks: (id: string) =>
    pageInfiniteOptions<RoomTask>(
      ["discussions", id, "tasks"],
      `/api/discussions/${id}/tasks`,
      FULL,
    ),
  taskCounts: (id: string) =>
    queryOptions({
      queryKey: ["discussions", id, "tasks", "summary"],
      queryFn: () => discussionsApi.taskCounts(id),
    }),
};
