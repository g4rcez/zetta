/**
 * What the Connected apps page shows, kept in the address (`?q=slack&category=communication`). Nothing set is left out of the address,
 * and what is not understood is dropped.
 */
export type ConnectedAppsSearch = {
  /** Part of an app's name, slug or description. */
  q?: string;
  /** One category's slug. */
  category?: string;
};

const CATEGORY = /^[a-z0-9][a-z0-9-]{0,59}$/;

export function parseConnectedAppsSearch(raw: Record<string, unknown>): ConnectedAppsSearch {
  const q = typeof raw.q === "string" ? raw.q.trim().slice(0, 60) : "";
  const category =
    typeof raw.category === "string" && CATEGORY.test(raw.category) ? raw.category : undefined;
  return { ...(q ? { q } : {}), ...(category ? { category } : {}) };
}

/** The search with `patch` applied; a field set to undefined leaves the address. */
export function withConnectedAppsSearch(
  search: ConnectedAppsSearch,
  patch: { [K in keyof ConnectedAppsSearch]: ConnectedAppsSearch[K] | undefined },
): ConnectedAppsSearch {
  return parseConnectedAppsSearch({ ...search, ...patch });
}
