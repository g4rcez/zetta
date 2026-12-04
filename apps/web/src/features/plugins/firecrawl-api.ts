import { queryOptions } from "@tanstack/react-query";

import { queryClient } from "@/lib/query-client";
import { call } from "../chat/chat-client";

/** The Firecrawl this server runs for the plugin's Local mode (`GET /api/services/firecrawl`). */
export type FirecrawlStatus = {
  may: "install" | "ask";
  phase: "idle" | "installing" | "removing";
  progress: { text: string; percent: number } | null;
  error: string | null;
  containers: "none" | "stopped" | "running";
  setUp: "yes" | "no";
  /** Only the person who runs the server gets it. */
  address: string;
  problem: string | null;
  requested: boolean;
};

export const firecrawlQueries = {
  status: () =>
    queryOptions({
      queryKey: ["services", "firecrawl"],
      queryFn: () => call<FirecrawlStatus>("/api/services/firecrawl/"),
      // The live "services" topic refetches too; this covers a connection that missed it.
      refetchInterval: (q) => (q.state.data && q.state.data.phase !== "idle" ? 3000 : false),
    }),
};

export const firecrawlApi = {
  async send(what: "install" | "remove" | "request") {
    await call(`/api/services/firecrawl/${what}`, "POST", {});
    await queryClient.invalidateQueries({ queryKey: ["services"] });
  },
};
