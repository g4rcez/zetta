import { useCallback, useMemo, useRef } from "react";

import type { Message } from "../chat/chat-client";
import { asRow } from "../chat/chat-rows";
import { lastEditable } from "../chat/message-edit";
import type { RowActions } from "../chat/message-list";
import { useEditMessage } from "../chat/use-edit-message";
import { discussionsApi } from "./discussions-api";

/** A post in a room holds 4000 characters (a chat message holds more). */
export const ROOM_EDIT_MAX = 4000;

/**
 * What a room's transcript needs beyond the chat's own list: a quote whose original is older than the loaded pages reads back to it
 * (`show`, from `useMessages`), and the owner edits their own posts (the room's endpoint, the room's limit). A person who only reads
 * the room edits nothing. `actions` has stable functions, so the memoized rows do not draw again on every message.
 */
export function useRoomMessages({
  roomId,
  conversationId,
  messages,
  show,
  readOnly,
}: {
  roomId: string;
  conversationId: string | undefined;
  messages: readonly Message[];
  show: (messageId: string) => void;
  readOnly: boolean;
}) {
  const edit = useEditMessage({
    conversationId,
    submit: (messageId, text) => discussionsApi.editMessage(roomId, messageId, text),
  });
  const latest = useRef({ show, edit });
  latest.current = { show, edit };
  const actions = useMemo<Partial<RowActions>>(
    () => ({
      onShowMessage: (id) => latest.current.show(id),
      ...(readOnly
        ? {}
        : {
            onEdit: (row) => latest.current.edit.start(row),
            onSaveEdit: (row, text) => latest.current.edit.save(row, text),
            onCancelEdit: () => latest.current.edit.cancel(),
            loadRevisions: (row, cursor) => latest.current.edit.revisions(row, cursor),
            editMax: ROOM_EDIT_MAX,
          }),
    }),
    [readOnly],
  );
  /** The Up arrow of an empty message box: edit the owner's last post. */
  const editLast = useCallback(() => {
    if (readOnly) return;
    const last = lastEditable(messages.map(asRow));
    if (last) latest.current.edit.start(last);
  }, [messages, readOnly]);
  return { actions, editingId: edit.editingId, editLast };
}
