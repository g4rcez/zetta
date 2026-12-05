/**
 * The cached transcript of a conversation: pages from the newest back, each oldest first (`chatQueries.messages`). Joining the pages and
 * writing to a message go through here, so a message of an older page is treated like one of the newest.
 */
import { replaceEqualDeep, type QueryClient } from "@tanstack/react-query";

import { mapItems, reread, type Pages } from "@/lib/page";

import type { Message } from "./chat-client";

export const messagesKey = (conversationId: string) =>
  ["conversations", conversationId, "messages"] as const;

const cached = (qc: QueryClient, conversationId: string) =>
  qc.getQueryData<Pages<Message>>(messagesKey(conversationId));

/**
 * Reads the transcript again after something changed it. Use this, not `invalidateQueries`, which restarts a read that is running:
 * these reasons repeat (the follow-up timer, a turn that settles) and every page held is read each time. See `reread`.
 */
export const reloadMessages = (qc: QueryClient, conversationId: string) =>
  reread(qc, { queryKey: messagesKey(conversationId) });

/** Every loaded message, oldest first, each once (the copy of the newer page wins). */
export function messagesOf(data: { pages: { items: Message[] }[] } | undefined): Message[] {
  const seen = new Set<string>();
  const newestFirst: Message[] = [];
  for (const page of data?.pages ?? [])
    for (let i = page.items.length - 1; i >= 0; i--) {
      const message = page.items[i]!;
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      newestFirst.push(message);
    }
  return newestFirst.reverse();
}

/** What a screen can show now, and whether there is more before it. */
export function heldMessages(qc: QueryClient, conversationId: string) {
  const data = cached(qc, conversationId);
  return {
    messages: messagesOf(data),
    pages: data?.pages.length ?? 0,
    hasOlder: !!data?.pages.at(-1)?.nextCursor,
  };
}

/** Page objects that have been in the cache. A refetch builds new ones; "load older" hands back those it started from. */
const cachedPages = new WeakSet<object>();

/**
 * "Load older" joins its page to the pages as they were when it started, which would undo what was written to a message meanwhile (a
 * reaction, a vote, an edit, or one of these put back after a refusal). The pages held now take their place.
 */
function onHeldPages(old: Pages<Message>, data: Pages<Message>): Pages<Message> {
  const appended =
    data.pages.length === old.pages.length + 1 &&
    data.pages.slice(0, -1).every((page) => cachedPages.has(page));
  return appended ? { ...data, pages: [...old.pages, data.pages.at(-1)!] } : data;
}

/**
 * The query's `structuralSharing`, which every write to the cache goes through. An older page lands on what is held now
 * (`onHeldPages`), and a message that did not change keeps its object, also when it moved: a new message shifts every page by one, and
 * the default comparison (by position) would make each row new and draw it again.
 */
export function keepMessages(previous: unknown, next: unknown): unknown {
  const old = previous as Pages<Message> | undefined;
  const data = next as Pages<Message> | undefined;
  const kept = old && data ? shareMessages(old, onHeldPages(old, data)) : data;
  for (const page of kept?.pages ?? []) cachedPages.add(page);
  return kept;
}

function shareMessages(old: Pages<Message>, data: Pages<Message>): Pages<Message> {
  const byId = new Map(old.pages.flatMap((p) => p.items).map((m) => [m.id, m]));
  const pages = data.pages.map((page) => ({
    ...page,
    items: page.items.map((m) => {
      const was = byId.get(m.id);
      return was ? replaceEqualDeep(was, m) : m;
    }),
  }));
  const unchanged =
    pages.length === old.pages.length &&
    pages.every((page, i) => {
      const was = old.pages[i]!;
      return (
        page.nextCursor === was.nextCursor &&
        page.items.length === was.items.length &&
        page.items.every((m, j) => m === was.items[j])
      );
    });
  return unchanged ? old : { ...data, pages };
}

/** Changes one message, on whichever page it is. */
export const changeMessage = (
  qc: QueryClient,
  conversationId: string,
  messageId: string,
  change: (message: Message) => Message,
) =>
  qc.setQueryData<Pages<Message>>(messagesKey(conversationId), (data) =>
    mapItems(data, (m) => (m.id === messageId ? change(m) : m)),
  );

/**
 * Back to the newest page, once nothing shows the conversation: every live change reads each page held, so a chat read far back does
 * not stay that way when it is opened again.
 */
export function trimMessages(qc: QueryClient, conversationId: string) {
  const query = qc.getQueryCache().find({ queryKey: messagesKey(conversationId), exact: true });
  const data = cached(qc, conversationId);
  if (!query || query.getObserversCount() > 0 || !data || data.pages.length < 2) return;
  const { isInvalidated, dataUpdatedAt } = query.state;
  qc.setQueryData<Pages<Message>>(
    messagesKey(conversationId),
    { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) },
    // As old as it was: trimming reads nothing, so it must not make the rows look fresh.
    { updatedAt: dataUpdatedAt },
  );
  if (isInvalidated) query.invalidate();
}
