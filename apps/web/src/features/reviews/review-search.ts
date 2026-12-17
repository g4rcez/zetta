/**
 * What an open review shows, kept in the address (`?v=2&notes=open`): which version, and which of its notes. Showing the newest version
 * and every note is the default, so neither is written.
 */
export const NOTE_FILTERS = ["all", "open", "resolved"] as const;
export type NoteFilter = (typeof NOTE_FILTERS)[number];

export type ReviewSearch = {
  /** The number of the version shown. Absent: the current one. */
  v?: number;
  /** Absent: every note. */
  notes?: Exclude<NoteFilter, "all">;
};

export function parseReviewSearch(raw: Record<string, unknown>): ReviewSearch {
  const v = typeof raw.v === "string" || typeof raw.v === "number" ? Number(raw.v) : NaN;
  const notes = raw.notes === "open" || raw.notes === "resolved" ? raw.notes : undefined;
  return {
    ...(Number.isInteger(v) && v >= 1 && v <= 10_000 ? { v } : {}),
    ...(notes ? { notes } : {}),
  };
}

export const noteFilterOf = (search: ReviewSearch): NoteFilter => search.notes ?? "all";

/** The search with a version or a note filter changed; the defaults leave the address. */
export function withReviewSearch(
  search: ReviewSearch,
  patch: { v?: number | undefined; notes?: NoteFilter | undefined },
): ReviewSearch {
  const next: Record<string, unknown> = { ...search };
  if ("v" in patch) next.v = patch.v;
  if ("notes" in patch) next.notes = patch.notes === "all" ? undefined : patch.notes;
  return parseReviewSearch(next);
}
