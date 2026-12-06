import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
import { act } from "react";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
// Browser features this page uses that the test window lacks. They are set while this file runs only: other files
// read the same globals to decide what to draw.
const globals = globalThis as Record<string, unknown>;
const saved: Record<string, unknown> = {};
const fakes: Record<string, unknown> = {
  scrollTo: () => {},
  matchMedia: () => ({ matches: true }),
  IntersectionObserver: class {
    observe() {}
    disconnect() {}
    unobserve() {}
  },
};
beforeAll(() => {
  for (const [key, value] of Object.entries(fakes)) {
    saved[key] = globals[key];
    globals[key] = value;
  }
});
afterAll(() => {
  for (const key of Object.keys(fakes)) {
    if (saved[key] === undefined) delete globals[key];
    else globals[key] = saved[key];
  }
});

let navMode: "simple" | "full" = "simple";
const BOT = {
  id: "00000000-0000-7000-8000-0000000000a1",
  kind: "specialist",
  name: "Tess",
  role: "",
  description: "Answers billing questions.",
  harness: "claude-code",
  model: null,
  fallbackHarness: null,
  fallbackModel: null,
  version: 1,
  canEdit: true,
  visibility: "team",
  onboarded: true,
  contextBytes: null,
  summaryMode: "chief",
};
// Before anything that loads the auth client: it keeps the `fetch` it finds at load time.
globalThis.fetch = (async (input: URL | string) => {
  const url = new URL(String(input), "http://localhost");
  const answered = answerBots(url, [BOT]);
  if (answered) return answered;
  if (url.pathname.includes("preferences")) return Response.json({ preferences: { navMode } });
  if (url.pathname === "/api/folders") return Response.json({ items: [], nextCursor: null });
  // Every other section loads its own data; an error keeps each one on its loading line.
  return Response.json({ error: { code: "TEST", message: "not mocked" } }, { status: 500 });
}) as unknown as typeof fetch;

const roots: { unmount: () => void }[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  win.document.body.replaceChildren();
  win.localStorage.clear();
});
const settle = (ms = 120) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

async function mount(mode: "simple" | "full") {
  navMode = mode;
  const { createRoot } = await import("react-dom/client");
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { SidebarDataProvider } = await import("./sidebar-data");
  const { PreferencesProvider } = await import("../preferences/preferences");
  const { BotSettingsPage } = await import("./bot-settings");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <PreferencesProvider>
            <SidebarDataProvider>
              <BotSettingsPage botId={BOT.id} />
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
  roots.push(root);
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();
  return host as unknown as Element;
}

const anchor = (host: Element, id: string) =>
  host.querySelector(`#${id}`) as unknown as HTMLElement;
const foldIn = (el: HTMLElement) =>
  Array.from(el.children).find((c) => c.tagName === "DETAILS") as unknown as
    | HTMLDetailsElement
    | undefined;

test("simple view: Chat memory starts folded under Advanced; the everyday sections do not", async () => {
  const host = await mount("simple");
  const memory = foldIn(anchor(host, "chat-memory"));
  expect(memory).toBeDefined();
  expect(memory!.open).toBe(false);
  expect(memory!.querySelector("summary")!.textContent).toContain("Advanced: Chat memory");
  // The section is still in the page: one click opens it.
  expect(memory!.textContent).toContain("How far back the bot remembers a chat.");
  expect(foldIn(anchor(host, "general"))).toBeUndefined();
  expect(foldIn(anchor(host, "personality"))).toBeUndefined();
});

test("a jump from the left list opens the folded section it lands on", async () => {
  const host = await mount("simple");
  const link = host.querySelector('a[href="#chat-memory"]') as unknown as HTMLElement;
  expect(link).not.toBeNull();
  await act(async () => {
    link.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true }) as never);
  });
  await settle(40);
  expect(foldIn(anchor(host, "chat-memory"))!.open).toBe(true);
});

test("full view: the same section shows as before, with no fold around it", async () => {
  const host = await mount("full");
  expect(foldIn(anchor(host, "chat-memory"))).toBeUndefined();
  expect(anchor(host, "chat-memory").textContent).toContain(
    "How far back the bot remembers a chat.",
  );
});

const idsOf = (host: Element) => [...host.querySelectorAll("[id]")].map((e) => e.id);

test("the owner's page has a Who can use it section that the left list jumps to; without the right it is not there", async () => {
  Object.assign(BOT, { canShare: true });
  const shown = await mount("full");
  expect(idsOf(shown)).toContain("sharing");
  expect(anchor(shown, "sharing").textContent).toContain("Who can use it");
  expect(shown.querySelector('a[href="#sharing"]')).not.toBeNull();
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  win.document.body.replaceChildren();
  Object.assign(BOT, { canShare: false });
  const hidden = await mount("full");
  // The page is there (its other sections are), only this one is not. Read from the ids: a selector on this window can miss.
  expect(idsOf(hidden)).toContain("general");
  expect(idsOf(hidden)).not.toContain("sharing");
  expect(hidden.querySelector('a[href="#sharing"]')).toBeNull();
});

test("an administrator who is not the owner gets the sharing next to the accounts, and nothing else of the bot", async () => {
  Object.assign(BOT, { canEdit: false, canShare: true });
  try {
    const host = await mount("full");
    expect(host.textContent).toContain("Who can use it");
    expect(idsOf(host)).not.toContain("general");
  } finally {
    Object.assign(BOT, { canEdit: true, canShare: false });
  }
});

test("the left list ends with Delete bot, whatever a registered section adds, and rules set the statistics and the danger section apart", async () => {
  const host = await mount("full");
  const links = [...host.querySelectorAll('nav a[href^="#"]')].map((a) => a.getAttribute("href"));
  expect(links[0]).toBe("#stats");
  expect(links.at(-1)).toBe("#delete");
  // One rule after the statistics, one before Delete bot.
  expect(host.querySelectorAll('nav [role="separator"]').length).toBe(2);
  // The page itself follows the same order: the deletion is its last section.
  const sections = idsOf(host).filter((id) => links.includes(`#${id}`));
  expect(sections.at(-1)).toBe("delete");
});
