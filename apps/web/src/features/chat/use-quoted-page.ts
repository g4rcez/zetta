import { useCallback, useEffect, useRef, useState } from "react";

import type { Message } from "./chat-client";
import { showMessage } from "./message-row";

/** Rows wanted above a quoted message: new messages push the oldest ones out of what is held, and must not take it with them. */
export const QUOTE_CONTEXT = 25;

type Held = { messages: readonly Message[]; hasOlder: boolean };

/**
 * A quote or a pin points at a message that may be older than the pages loaded. Clicking it scrolls there when it is on screen; when it
 * is not, older pages are read until the message is held, so the list stays whole (no hole between it and the newest ones), and then it
 * is scrolled to and flashed.
 */
export function useQuotedPage({
  conversationId,
  messages,
  read,
  loadOlder,
  onError,
}: {
  conversationId: string | undefined;
  messages: readonly Message[];
  /** What is held right now; `messages` is what the last render saw. */
  read: () => Held;
  /** Reads the page before the oldest one. False when nothing was added. */
  loadOlder: () => Promise<boolean>;
  onError?: ((e: unknown) => void) | undefined;
}) {
  const [target, setTarget] = useState<string>();
  useEffect(() => setTarget(undefined), [conversationId]);
  const latest = useRef({ conversationId, read, loadOlder, onError });
  latest.current = { conversationId, read, loadOlder, onError };
  // The page arrives, the rows draw, and then the message is in the document.
  useEffect(() => {
    if (target && document.getElementById(`message-${target}`)) {
      showMessage(target);
      setTarget(undefined);
    }
  }, [target, messages]);
  return useCallback(
    (id: string) => {
      if (document.getElementById(`message-${id}`) || !conversationId) return showMessage(id);
      void (async () => {
        const missing = ({ messages, hasOlder }: Held) => {
          const at = messages.findIndex((m) => m.id === id);
          return hasOlder && at < QUOTE_CONTEXT;
        };
        // `read` and `loadOlder` are of the conversation on screen: stop when the person goes to another one.
        const here = () => latest.current.conversationId === conversationId;
        while (here() && missing(latest.current.read()))
          if (!(await latest.current.loadOlder())) break;
        if (here()) setTarget(id);
      })().catch((e: unknown) => latest.current.onError?.(e));
    },
    [conversationId],
  );
}
