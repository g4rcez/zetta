import { queryOptions } from "@tanstack/react-query";

import { callPage, pageInfiniteOptions } from "@/lib/page";
import { call } from "../chat/chat-client";

export type InboundFilter = { direct: boolean; groups: boolean; chats: string[] };
export type InboundRoute = {
  id: string;
  botId: string;
  botName: string;
  pluginId: string;
  label: string;
  enabled: boolean;
  filter: InboundFilter;
  pollEverySeconds: number;
  lastPolledAt: string | null;
  lastError: string;
};
export type InboundOption = {
  pluginId: string;
  name: string;
  label: string;
  bound: boolean;
  route: InboundRoute | null;
};

export const inboundApi = {
  /** One channel of a bot, by name: none when the person does not have it. */
  forPlugin: (botId: string, pluginId: string) =>
    callPage<InboundOption>(`/api/bots/${botId}/inbound`, { plugin: pluginId }).then(
      (r) => r.items,
    ),
  set: (
    botId: string,
    pluginId: string,
    v: { enabled: boolean; filter: InboundFilter; pollEverySeconds?: number },
  ) =>
    call<{ route: InboundRoute }>(`/api/bots/${botId}/inbound/${pluginId}`, "PUT", v).then(
      (r) => r.route,
    ),
  remove: (botId: string, pluginId: string) =>
    call<{ route: InboundRoute }>(`/api/bots/${botId}/inbound/${pluginId}`, "DELETE").then(
      (r) => r.route,
    ),
  pollNow: (routeId: string) =>
    call<{ added: number; route: InboundRoute }>(`/api/inbound/routes/${routeId}/poll`, "POST", {}),
};

/** Keys nest under `["bots", botId, "inbound"]`: invalidate that prefix after a route changes. */
export const inboundQueries = {
  forBot: (botId: string) =>
    pageInfiniteOptions<InboundOption>(["bots", botId, "inbound"], `/api/bots/${botId}/inbound`),
  forPlugin: (botId: string, pluginId: string) =>
    queryOptions({
      queryKey: ["bots", botId, "inbound", "plugin", pluginId],
      queryFn: () => inboundApi.forPlugin(botId, pluginId),
    }),
};
