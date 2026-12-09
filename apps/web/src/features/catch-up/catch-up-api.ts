import { queryOptions } from "@tanstack/react-query";
import type { CatchUpItem, CatchUpSummary } from "@zetta/core/catch-up";
import { flatItems, pageInfiniteOptions, withQuery } from "@/lib/page";
import { call, type Proposal } from "../chat/chat-client";

/** A queue entry: an approval (the same object the chat footer shows) or a decision card. */
export type CatchUpEntry = CatchUpItem<Proposal & { confirm?: "hold" | "click" }>;
export type CatchUpCard = Extract<CatchUpEntry, { source: "card" }>;
export type CatchUpProposal = Extract<CatchUpEntry, { source: "proposal" }>;

/** Every Inbox query starts with this, so one invalidation refreshes the list and the badge. */
export const CATCH_UP_KEY = ["catch-up"] as const;

export const catchUpQueries = {
  /** The queue, a page at a time. */
  list: (bot?: string) =>
    pageInfiniteOptions<CatchUpEntry>(
      [...CATCH_UP_KEY, "list", { bot: bot ?? null }],
      "/api/catch-up",
      { bot },
    ),
  /** How long the whole queue is, which a page cannot say. */
  summary: (bot?: string) =>
    queryOptions({
      queryKey: [...CATCH_UP_KEY, "summary", { bot: bot ?? null }] as const,
      queryFn: () => call<CatchUpSummary>(withQuery("/api/catch-up/summary", { bot })),
    }),
};

/** The entries of the loaded pages, each once: the queue moves between two reads, so one can come twice. */
export const queueEntries = (data: Parameters<typeof flatItems<CatchUpEntry>>[0]) => [
  ...new Map(flatItems(data).map((e) => [e.key, e])).values(),
];

export const catchUpApi = {
  /**
   * Act on a card that is not an approval. `text` is the answer or the nudge, for the kinds that take one. `seen` is the token of the
   * suggested text the card showed (`context.suggestion.seen`): the server refuses an accept for text that was replaced after it.
   */
  act: (id: string, text?: string, seen?: string) =>
    call<{ ok: true }>(`/api/catch-up/${id}/act`, "POST", {
      ...(text ? { text } : {}),
      ...(seen ? { seen } : {}),
    }),
  /** One of the next steps of a work card. The answer says what happened, in a sentence to show the person. */
  choose: (id: string, choice: { option: string; text?: string; target?: string }) =>
    call<{ ok: true; done: string }>(`/api/catch-up/${id}/act`, "POST", choice),
  deny: (id: string) => call<{ ok: true }>(`/api/catch-up/${id}/deny`, "POST", {}),
};
