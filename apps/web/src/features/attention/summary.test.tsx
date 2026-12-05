import { expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

import { setupDom } from "../skills/dom-env";

const win = setupDom();

const BOT = "01a19da2-3c92-783a-b90d-c35975f3c60c";
const reads: string[] = [];
globalThis.fetch = (async (input: URL | string) => {
  const url = new URL(String(input));
  reads.push(`${url.pathname}${url.search}`);
  if (url.pathname === "/api/catch-up/summary")
    return Response.json({ count: 121, byBot: { [BOT]: 107 } });
  if (url.pathname === "/api/attention/summary")
    return Response.json({ summary: { open: 3, unread: 1, acknowledged: 0 } });
  if (url.pathname === "/api/discussions/running") return Response.json({ running: 2 });
  if (url.pathname === "/api/routines/unread")
    return Response.json({ count: 130, conversationIds: [] });
  // One page of a longer queue.
  return Response.json({ items: [], nextCursor: "more" });
}) as typeof fetch;

test("past one page of the queue, the badges still count all of it", async () => {
  const { createRoot } = await import("react-dom/client");
  const { queryClient } = await import("@/lib/query-client");
  const { useAttentionSummary, useBotAttention, useRoutineUnread, useRunningDiscussions } =
    await import("./summary");
  function Badges() {
    const waiting = useAttentionSummary();
    const mine = useBotAttention().get(BOT);
    return (
      <p>
        {`waiting ${waiting?.unread} bot ${mine?.open} routines ${useRoutineUnread()} rooms ${useRunningDiscussions()}`}
      </p>
    );
  }
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Badges />
      </QueryClientProvider>,
    ),
  );
  for (let i = 0; i < 40 && !host.textContent?.includes("121"); i++)
    await act(async () => void (await new Promise((r) => setTimeout(r, 25))));
  expect(host.textContent).toBe("waiting 121 bot 107 routines 130 rooms 2");
  // The queue is read for its alerts only, and never for a number.
  expect(reads).toContain("/api/catch-up?sort=recent&limit=100");
  await act(async () => root.unmount());
  queryClient.clear();
});
