/**
 * What the Drive page shows, kept in the address (`?folder=<id>&q=plan` or `?trash=1`). The top of the tree and an empty search stay out
 * of the address, and what is not understood is dropped.
 */
export type DriveSearch = {
  /** The folder open; absent is the top. */
  folder?: string;
  /** Part of a name, searched across every folder the person sees. */
  q?: string;
  /** The person's own deleted files and folders. */
  trash?: "1";
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseDriveSearch(raw: Record<string, unknown>): DriveSearch {
  const folder = typeof raw.folder === "string" && UUID.test(raw.folder) ? raw.folder : undefined;
  const q = typeof raw.q === "string" ? raw.q.trim().slice(0, 200) : "";
  const trash = raw.trash === "1" || raw.trash === 1 ? ("1" as const) : undefined;
  // The trash is a flat list: a folder or a search has no meaning there.
  if (trash) return { trash };
  return { ...(folder ? { folder } : {}), ...(q ? { q } : {}) };
}

/** The search with `patch` applied; a field set to undefined leaves the address. */
export function withDriveSearch(
  search: DriveSearch,
  patch: { [K in keyof DriveSearch]: DriveSearch[K] | undefined },
): DriveSearch {
  return parseDriveSearch({ ...search, ...patch });
}

/** The query the list is asked with. */
export function driveQuery(search: DriveSearch): Record<string, string> {
  return {
    ...(search.trash ? { trash: "1" } : {}),
    ...(search.folder ? { parent: search.folder } : {}),
    ...(search.q ? { q: search.q } : {}),
  };
}
