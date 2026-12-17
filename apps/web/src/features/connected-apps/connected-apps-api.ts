import { infiniteQueryOptions } from "@tanstack/react-query";

import { pluginsApiFor } from "../plugins/plugins-api";
import type { ConnectedAppsSearch } from "./connected-apps-search";

/** One app of the catalog, with this person's own state (apps/server/src/modules/integrations/plugins/composio/catalog.ts). */
export type CatalogApp = {
  slug: string;
  name: string;
  description: string;
  categories: { slug: string; name: string }[];
  toolsCount: number;
  noAuth: boolean;
  /** On the person's allowlist: bots may use it once it is connected. */
  allowed: boolean;
  connected: boolean;
};
export type CatalogCategory = { slug: string; name: string; count: number };
export type CatalogPage = {
  items: CatalogApp[];
  nextCursor: string | null;
  categories: CatalogCategory[];
  total: number;
};

const PLUGIN = "composio";
const api = pluginsApiFor("mine");

export const connectedAppsKey = ["connected-apps"] as const;

/** The catalog, a page at a time; text and category are asked of the server so a long list is never sent whole. */
export const connectedAppsQueries = {
  list: (search: ConnectedAppsSearch) =>
    infiniteQueryOptions({
      queryKey: [...connectedAppsKey, search],
      initialPageParam: undefined as string | undefined,
      queryFn: async ({ pageParam }) =>
        (
          await api.connect(PLUGIN, {
            action: "catalog",
            ...(search.q ? { query: search.q } : {}),
            ...(search.category ? { category: search.category } : {}),
            ...(pageParam ? { cursor: pageParam } : {}),
          })
        ).data as unknown as CatalogPage,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      retry: false,
    }),
};

/** Puts the app on the person's list, then asks Composio for the page where they sign in; the browser goes there. */
export async function connectApp(slug: string, allowed: boolean) {
  if (!allowed) await api.connect(PLUGIN, { action: "add", toolkit: slug });
  const r = await api.connect(PLUGIN, { action: "link", toolkit: slug });
  return r.authorizeUrl;
}

export const disconnectApp = (slug: string) =>
  api.connect(PLUGIN, { action: "unlink", toolkit: slug });
