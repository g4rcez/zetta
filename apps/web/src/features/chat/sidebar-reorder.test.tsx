import { afterAll, afterEach, expect, test } from "bun:test";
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
const BOB = "01a19da2-3c92-783a-b90d-c35975f3c604";
const bot = (id: string, name: string, over: object = {}) => ({
  id,
  name,
  kind: "specialist",
  description: "",
  visibility: "team",
  canEdit: false,
  onboarded: true,
  ...over,
});

let pinned: string[] = [];
let saved: unknown[] = [];
const realFetch = globalThis.fetch;
let finished = false;
afterAll(() => void (finished = true));
const fake = (async (input: URL | Request | string, init?: RequestInit) => {
  if (finished) return (globalThis.fetch === fake ? realFetch : globalThis.fetch)(input, init);
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname === "/api/preferences") {
    if (init?.method === "PATCH") saved.push(JSON.parse(String(init.body)));
    return Response.json({ preferences: { sidebarBots: pinned, botOrder: [] } });
  }
  const answered = answerBots(
    url,
    [
      bot(CHIEF, "Zetta", { kind: "chief", canEdit: true }),
      bot(DEV, "Dev Bot"),
      bot(ANA, "Ana"),
      bot(BOB, "Bob"),
    ],
    { method: init?.method },
  );
  if (answered) return answered;
  if (url.pathname === "/api/conversations") return Response.json({ items: [], nextCursor: null });
  if (url.pathname === "/api/conversations/bots") return Response.json({ bots: {} });
  return Response.json({ folders: [], statuses: [], teams: [], items: [] });
}) as typeof fetch;
globalThis.fetch = fake;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
  pinned = [];
  saved = [];
});
const settle = (ms = 80) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

async function mount(query = "") {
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
              <SidebarBots query={query} botId={undefined} onBot={() => {}} onNewChat={() => {}} />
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
}

const rows = (host: HTMLElement) => [...host.querySelectorAll("button[data-chat-row]")];
const names = (host: HTMLElement) =>
  rows(host).map((r) => r.querySelector("span.truncate")?.childNodes[0]?.textContent);
const rowOf = (host: HTMLElement, name: string) => rows(host)[names(host).indexOf(name)]!;
const altArrow = async (el: Element, key: "ArrowUp" | "ArrowDown") => {
  await act(
    async () =>
      void el.dispatchEvent(
        new win.KeyboardEvent("keydown", { key, altKey: true, bubbles: true }) as never,
      ),
  );
  // The preference is saved after a short pause.
  await settle(600);
};
const click = async (el: unknown) => {
  await act(
    async () =>
      void (el as Element).dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle(60);
};
const items = () => [...win.document.querySelectorAll('[role="menuitem"]')];
const item = (text: string) => items().find((e) => e.textContent?.trim() === text);
const menu = async (host: HTMLElement, name: string) => {
  await click(host.querySelector(`button[aria-label="Actions for ${name}"]`));
  return items().map((e) => e.textContent?.trim());
};

test("Alt+Down moves a bot one place, saves the order and says where it landed", async () => {
  const host = await mount();
  expect(names(host)).toEqual(["Zetta", "Dev Bot", "Ana", "Bob"]);
  await altArrow(rowOf(host, "Dev Bot"), "ArrowDown");
  expect(names(host)).toEqual(["Zetta", "Ana", "Dev Bot", "Bob"]);
  expect(saved).toEqual([{ botOrder: [ANA, DEV, BOB] }]);
  expect(host.querySelector('p[role="status"]')!.textContent).toBe(
    "Dev Bot moved to position 2 of 3",
  );
});

test("pinned bots are reordered among themselves, from the row menu too", async () => {
  pinned = [ANA, BOB];
  const host = await mount();
  expect(names(host)).toEqual(["Zetta", "Ana", "Bob", "Dev Bot"]);
  expect(await menu(host, "Bob")).toContain("Move up");
  await click(item("Move up"));
  await settle(600);
  expect(saved).toEqual([{ sidebarBots: [BOB, ANA] }]);
  expect(names(host)).toEqual(["Zetta", "Bob", "Ana", "Dev Bot"]);
});

test("the chief stays first: it has no move, and a bot cannot go above it", async () => {
  const host = await mount();
  expect(await menu(host, "Zetta")).not.toContain("Move down");
  await click(win.document.body);
  await altArrow(rowOf(host, "Dev Bot"), "ArrowUp");
  await altArrow(rowOf(host, "Zetta"), "ArrowDown");
  expect(names(host)).toEqual(["Zetta", "Dev Bot", "Ana", "Bob"]);
  expect(saved).toEqual([]);
});

test("a search lists a part of the bots, so nothing can be moved in it", async () => {
  const host = await mount("b");
  expect(await menu(host, "Bob")).not.toContain("Move up");
  await altArrow(rowOf(host, "Bob"), "ArrowUp");
  expect(saved).toEqual([]);
});
