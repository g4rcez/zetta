import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { chatClient, type Message } from "./chat-client";
import type { Row } from "./chat-rows";
import { changeMessage, reloadMessages } from "./message-cache";
import { applyVote } from "./poll-votes";

/**
 * The two things a person does to a poll: vote (their whole choice) and close it. A vote shows at once and is put back when the server
 * refuses it; the live "conversation changed" signal brings in everyone else's. Closing reloads the messages.
 */
export function usePollActions(
  conversationId: string | undefined,
  onError: (error: unknown) => void,
) {
  const qc = useQueryClient();
  const vote = useCallback(
    (row: Row, options: string[]) => {
      if (!conversationId) return;
      // Only this message's votes are kept for the way back: pages read meanwhile stay.
      let before: Message["pollVotes"];
      changeMessage(qc, conversationId, row.id, (m) => {
        before = m.pollVotes;
        return { ...m, pollVotes: applyVote(m.pollVotes ?? {}, options) };
      });
      chatClient.votePoll(conversationId, row.id, options).catch((e: unknown) => {
        changeMessage(qc, conversationId, row.id, (m) => ({ ...m, pollVotes: before }));
        onError(e);
      });
    },
    [conversationId, qc, onError],
  );
  const close = useCallback(
    (row: Row) => {
      if (!conversationId) return;
      chatClient
        .closePoll(conversationId, row.id)
        .then(() => reloadMessages(qc, conversationId), onError);
    },
    [conversationId, qc, onError],
  );
  return { vote, close };
}
