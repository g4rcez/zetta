import { uuidv7 } from "@zetta/core/uuid";

import { queryClient } from "@/lib/query-client";
import { call, type Message } from "./chat-client";

/**
 * Runs a typed `/command` on the server: no model reads it. The answer is two saved messages (yours and the bot's). A refusal throws,
 * with the words to show, and nothing is saved.
 */
async function run(path: string, text: string, parentMessageId?: string) {
  const result = await call<{ conversationId: string; messages: Message[] }>(path, "POST", {
    text,
    clientRequestId: uuidv7(),
    // Reminders and routines are read on the person's own clock.
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(parentMessageId ? { parentMessageId } : {}),
  });
  // `/newbot` and `/newroom` add to the lists as well.
  await Promise.all(
    ["conversations", "bots", "discussions"].map((key) =>
      queryClient.invalidateQueries({ queryKey: [key] }),
    ),
  );
  return result;
}

export const runChatCommand = (conversationId: string, text: string, parentMessageId?: string) =>
  run(`/api/conversations/${conversationId}/commands`, text, parentMessageId);
export const runRoomCommand = (discussionId: string, text: string) =>
  run(`/api/discussions/${discussionId}/commands`, text);
