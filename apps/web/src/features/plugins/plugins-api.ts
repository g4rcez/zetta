import { queryOptions, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo } from "react";

import { t } from "@/i18n";
import { call, errorMessage, sendSealed } from "../chat/chat-client";
import { callPage, fetchAllPages } from "@/lib/page";
import { STATIC } from "@/lib/query-policy";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";

export type PluginField = {
  key: string;
  label: string;
  secret?: boolean;
  optional?: boolean;
  kind?: "text" | "password" | "url" | "textarea" | "select" | "languages";
  placeholder?: string;
  help?: string;
  options?: { value: string; label: string }[];
};
export type PluginMeta = {
  id: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  auth: "none" | "api-key" | "oauth";
  kind: "mcp" | "native";
  transport: "http" | "stdio" | null;
  fields: PluginField[];
  docsUrl: string | null;
  verified: boolean;
  notes: string | null;
  /** Numbered setup steps; empty when the plugin has none. */
  guide: string[];
  credentials: boolean;
  /** Ships with Zetta and needs no configuration. Not on by default: the person activates it and chooses the bots. */
  builtin?: boolean;
  tools: { name: string; description: string }[];
  /** Whose configurations of it the person has: their own (`private`), the team's, both or none. */
  installed: PluginSharing[];
};
/** `private`: your own configuration. `team`: the workspace's one, set up by the administrator and used by every member. */
export type PluginSharing = "private" | "team";
export type PluginScope = "mine" | "team";
export type InstalledPlugin = {
  id: string;
  serverId: string;
  hasSecret: boolean;
  sharing: PluginSharing;
};
/** One configuration of a plugin that a bot has switched on. */
export type BotPluginConfig = { id: string; scope: PluginScope };
export type PluginTest = {
  status: {
    state: "connected" | "needs-auth" | "error";
    detail?: string;
    info?: Record<string, unknown>;
  };
  tools: { name: string; description: string }[];
};

export type ToolAccess = {
  tools: { name: string; description: string }[];
  toolsMode: "all" | "selected";
  allowedTools: string[];
};

const CATEGORY_KEY = {
  monitoring: "plugins:category.monitoring",
  analytics: "plugins:category.analytics",
  cloud: "plugins:category.cloud",
  dev: "plugins:category.dev",
  productivity: "plugins:category.productivity",
  docs: "plugins:category.docs",
  browser: "plugins:category.browser",
  messaging: "plugins:category.messaging",
  social: "plugins:category.social",
  google: "plugins:category.google",
  security: "plugins:category.security",
  other: "plugins:category.other",
} as const;
/** The shown name of a catalog category; one this app does not know is shown as the server names it. */
export const categoryName = (category: string) =>
  Object.hasOwn(CATEGORY_KEY, category)
    ? t(CATEGORY_KEY[category as keyof typeof CATEGORY_KEY])
    : category;

const at = (path: string, scope: PluginScope) => (scope === "team" ? `${path}?scope=team` : path);

/** The plugin API for one configuration: the user's own (`mine`) or the workspace's (`team`). */
export const pluginsApiFor = (scope: PluginScope) => ({
  // Whole: both are a view of the server's fixed registry, grouped on one page.
  catalog: () => fetchAllPages<PluginMeta>("/api/plugins/catalog"),
  installed: () => fetchAllPages<InstalledPlugin>("/api/plugins"),
  install: (id: string, config: Record<string, string>, botIds: string[]) =>
    sendSealed(`plugin.install:${id}`, { config }, (sealed) =>
      call(at("/api/plugins", scope), "POST", { id, sealed, botIds }),
    ),
  remove: (id: string) => call(at(`/api/plugins/${id}`, scope), "DELETE"),
  configure: (id: string, config: Record<string, string>) =>
    sendSealed(`plugin.configure:${id}`, { config }, (sealed) =>
      call<{ plugin: { id: string; changed: boolean } }>(
        at(`/api/plugins/${id}/config`, scope),
        "PUT",
        { sealed },
      ),
    ).then((r) => r.plugin),
  test: (id: string) => call<PluginTest>(at(`/api/plugins/${id}/test`, scope), "POST", {}),
  connect: (id: string, options?: Record<string, unknown>) =>
    call<{
      authorizeUrl?: string;
      qrDataUrl?: string;
      message?: string;
      data?: Record<string, unknown>;
    }>(at(`/api/plugins/${id}/connect`, scope), "POST", options ? { options } : {}),
  /** Finishes a sign-in whose redirect could not load (Google "Desktop app" client): `url` is the address the user pasted. */
  complete: (id: string, url: string) =>
    call<{ ok: true }>(at(`/api/plugins/${id}/complete`, scope), "POST", { url }),
  /** `options.account` disconnects one account of a plugin that has several (Google); without it everything is disconnected. */
  disconnect: (id: string, options?: Record<string, unknown>) =>
    call(at(`/api/plugins/${id}/disconnect`, scope), "POST", options ? { options } : {}),
  /** Which configuration of each plugin a bot uses. Whole: it is a switch per installed plugin. */
  botPlugins: (botId: string) => fetchAllPages<BotPluginConfig>(`/api/bots/${botId}/plugins`),
  /** `configs` of every bot that uses a plugin, by bot id. */
  bindings: () =>
    call<{ bots: Record<string, BotPluginConfig[]> }>("/api/plugins/bindings").then((r) => r.bots),
  // Whole: the allow list is saved as one set, so the person must see every tool it can name.
  toolAccess: async (botId: string, serverId: string): Promise<ToolAccess> => {
    const path = `/api/bots/${botId}/integrations/${serverId}/tools`;
    type Tool = ToolAccess["tools"][number];
    const first = await callPage<Tool, Pick<ToolAccess, "toolsMode" | "allowedTools">>(path, {
      limit: PAGE_LIMIT_MAX,
    });
    const tools = first.nextCursor ? await fetchAllPages<Tool>(path) : first.items;
    return { tools, toolsMode: first.toolsMode, allowedTools: first.allowedTools };
  },
  setToolAccess: (
    botId: string,
    serverId: string,
    v: Pick<ToolAccess, "toolsMode" | "allowedTools">,
  ) =>
    call<Pick<ToolAccess, "toolsMode" | "allowedTools">>(
      `/api/bots/${botId}/integrations/${serverId}/tools`,
      "PUT",
      v,
    ),
  setBound: (botId: string, id: string, on: boolean) =>
    call(at(`/api/bots/${botId}/plugins/${id}`, scope), on ? "PUT" : "DELETE", on ? {} : undefined),
});
export const pluginsApi = pluginsApiFor("mine");

