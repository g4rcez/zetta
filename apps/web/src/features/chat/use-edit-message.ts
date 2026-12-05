import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

import { chatClient, type Message } from "./chat-client";
import type { Row } from "./chat-rows";
import { changeMessage } from "./message-cache";
import { canEditRow } from "./message-edit";

/** The longest text of a post: a chat takes 32768 characters, a room post 4000. */
export const CHAT_EDIT_MAX = 32_768;

/**
 * Which message of a conversation is being edited, and how it is saved. `submit` is the call of the screen (a chat or a room); the saved
 * message, in the shape of the list, replaces the one in the cache, so the change shows at once and the live signal that follows
 * only confirms it. The editor closes when the server took the text; a refusal throws, and the editor stays open with its text.
 */
export function useEditMessage({
  conversationId,
  submit,
}: {
  conversationId: string | undefined;
  submit: (messageId: string, text: string) => Promise<Message>;
}) {
  const qc = useQueryClient();
  const [editingId, setEditingId] = useState<string>();
  useEffect(() => setEditingId(undefined), [conversationId]);
  const start = useCallback((row: Row) => {
    if (canEditRow(row)) setEditingId(row.id);
  }, []);
  const cancel = useCallback(() => setEditingId(undefined), []);
  const save = useCallback(
    async (row: Row, text: string) => {
      const edited = await submit(row.id, text);
      if (conversationId)
        changeMessage(qc, conversationId, edited.id, (m) => ({ ...m, ...edited }));
      setEditingId(undefined);
    },
    [submit, conversationId, qc],
  );
  const revisions = useCallback(
    (row: Row, cursor?: string) =>
      conversationId
        ? chatClient.revisions(conversationId, row.id, cursor)
        : Promise.resolve({ items: [], nextCursor: null }),
    [conversationId],
  );
  return { editingId, start, cancel, save, revisions };
}
