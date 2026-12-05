import { afterAll, expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

// The allowlist is saved as a whole set, so the section must hold every page of it before it saves.
const win = setupDom();
const bot = (id: string, name: string) => ({
  id,
  name,
  kind: "specialist" as const,
  onboarded: true,
  avatar: null,
});
const [LEAD, ANA, BEA] = ["a1", "a2", "a3"].map(
  (n) => `00000000-0000-7000-8000-0000000000${n}`,
) as [string, string, string];
// A peer this screen has no row for (not in the bot list it was given).
const UNLISTED = "00000000-0000-7000-8000-0000000000ff";
const saved: string[][] = [];
const real = globalThis.fetch;
(globalThis as { fetch: unknown }).fetch = async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  if (init?.method === "PUT") {
    const ids = (JSON.parse(String(init.body)) as { peerBotIds: string[] }).peerBotIds;
    saved.push(ids);
    return Response.json({ peers: ids.map((id) => ({ id, name: id })) });
  }
  // The peer this screen has no row for is a bot the person cannot see.
  const answered = answerBots(url, [bot(LEAD, "Lead"), bot(ANA, "Ana"), bot(BEA, "Bea")]);
  if (answered) return answered;
  // One peer a page.
  const peers = [ANA, UNLISTED];
  const at = Number(url.searchParams.get("cursor") ?? 0);
  return Response.json({
    items: [{ id: peers[at], name: String(peers[at]) }],
    nextCursor: at + 1 < peers.length ? String(at + 1) : null,
  });
};
afterAll(() => {
  globalThis.fetch = real;
});

const { BotPeersSection } = await import("./bot-peers-section");

test("ticking a bot saves it beside every peer already there, also the ones on later pages", async () => {
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as never);
  const lead = bot(LEAD, "Lead");
  await act(async () =>
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <BotPeersSection bot={lead as never} />
      </QueryClientProvider>,
    ),
  );
  await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
  const boxes = [
    ...host.querySelectorAll('input[type="checkbox"]'),
  ] as unknown as HTMLInputElement[];
  expect(boxes.map((b) => b.checked)).toEqual([true, false]);
  await act(
    async () =>
      void boxes[1]!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await act(async () => void (await new Promise((r) => setTimeout(r, 30))));
  expect(saved).toEqual([[ANA, UNLISTED, BEA]]);
  await act(async () => root.unmount());
});
