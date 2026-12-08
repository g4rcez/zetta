import { afterAll, afterEach, expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
// Bun runs every test file in one process: these two are put back when this file is done. A `localStorage` left here would hand the drafts
// this page saves to the next file that renders a message box.
const savedGlobals = ["scrollTo", "localStorage"].map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
);
afterAll(() => {
  for (const [key, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});
Object.assign(globalThis, { scrollTo: () => {}, localStorage: win.localStorage });
Object.assign(win, {
  matchMedia: (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  }),
});

const BOT = "01a19da2-3c92-783a-b90d-c35975f3c6b1";
const OLD = "01a19da2-3c92-783a-b90d-c35975f3c6c1";
const NEXT = "01a19da2-3c92-783a-b90d-c35975f3c6c2";
const RECENT = "01a19da2-3c92-783a-b90d-c35975f3c6c3";

type Chat = { id: string; botId: string; title: string; updatedAt: string; favorite?: boolean };
const chat = (id: string, title: string): Chat => ({
  id,
  botId: BOT,
  title,
  updatedAt: "2026-11-01T10:00:00Z",
});
/** The chat the address opens is on no loaded page: only `GET /api/conversations/:id` knows it. */
let old = chat(OLD, "Far down the list");
let calls: string[] = [];
let lastBody: unknown;

globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  calls.push(`${method} ${url.pathname}${url.search}`);
  const answered = answerBots(
    url,
    [{ id: BOT, kind: "chief", name: "Zetta", canEdit: true, onboarded: true }],
    { method },
  );
  if (answered) return answered;
  if (url.pathname === "/api/conversations/bots") {
    const latest = chat(RECENT, "Latest");
    return Response.json({ bots: { [BOT]: { activeAt: latest.updatedAt, latest } } });
  }
  if (url.pathname === "/api/conversations")
    return Response.json({
      items: url.searchParams.has("botId")
        ? [chat(NEXT, "Next of the bot")]
        : [chat(RECENT, "Latest")],
      nextCursor: "more",
    });
  if (url.pathname === `/api/conversations/${OLD}`) {
    if (method === "PATCH") {
      lastBody = JSON.parse(String(init?.body));
      old = { ...old, ...(lastBody as Partial<Chat>) };
      return Response.json({ conversation: old });
    }
    return Response.json({ conversation: { ...old, listing: "listed", preview: null } });
  }
  if (url.pathname === `/api/conversations/${NEXT}`)
    return Response.json({
      conversation: { ...chat(NEXT, "Next of the bot"), listing: "listed", preview: null },
    });
  if (url.pathname.endsWith("/messages")) return Response.json({ items: [], nextCursor: null });
  if (url.pathname === "/api/folders") return Response.json({ items: [], nextCursor: null });
  return Response.json({ error: { code: "TEST", message: "not mocked" } }, { status: 404 });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
  win.document.body.innerHTML = "";
  win.localStorage.clear();
  old = chat(OLD, "Far down the list");
  calls = [];
});
const settle = (ms = 100) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

async function mount(path: string) {
  const {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    Outlet,
    RouterProvider,
  } = await import("@tanstack/react-router");
  const { SidebarDataProvider } = await import("./sidebar-data");
  const { PreferencesProvider } = await import("../preferences/preferences");
  const { ChatPage } = await import("./chat-page");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <PreferencesProvider>
          <SidebarDataProvider>
            <Outlet />
          </SidebarDataProvider>
        </PreferencesProvider>
      </QueryClientProvider>
    ),
  });
  const auth = createRoute({ getParentRoute: () => root, id: "_auth" });
  const page = createRoute({
    getParentRoute: () => auth,
    path: "chat/{-$chatId}",
    component: ChatPage,
  });
  const router = createRouter({
    routeTree: root.addChildren([auth.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const dom = createRoot(host as unknown as Element);
  await act(async () => dom.render(<RouterProvider router={router as never} />));
  await settle();
  await settle();
  mounted.push(() => act(async () => dom.unmount()));
  return { host: host as unknown as HTMLElement, router };
}

const press = (el: unknown) =>
  act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      (el as Element).dispatchEvent(
        new win.MouseEvent(type, { bubbles: true, button: 0 }) as unknown as Event,
      );
  });
const byLabel = (label: string) =>
  win.document.querySelector(`[aria-label="${label}"]`) as unknown as HTMLElement | null;
const menuItem = (text: string) =>
  [...win.document.querySelectorAll('[role="menuitem"]')].find(
    (e) => e.textContent?.trim() === text,
  );
const button = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

test("a chat beyond the first page opens by its address, with its title and actions", async () => {
  const { host } = await mount(`/chat/${OLD}`);
  expect(calls).toContain(`GET /api/conversations/${OLD}`);
  expect(host.textContent).toContain("Far down the list");
  expect(byLabel("Actions for Far down the list")).not.toBeNull();
});

test("a bare /chat returns to the last chat even when it is on no loaded page", async () => {
  win.localStorage.setItem("zetta:last-chat", OLD);
  const { router } = await mount("/chat");
  await settle();
  expect(router.state.location.pathname).toBe(`/chat/${OLD}`);
});

test("favoriting and renaming a chat read by id show at once and are sent", async () => {
  const { host } = await mount(`/chat/${OLD}`);
  await press(byLabel("Add to favorites"));
  await settle();
  expect(lastBody).toEqual({ favorite: true });
  expect(byLabel("Remove from favorites")).not.toBeNull();
  await press(byLabel("Actions for Far down the list"));
  await press(menuItem("Rename"));
  const input = host.querySelector('input[aria-label="Chat name"]') as HTMLInputElement;
  input.value = "Renamed";
  await act(async () => {
    input.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event,
    );
  });
  await settle();
  expect(lastBody).toEqual({ title: "Renamed" });
  expect(byLabel("Actions for Renamed")).not.toBeNull();
});

test("deleting opens the bot's next chat, and Undo brings it back without a delete", async () => {
  const { host, router } = await mount(`/chat/${OLD}`);
  await press(byLabel("Actions for Far down the list"));
  await press(menuItem("Delete"));
  await settle();
  expect(router.state.location.pathname).toBe(`/chat/${NEXT}`);
  await press(button(host, "Undo"));
  await settle();
  expect(router.state.location.pathname).toBe(`/chat/${OLD}`);
  expect(byLabel("Actions for Far down the list")).not.toBeNull();
  expect(calls.filter((c) => c.startsWith("DELETE"))).toEqual([]);
});
