import { queryOptions } from "@tanstack/react-query";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";

import {
  chatClient,
  loopsOf,
  type ApprovalRule,
  type Conversation,
  type Message,
  type ProposalPlace,
} from "./chat-client";
import { keepMessages, messagesKey } from "./message-cache";
import { pageInfiniteOptions } from "@/lib/page";
import { STATIC } from "@/lib/query-policy";

/** What narrows or orders a chat list, as `GET /api/conversations` takes it. */
export type ChatFilters = {
  botId?: string | undefined;
  kind?: "chat" | "inbound" | undefined;
  archived?: "true" | undefined;
  /** Part of the title. */
  q?: string | undefined;
  /** The latest write first, without pins and favorites on top. */
  sort?: "recent" | undefined;
};

/** Every list of chats is under `lists` (its filters are the third part of the key); `bots` is the per-bot answer. */
export const chatKeys = {
  lists: ["conversations", "list"] as const,
  bots: ["conversations", "bots"] as const,
};

/**
 * Every chat read has one key, so any two components that show it share one request and one cache entry.
 * Keys nest (`["conversations", id, "messages"]` is under `["conversations"]`): invalidate the prefix after a write.
 */
export const chatQueries = {
  /** A list of chats, a page at a time. Write to these caches through `chat-cache.ts`. */
  conversations: (filters: ChatFilters = {}) =>
    pageInfiniteOptions<Conversation>([...chatKeys.lists, filters], "/api/conversations", filters),
  botChats: () => queryOptions({ queryKey: chatKeys.bots, queryFn: () => chatClient.botChats() }),
  conversation: (id: string) =>
    queryOptions({ queryKey: ["conversations", id], queryFn: () => chatClient.conversation(id) }),
  /**
   * The transcript, a page at a time: the first page is the newest, the next one is older, and each is oldest first. Screens read it
   * with `useMessages` and write to its cache through `message-cache.ts`. A refetch reads every page held, each from the cursor of the
   * page before it, so pages always meet.
   */
  messages: (conversationId: string) => ({
    ...pageInfiniteOptions<Message>(
      messagesKey(conversationId),
      `/api/conversations/${conversationId}/messages`,
      { limit: PAGE_LIMIT_MAX },
    ),
    structuralSharing: keepMessages,
  }),
  /** Under the conversation's key, so the live "conversation changed" signal refreshes it with the messages. */
  pins: (conversationId: string) =>
    queryOptions({
      queryKey: ["conversations", conversationId, "pins"],
      queryFn: () => chatClient.pins(conversationId),
    }),
  loops: (conversationId: string) =>
    queryOptions({
      queryKey: ["conversations", conversationId, "loops"],
      queryFn: () => loopsOf(conversationId),
    }),
  folders: () =>
    queryOptions({ queryKey: ["folders"], queryFn: () => chatClient.folders(), ...STATIC }),
  /** With `place`, only the cards raised in that chat or room; without it, every proposal. `botId` narrows it to one bot. */
  proposals: (botId?: string, place: ProposalPlace = {}) =>
    queryOptions({
      queryKey: [
        "proposals",
        {
          botId: botId ?? null,
          chatId: place.chatId ?? null,
          roomId: place.roomId ?? null,
          newChat: place.newChat ?? false,
        },
      ],
      queryFn: () => chatClient.proposals(botId, place),
    }),
  hooks: (botId: string) =>
    queryOptions({ queryKey: ["bots", botId, "hooks"], queryFn: () => chatClient.hooks(botId) }),
  /** One page of what `/` offers for a bot; `q` is the server's search. */
  skills: (botId: string, q = "") =>
    queryOptions({
      queryKey: ["bots", botId, "skills", { q }],
      queryFn: () => chatClient.botSkills(botId, q),
    }),
  /** "Always allow" rules the person saved for a bot. */
  approvalRules: (botId: string) =>
    pageInfiniteOptions<ApprovalRule>(
      ["bots", botId, "approval-rules"],
      `/api/bots/${botId}/approval-rules`,
    ),
  /** The accounts a bot needs. `version` is in the key because a saved bot can change the list. */
  requirements: (botId: string, version: number) =>
    queryOptions({
      queryKey: ["bots", botId, "requirements", { version }],
      queryFn: () => chatClient.requirements(botId),
    }),
  decisionConfig: (botId: string) =>
    queryOptions({
      queryKey: ["bots", botId, "decision"],
      queryFn: () => chatClient.decisionConfig(botId),
      // The form keeps a draft, so a background refetch has nothing to update.
      refetchOnWindowFocus: false,
    }),
  /** What a message used: loaded when the person opens the details. */
  usedKnowledge: (messageId: string) =>
    queryOptions({
      queryKey: ["messages", messageId, "knowledge"],
      queryFn: () => chatClient.usedKnowledge(messageId),
    }),
  /** Re-checked against Drive on every open, so a file the person lost access to is not listed. */
  sources: (messageId: string) =>
    queryOptions({
      queryKey: ["messages", messageId, "sources"],
      queryFn: () => chatClient.sources(messageId),
      staleTime: 0,
    }),
};
