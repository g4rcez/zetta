import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";
import { useEffect } from "react";

import { queryClient } from "@/lib/query-client";
import { pollEvery } from "@/lib/query-policy";
import { ApiError, chatClient, type BotStatusEntry } from "../chat/chat-client";
import { isUuid } from "../shared/search-params";

/**
 * Every bot status on screen (sidebar, header, mentions) reads one cache entry, which holds the bots being shown: each component says
 * which bot it shows, and one read asks for all of them (a page of ids at a time).
 * It polls every 5s while the tab is visible and again as soon as the tab is visible (window focus).
 */
const POLL_MS = 5_000;
const STATUS_KEY = ["bots", "status"] as const;
type Read = { asked: string[]; items: BotStatusEntry[] };

/** The bots on screen, with how many components show each. */
const watched = new Map<string, number>();

async function readStatuses(): Promise<Read> {
  // Every component of one render has said its bot by the next turn of the event loop.
  await new Promise((done) => setTimeout(done, 0));
  const asked = [...watched.keys()];
  const pages = await Promise.all(
    Array.from({ length: Math.ceil(asked.length / PAGE_LIMIT_MAX) }, (_, i) =>
      chatClient.botStatuses(asked.slice(i * PAGE_LIMIT_MAX, (i + 1) * PAGE_LIMIT_MAX)),
    ),
  );
  return { asked, items: pages.flat() };
}

let again = false;
/** A bot appeared that the last read did not ask for: one new read for all that appeared together. */
function readAgain(qc: QueryClient) {
  if (again) return;
  again = true;
  setTimeout(() => {
    again = false;
    void qc.invalidateQueries({ queryKey: STATUS_KEY, exact: true });
  }, 0);
}

/** Asks for fresh statuses now (a turn started or ended). Nothing happens when no component shows a status. */
export const refreshBotStatus = () =>
  queryClient.invalidateQueries({ queryKey: STATUS_KEY, exact: true });

/** The last status read of one bot, for an event handler. */
export const lastBotStatus = (botId: string): BotStatusEntry | undefined =>
  queryClient.getQueryData<Read>(STATUS_KEY)?.items.find((s) => s.botId === botId);

/** The status of one bot, or undefined until the first answer arrives (no dot is shown then). */
export function useBotStatus(botId: string | undefined): BotStatusEntry | undefined {
  const qc = useQueryClient();
  const id = isUuid(botId) ? botId : undefined;
  useEffect(() => {
    if (!id) return;
    watched.set(id, (watched.get(id) ?? 0) + 1);
    return () => {
      const left = watched.get(id)! - 1;
      if (left) watched.set(id, left);
      else watched.delete(id);
    };
  }, [id]);
  const { data } = useQuery({
    queryKey: STATUS_KEY,
    queryFn: readStatuses,
    enabled: !!id,
    // A signed-out answer is final; any other failure keeps the last known status (a stale dot beats a missing one).
    refetchInterval: (q) =>
      q.state.error instanceof ApiError && q.state.error.status === 401
        ? false
        : pollEvery(POLL_MS, POLL_MS, true),
    select: (read: Read) => ({
      entry: read.items.find((s) => s.botId === id),
      asked: !id || read.asked.includes(id),
    }),
  });
  const missing = data?.asked === false;
  useEffect(() => {
    if (missing) readAgain(qc);
  }, [missing, id, qc]);
  return data?.entry;
}
