import { queryOptions } from "@tanstack/react-query";
import type { EngineInstallRights } from "@zetta/core/engine-install";

import { queryClient } from "@/lib/query-client";
import { call } from "../chat/chat-client";

// Under ["harnesses"], so the live "engines" topic and a new account refetch it with the readiness it goes with.
export const engineInstallQueries = {
  rights: () =>
    queryOptions({
      queryKey: ["harnesses", "requests"],
      queryFn: () => call<EngineInstallRights>("/api/harnesses/requests"),
    }),
};

const send = async (engine: string, what: "install" | "request") => {
  await call(`/api/harnesses/${encodeURIComponent(engine)}/${what}`, "POST", {});
  await queryClient.invalidateQueries({ queryKey: ["harnesses"] });
};

export const engineInstallApi = {
  /** Starts the download on the server; readiness says how it goes. */
  install: (engine: string) => send(engine, "install"),
  /** Puts a card in the administrator's Catch up. */
  request: (engine: string) => send(engine, "request"),
};
