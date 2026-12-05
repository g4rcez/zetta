import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";

import type { Pages } from "@/lib/page";

import type { Message } from "./chat-client";
import { chatQueries } from "./chat-queries";
import { heldMessages, messagesOf, trimMessages } from "./message-cache";
import { useQuotedPage } from "./use-quoted-page";

/** The older end of a transcript, as `MessageList` draws it. */
export type OlderMessages = { hasMore: boolean; loading: boolean; load: () => void };

/**
 * The transcript of a conversation for a screen: every loaded message oldest first, the older ones a page at a time, and the jump to a
 * quoted or pinned message that is not loaded.
 */
export function useMessages(
  conversationId: string | undefined,
  {
    pollWhile,
    onError,
  }: {
    /** `refetchInterval`, given the messages held. */
    pollWhile?: ((messages: Message[]) => number | false) | undefined;
    onError?: ((e: unknown) => void) | undefined;
  } = {},
) {
  const qc = useQueryClient();
  const query = useInfiniteQuery({
    ...chatQueries.messages(conversationId ?? ""),
    enabled: !!conversationId,
    // An infinite query holds pages, whatever the callback's type says `data` is.
    refetchInterval: pollWhile
      ? (q) => pollWhile(messagesOf(q.state.data as unknown as Pages<Message> | undefined))
      : false,
  });
  const data = conversationId ? query.data : undefined;
  const messages = useMemo(() => messagesOf(data), [data]);
  const latest = useRef({ conversationId, query, onError });
  latest.current = { conversationId, query, onError };

  /** Reads the page before the oldest one held. False when nothing was added. */
  const loadOlder = useCallback(async () => {
    const id = latest.current.conversationId;
    if (!id) return false;
    const held = () => heldMessages(qc, id).pages;
    const before = held();
    // A refetch that is running is joined, not cancelled: its answer is newer than what is held. That read then added no page, and
    // neither did one a reload cancelled, so ask again.
    for (let tries = 0; tries < 3 && held() === before; tries++) {
      if (latest.current.conversationId !== id) break;
      const result = await latest.current.query.fetchNextPage({ cancelRefetch: false });
      if (result.isFetchNextPageError) throw result.error;
      if (!result.hasNextPage) break;
    }
    return held() > before;
  }, [qc]);

  const show = useQuotedPage({
    conversationId,
    messages,
    read: () => heldMessages(qc, latest.current.conversationId ?? ""),
    loadOlder,
    onError,
  });

  useEffect(() => {
    if (!conversationId) return;
    // After the effects of this commit, so a screen that only changes what it reads still counts as watching.
    return () => queueMicrotask(() => trimMessages(qc, conversationId));
  }, [qc, conversationId]);

  const older: OlderMessages = {
    hasMore: !!conversationId && query.hasNextPage,
    loading: query.isFetchingNextPage,
    load: () => void loadOlder().catch((e: unknown) => latest.current.onError?.(e)),
  };
  return {
    messages,
    older,
    loadOlder,
    show,
    isLoading: !!conversationId && query.isLoading,
    error: query.error,
    updatedAt: query.dataUpdatedAt,
    /** The last "load older" failed: nothing should ask again by itself. */
    olderFailed: query.isFetchNextPageError,
  };
}
