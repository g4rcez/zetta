import { afterAll, afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";

import { answerBots } from "@/test-support/fake-bots";
import { setupDom } from "../skills/dom-env";

// A workspace with more bots than one page, or even two, holds: the 150th is still found in a picker and by `@`, opens from its
// address, and a bot deleted from the second page leaves the list without the others moving.
const win = setupDom();
// The library builds `new Event("change")` from the global, and happy-dom only takes its own Event class.
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
afterAll(() => void (globalThis.Event = realEvent));
// The settings page watches which section is on screen; a fake page has nothing on screen. The lists load by their button instead.
(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
afterAll(() => void delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver);

const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const bot = (n: number) => ({
  id: id(n),
  name: `Bot ${String(n).padStart(3, "0")}`,
  kind: "specialist" as const,
  description: `Does job ${n}`,
  harness: "claude-code",
  model: null,
  fallbackHarness: null,
  fallbackModel: null,
  version: 1,
  canEdit: true,
  visibility: "private" as const,
  onboarded: true,
  avatar: null,
  personality: "",
  instructions: "",
  contextBytes: null,
  summaryMode: "chief" as const,
});
let bots = Array.from({ length: 150 }, (_, i) => bot(i + 1));
let calls: string[] = [];

globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  const method = init?.method ?? "GET";
  calls.push(`${method} ${url.pathname}${url.search}`);
  if (method === "DELETE") {
    const gone = bots.find((b) => url.pathname === `/api/bots/${b.id}`);
    bots = bots.filter((b) => b !== gone);
    return Response.json({ bot: gone });
  }
  const answered = answerBots(url, bots, { method });
  if (answered) return answered;
  if (url.pathname === "/api/preferences") return Response.json({ preferences: {} });
  if (url.pathname === "/api/conversations/bots") return Response.json({ bots: {} });
  if (url.pathname === "/api/folders") return Response.json({ items: [], nextCursor: null });
  // The sections of a bot's settings load their own data; an error keeps each one on its loading line.
  return Response.json({ error: { code: "TEST", message: "not mocked" } }, { status: 500 });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
  win.document.body.replaceChildren();
  bots = Array.from({ length: 150 }, (_, i) => bot(i + 1));
  calls = [];
});
/** Long enough for the pause a picker waits before it asks the server. */
const settle = (ms = 300) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

async function mount(page: () => ReactNode) {
  // Imported here: React DOM decides at import time whether the page can take `input` events.
  const { createRoot } = await import("react-dom/client");
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { SidebarDataProvider } = await import("./sidebar-data");
  const { PreferencesProvider } = await import("../preferences/preferences");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <PreferencesProvider>
            <SidebarDataProvider>{page()}</SidebarDataProvider>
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

const press = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      el!.dispatchEvent(new win.MouseEvent(type, { bubbles: true, button: 0 }) as never);
  });
  await settle();
};
const options = () =>
  [...win.document.querySelectorAll('[role="option"]')].map((o) => o.textContent ?? "");

test("a picker searches the server, so the 150th bot can be chosen", async () => {
  const { SearchBotSelect } = await import("@/components/bot-picker-pages");
  const chosen: string[] = [];
  const host = await mount(() => (
    // The library's list is virtualized, and a fake page has no sizes to draw it with; inside a modal it is a plain list.
    <div data-component="modal">
      {/* Not translated: the fixture label of a test. */}
      <SearchBotSelect label="Bot" value="" onChange={(b) => chosen.push(b)} />
    </div>
  ));
  const box = host.querySelector('[role="combobox"]') as HTMLInputElement;
  await press(box);
  expect(options()).toHaveLength(50);
  expect(options().some((o) => o.includes("Bot 150"))).toBe(false);
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(box, "150");
    box.dispatchEvent(new win.Event("input", { bubbles: true }) as never);
  });
  await settle(600);
  expect(calls.some((c) => c.startsWith("GET /api/bots?") && c.includes("q=150"))).toBe(true);
  // The answer arrives in the first wait; the list is drawn with it in the next.
  await settle();
  expect(options()).toEqual(["Bot 150Does job 150"]);
  await press(win.document.querySelector('[role="option"]') as unknown as Element);
  expect(chosen).toEqual([id(150)]);
});

test("a picker shows a chosen bot that is on no loaded page", async () => {
  const { SearchBotSelect } = await import("@/components/bot-picker-pages");
  const host = await mount(() => (
    // Not translated: the fixture label of a test.
    <SearchBotSelect label="Bot" value={id(150)} />
  ));
  expect((host.querySelector('[role="combobox"]') as HTMLInputElement).value).toBe("Bot 150");
});

test("`@` finds the 150th bot on the server and writes its mention", async () => {
  const { EditorView } = await import("@codemirror/view");
  const { MentionTextarea } = await import("./mention");
  const host = await mount(() => (
    // Not translated: the fixture box of a test.
    <MentionTextarea title="Goal" defaultValue="" />
  ));
  const content = host.querySelector(".cm-content") as HTMLElement;
  const view = EditorView.findFromDOM(content as never)!;
  const text = "Ask @Bot150";
  await act(async () => {
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: text.length },
      userEvent: "input.type",
    });
  });
  await settle(500);
  expect(host.querySelector("[role=listbox]")?.textContent).toContain("Bot 150");
  await act(async () => {
    content.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }) as never,
    );
  });
  expect(view.state.doc.toString()).toBe(`Ask [@Bot 150](bot:${id(150)}) `);
});

test("the address of the 150th bot opens it, read by its id", async () => {
  const { BotSettingsPage } = await import("./bot-settings");
  const host = await mount(() => <BotSettingsPage botId={id(150)} />);
  await settle();
  expect(host.textContent).toContain("Bot 150");
  expect(calls).toContain(`GET /api/bots/${id(150)}`);
});

test("a bot deleted from the second page leaves the list, and the others stay", async () => {
  const { BotsPage } = await import("../bots/bots-page");
  const { ComponentsProvider } = await import("@g4rcez/components");
  // The provider mounts the "Delete?" dialog.
  const host = await mount(() => (
    <ComponentsProvider>
      <BotsPage search={{}} onSearch={() => {}} />
    </ComponentsProvider>
  ));
  // A card's heading holds the bot's name and, after a comma, the hint of its chat button: the name is what these checks are about.
  const cards = () =>
    [...host.querySelectorAll("li h2")].map((h) => h.textContent?.replace(/,.*$/, ""));
  expect(cards()).toHaveLength(50);
  await press([...host.querySelectorAll("button")].find((b) => b.textContent === "Load more"));
  expect(cards()).toHaveLength(100);
  await press(host.querySelector('button[aria-label="Actions for Bot 060"]'));
  await press(
    [...win.document.querySelectorAll('[role="menuitem"]')].find(
      (i) => i.textContent?.trim() === "Delete",
    ) as unknown as Element,
  );
  await press(
    [...win.document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Delete bot",
    ) as unknown as Element,
  );
  expect(calls).toContain(`DELETE /api/bots/${id(60)}`);
  expect(cards()).toHaveLength(99);
  expect(cards()).not.toContain("Bot 060");
  expect(cards()).toContain("Bot 059");
  expect(cards()).toContain("Bot 061");
});
