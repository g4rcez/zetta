// Remote AG-UI agents a bot can run on (Studio > Accounts). The authorization header goes out sealed and never comes back.
import { queryOptions } from "@tanstack/react-query";
import { AGUI_HEADER_PURPOSE } from "@zetta/core/agui";

import { STATIC } from "@/lib/query-policy";
import { call, sendSealed } from "../chat/chat-client";

export type AguiAgent = {
  id: string;
  name: string;
  url: string;
  /** What it is built on, as the person wrote it. Empty: not said. */
  framework: string;
  createdAt: number;
};

/** What an edit does to the saved header. */
export type AguiHeaderChange =
  | { action: "keep" }
  | { action: "remove" }
  | { action: "replace"; value: string };

export const aguiQueries = {
  list: () =>
    queryOptions({
      queryKey: ["agui-agents"],
      queryFn: async () => (await call<{ items: AguiAgent[] }>("/api/agui-agents")).items,
      ...STATIC,
    }),
};

export const aguiApi = {
  async register(v: { name: string; url: string; framework: string; header: string }) {
    const body = { name: v.name, url: v.url, framework: v.framework };
    return v.header
      ? sendSealed(AGUI_HEADER_PURPOSE, { secret: v.header }, (sealed) =>
          call<{ agent: AguiAgent }>("/api/agui-agents", "POST", { ...body, sealed }),
        )
      : call<{ agent: AguiAgent }>("/api/agui-agents", "POST", body);
  },
  /**
   * Changes an agent in place (bots that run on it keep it). `header`: `keep` leaves the saved one, `remove` deletes it, `replace`
   * sends `value` sealed, like at registration.
   */
  async update(
    id: string,
    v: { name: string; url: string; framework: string; header: AguiHeaderChange },
  ) {
    const body = { name: v.name, url: v.url, framework: v.framework };
    const path = `/api/agui-agents/${id}`;
    const h = v.header;
    return h.action === "replace"
      ? sendSealed(AGUI_HEADER_PURPOSE, { secret: h.value }, (sealed) =>
          call<{ agent: AguiAgent }>(path, "PATCH", { ...body, header: "replace", sealed }),
        )
      : call<{ agent: AguiAgent }>(path, "PATCH", { ...body, header: h.action });
  },
  remove: (id: string) => call<{ id: string }>(`/api/agui-agents/${id}`, "DELETE"),
};

/** How an agent reads in a list: its name, then what it is built on. */
export const agentLabel = (a: Pick<AguiAgent, "name" | "framework">) =>
  a.framework ? `${a.name} · ${a.framework}` : a.name;
