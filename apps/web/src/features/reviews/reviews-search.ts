/**
 * What the Reviews list shows, kept in the address (`?status=approved&q=reel`). The default (everything) stays out of the address, and
 * what is not understood is dropped.
 */
export const REVIEW_STATUS_FILTERS = [
  "in_review",
  "changes_requested",
  "approved",
  "draft",
] as const;
export type ReviewStatusFilter = (typeof REVIEW_STATUS_FILTERS)[number];

export type ReviewsSearch = {
  status?: ReviewStatusFilter;
  /** Part of the title. */
  q?: string;
  /** Only the reviews of one bot. */
  bot?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseReviewsSearch(raw: Record<string, unknown>): ReviewsSearch {
  const status = REVIEW_STATUS_FILTERS.find((s) => s === raw.status);
  const q = typeof raw.q === "string" ? raw.q.trim().slice(0, 200) : "";
  const bot = typeof raw.bot === "string" && UUID.test(raw.bot) ? raw.bot : undefined;
  return { ...(status ? { status } : {}), ...(q ? { q } : {}), ...(bot ? { bot } : {}) };
}

/** The search with `patch` applied; a field set to undefined leaves the address. */
export function withReviewsSearch(
  search: ReviewsSearch,
  patch: { [K in keyof ReviewsSearch]: ReviewsSearch[K] | undefined },
): ReviewsSearch {
  return parseReviewsSearch({ ...search, ...patch });
}

/** The query the list is asked with. */
export function reviewsQuery(search: ReviewsSearch): Record<string, string> {
  return {
    ...(search.status ? { status: search.status } : {}),
    ...(search.q ? { q: search.q } : {}),
    ...(search.bot ? { botId: search.bot } : {}),
  };
}
