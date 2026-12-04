import { describe, expect, test } from "bun:test";

import { queryClient } from "@/lib/query-client";

import { askingChat, botNeed, chatToOpen, markAnswered } from "./bot-need";
import type { BotStatusEntry, Conversation } from "./chat-client";
import { chatQueries } from "./chat-queries";

const chat = (id: string, botId: string, asks?: true) =>
  ({
    id,
    botId,
    preview: { role: "assistant", botId, text: id, ...(asks && { asks }) },
  }) as unknown as Conversation;
const status = (value: BotStatusEntry["status"]) =>
  ({ botId: "b", status: value, reason: "why" }) as BotStatusEntry;
const chats = [chat("newer", "b"), chat("older", "b", true), chat("else", "c")];

describe("what a bot needs from the person", () => {
  test("the chat to open is the one with a question, else the latest", () => {
    expect(askingChat(chats, "b")?.id).toBe("older");
    expect(chatToOpen(chats, "b")?.id).toBe("older");
    expect(chatToOpen(chats, "c")?.id).toBe("else");
    expect(askingChat(chats, "c")).toBeUndefined();
  });

  test("a decision is louder than a failure, and a failure than a question", () => {
    const asking = askingChat(chats, "b");
    expect(botNeed(status("available"), 2, asking)).toEqual({ kind: "needs", count: 2 });
    expect(botNeed(status("pending"), 0, asking)).toEqual({ kind: "needs", count: 0 });
    expect(botNeed(status("error"), 0, asking)).toEqual({ kind: "failed", reason: "why" });
    expect(botNeed(status("working"), 0, asking)).toEqual({ kind: "turn", chatId: "older" });
    expect(botNeed(status("available"), 0, undefined)).toBeUndefined();
    expect(botNeed(undefined, 0, undefined)).toBeUndefined();
  });

  test("writing in a chat clears its question at once", () => {
    const key = chatQueries.conversations().queryKey;
    queryClient.setQueryData<Conversation[]>(key, chats);
    markAnswered("older");
    expect(askingChat(queryClient.getQueryData<Conversation[]>(key)!, "b")).toBeUndefined();
    queryClient.removeQueries({ queryKey: key });
  });
});
