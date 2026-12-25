import { describe, expect, test } from "bun:test";

import { flatItems, type Pages } from "@/lib/page";
import { queryClient } from "@/lib/query-client";

import { askingChat, botNeed, chatToOpen, markAnswered } from "./bot-need";
import type { BotChatMap, BotStatusEntry, Conversation } from "./chat-client";
import { chatKeys, chatQueries } from "./chat-queries";

const chat = (id: string, botId: string, asks?: true) =>
  ({
    id,
    botId,
    preview: { role: "assistant", botId, text: id, ...(asks && { asks }) },
  }) as unknown as Conversation;
const status = (value: BotStatusEntry["status"]) =>
  ({ botId: "b", status: value, reason: "why" }) as BotStatusEntry;
// The server's per-bot answer: the asking chat may be pages down the list.
const at = "2026-11-01T10:00:00Z";
const botChats: BotChatMap = {
  b: { activeAt: at, latest: chat("newer", "b"), asking: chat("older", "b", true) },
  c: { activeAt: at, latest: chat("else", "c") },
};

describe("what a bot needs from the person", () => {
  test("the chat to open is the one with a question, else the latest", () => {
    expect(askingChat(botChats, "b")?.id).toBe("older");
    expect(chatToOpen(botChats, "b")?.id).toBe("older");
    expect(chatToOpen(botChats, "c")?.id).toBe("else");
    expect(chatToOpen(botChats, "nobody")).toBeUndefined();
    expect(askingChat(botChats, "c")).toBeUndefined();
  });

  test("a decision is louder than a failure, and a failure than a question", () => {
    const asking = askingChat(botChats, "b");
    expect(botNeed(status("available"), 2, asking)).toEqual({ kind: "needs", count: 2 });
    // With no sign-in to its engine nothing else can go on.
    const signIn = { engine: "codex", fix: "connect" } as const;
    expect(botNeed({ ...status("error"), signIn }, 2, asking)).toEqual({ kind: "disconnected" });
    expect(botNeed(status("pending"), 0, asking)).toEqual({ kind: "needs", count: 0 });
    expect(botNeed(status("error"), 0, asking)).toEqual({ kind: "failed", reason: "why" });
    expect(botNeed(status("working"), 0, asking)).toEqual({ kind: "turn", chatId: "older" });
    expect(botNeed(status("available"), 0, undefined)).toBeUndefined();
    expect(botNeed(undefined, 0, undefined)).toBeUndefined();
  });

  test("writing in a chat clears its question at once, wherever the chat is cached", () => {
    const key = chatQueries.conversations({ botId: "b", kind: "chat" }).queryKey;
    const one = chatQueries.conversation("older").queryKey;
    queryClient.setQueryData<BotChatMap>(chatKeys.bots, botChats);
    queryClient.setQueryData<Pages<Conversation>>(key, {
      pages: [{ items: [chat("older", "b", true)], nextCursor: null }],
      pageParams: [undefined],
    });
    queryClient.setQueryData<Conversation>(one, chat("older", "b", true));
    markAnswered("older");
    expect(askingChat(queryClient.getQueryData<BotChatMap>(chatKeys.bots)!, "b")).toBeUndefined();
    expect(flatItems(queryClient.getQueryData<Pages<Conversation>>(key))[0]!.preview!.asks).toBe(
      undefined,
    );
    expect(queryClient.getQueryData<Conversation>(one)!.preview!.asks).toBeUndefined();
    queryClient.removeQueries({ queryKey: ["conversations"] });
  });
});
