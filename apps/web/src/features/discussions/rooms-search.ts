/** The filters of the room list at /rooms, as the address holds them. Without `tab`, the active rooms. */
export type RoomBrowse = { tab?: "closed" | "issues"; q?: string };

/** What is not understood is dropped. The text is not trimmed: the box shows this value while the person types. */
export const parseRoomBrowse = (search: Record<string, unknown>): RoomBrowse => ({
  ...(search.tab === "closed" || search.tab === "issues" ? { tab: search.tab } : {}),
  ...(typeof search.q === "string" && search.q ? { q: search.q.slice(0, 100) } : {}),
});
