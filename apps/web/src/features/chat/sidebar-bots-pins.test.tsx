import { afterEach, expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const CHIEF = "01a19da2-3c92-783a-b90d-c35975f3c601";
const DEV = "01a19da2-3c92-783a-b90d-c35975f3c602";
const ANA = "01a19da2-3c92-783a-b90d-c35975f3c603";
const bot = (id: string, name: string, over: object = {}) => ({
  id,
  name,
  kind: "specialist",
  description: `${name} helps`,
  visibility: "team",
  canEdit: false,
  version: 1,
  onboarded: true,
  harness: "claude",
  model: null,
  personality: "",
  instructions: "",
  ...over,
});

type Chat = { botId: string; updatedAt: string; preview: { asks?: true } };
let pinned: string[] = [];
let chats: Chat[] = [];
let saved: unknown[] = [];
/** What `GET /api/conversations/bots` answers for these chats, given in list order. */
const byBot = (all: Chat[]) =>
  Object.fromEntries(
    [...new Set(all.map((c) => c.botId))].map((botId) => {
      const own = all.filter((c) => c.botId === botId);
      return [
        botId,
        { activeAt: own[0]!.updatedAt, latest: own[0], asking: own.find((c) => c.preview.asks) },
      ];
    }),
  );
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  if (url.pathname === "/api/preferences") {
    if (method === "PATCH") saved.push(JSON.parse(String(init?.body)));
    return Response.json({ preferences: { sidebarBots: pinned, botOrder: [] } });
  }
  const answered = answerBots(
    url,
    [
      bot(CHIEF, "Zetta", { kind: "chief", canEdit: true }),
      bot(DEV, "Dev Bot"),
      bot(ANA, "Ana", { canEdit: true }),
    ],
    { method },
  );
  if (answered) return answered;
  // No chat is on the first page of the list: the rows come from the server's per-bot answer alone.
  if (url.pathname === "/api/conversations")
    return Response.json({ items: [], nextCursor: "more" });
  if (url.pathname === "/api/conversations/bots") return Response.json({ bots: byBot(chats) });
  return Response.json({ folders: [], statuses: [], teams: [], items: [] });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
  pinned = [];
  saved = [];
  chats = [];
});
const settle = (ms = 80) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const mount = async (open?: string) => {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { SidebarDataProvider } = await import("./sidebar-data");
  const { SidebarBots } = await import("./sidebar-bots");
  const { PreferencesProvider } = await import("../preferences/preferences");
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <PreferencesProvider>
            <SidebarDataProvider>
              <SidebarBots query="" botId={open} onBot={() => {}} onNewChat={() => {}} />
            </SidebarDataProvider>
          </PreferencesProvider>
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();
  mounted.push(() => act(async () => root.unmount()));
  return host as unknown as HTMLElement;
};
const names = (host: HTMLElement) =>
  // The first truncated line of a row is the name; the second is the last message.
  [...host.querySelectorAll("button[data-chat-row]")].map(
    (row) => row.querySelector("span.truncate")?.childNodes[0]?.textContent,
  );
const click = async (target: unknown) => {
  const el = target as Element;
  await act(
    async () => void el.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle(60);
};

test("every bot is listed, with the pinned ones right under the chief", async () => {
  pinned = [ANA];
  const host = await mount();
  expect(names(host)).toEqual(["Zetta", "Ana", "Dev Bot"]);
});

test("with nothing pinned every bot is listed in the sidebar's own order", async () => {
  const host = await mount();
  expect(names(host)).toEqual(["Zetta", "Dev Bot", "Ana"]);
  // Nothing is left out, so there is no way to "the rest" and nothing to choose.
  expect(host.textContent).not.toContain("All bots");
  expect(host.querySelector('button[aria-label="Choose bots"]')).toBeNull();
});

const menuTexts = async (host: HTMLElement, name: string) => {
  await click(host.querySelector(`button[aria-label="Actions for ${name}"]`));
  return [...win.document.querySelectorAll('[role="menuitem"]')].map((e) => e.textContent?.trim());
};
const item = (text: string) =>
  [...win.document.querySelectorAll('[role="menuitem"]')].find(
    (e) => e.textContent?.trim() === text,
  );

test("a bot can be pinned to the top from its row, even one the person does not own", async () => {
  const host = await mount();
  expect(await menuTexts(host, "Ana")).toContain("Pin to top");
  await click(item("Pin to top"));
  await settle(520);
  expect(saved).toEqual([{ sidebarBots: [ANA] }]);
});

test("a pinned bot can be unpinned, and it stays in the list", async () => {
  pinned = [ANA];
  const host = await mount();
  expect(await menuTexts(host, "Ana")).toContain("Unpin");
  await click(item("Unpin"));
  await settle(520);
  expect(saved).toEqual([{ sidebarBots: [] }]);
  expect(names(host)).toContain("Ana");
});

test("the chief cannot be pinned: it is always first", async () => {
  const host = await mount();
  const texts = await menuTexts(host, "Zetta");
  expect(texts).not.toContain("Pin to top");
  expect(texts).not.toContain("Unpin");
});

test("the row menu offers Delete bot only for a bot the person owns; never for the chief or someone else's bot", async () => {
  const host = await mount();
  expect(await menuTexts(host, "Ana")).toContain("Delete bot");
  await click(win.document.body);
  expect(await menuTexts(host, "Dev Bot")).not.toContain("Delete bot");
  expect(await menuTexts(host, "Zetta")).not.toContain("Delete bot");
});

const chat = (id: string, botId: string, asks?: true) => ({
  id,
  botId,
  title: id,
  updatedAt: "2026-12-04T10:00:00.000Z",
  preview: { role: "assistant", botId, text: `last of ${id}`, ...(asks && { asks }) },
});

test("a bot with an unanswered question says it is your turn and its row shows that chat", async () => {
  // Newest first: the question sits in the older chat.
  chats = [chat("newer", DEV), chat("older", DEV, true), chat("other", ANA)];
  const host = await mount();
  const row = (name: string) =>
    [...host.querySelectorAll("button[data-chat-row]")].find((r) => r.textContent?.includes(name))!;
  expect(row("Dev Bot").textContent).toContain("Your turn");
  expect(row("Dev Bot").textContent).toContain("last of older");
  expect(row("Ana").textContent).not.toContain("Your turn");
});