const ScopeContext = createContext<PluginScope>("mine");
/** Everything below it talks to this configuration of the plugin (the page's Individual / Shared switch). */
export const PluginScopeProvider = ScopeContext.Provider;
export const usePluginScope = () => useContext(ScopeContext);
/** The plugin API for the configuration the page is showing. */
export function usePluginApi() {
  const scope = useContext(ScopeContext);
  return useMemo(() => pluginsApiFor(scope), [scope]);
}

/** Every plugin read has one key under `["plugins"]`: invalidate that prefix after an install, a removal or a setting change. */
export const pluginsQueries = {
  catalog: () =>
    queryOptions({
      queryKey: ["plugins", "catalog"],
      queryFn: () => pluginsApi.catalog(),
      ...STATIC,
    }),
  installed: () =>
    queryOptions({
      queryKey: ["plugins", "installed"],
      queryFn: () => pluginsApi.installed(),
      ...STATIC,
    }),
  /** The plugins one bot uses. The answer does not depend on the page's Individual / Shared switch. */
  botPlugins: (botId: string) =>
    queryOptions({
      queryKey: ["plugins", "bots", botId],
      queryFn: () => pluginsApi.botPlugins(botId),
    }),
  /** Every bot's plugins at once, for a page that lists all the bots. */
  bindings: () =>
    queryOptions({
      queryKey: ["plugins", "bindings"],
      queryFn: () => pluginsApi.bindings(),
    }),
  toolAccess: (botId: string, serverId: string) =>
    queryOptions({
      queryKey: ["plugins", "bots", botId, "tools", serverId],
      queryFn: () => pluginsApi.toolAccess(botId, serverId),
    }),
};

/** Shows a saved on / off switch at once, without a second request. */
export function setBoundInCache(
  qc: QueryClient,
  botId: string,
  id: string,
  scope: PluginScope,
  on: boolean,
) {
  const switched = (before: BotPluginConfig[]) => {
    const configs = before.filter((c) => !(c.id === id && c.scope === scope));
    if (on) configs.push({ id, scope });
    return configs;
  };
  qc.setQueryData<BotPluginConfig[]>(
    pluginsQueries.botPlugins(botId).queryKey,
    (old) => old && switched(old),
  );
  qc.setQueryData<Awaited<ReturnType<typeof pluginsApi.bindings>>>(
    pluginsQueries.bindings().queryKey,
    (old) => old && { ...old, [botId]: switched(old[botId] ?? []) },
  );
}

/** Catalog + the user's installed plugins. */
export function usePlugins(onError: (m: string) => void) {
  const qc = useQueryClient();
  const catalog = useQuery(pluginsQueries.catalog());
  const installed = useQuery(pluginsQueries.installed());
  const error = catalog.error ?? installed.error;
  useEffect(() => {
    if (error) onError(errorMessage(error));
    // `onError` is usually an inline function; the message only matters when the error changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);
  const reload = useCallback(() => qc.invalidateQueries({ queryKey: ["plugins"] }), [qc]);
  return { catalog: catalog.data, installed: installed.data, reload };
}
