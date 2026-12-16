import { afterAll, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
// The router restores scroll on load; the test DOM has no `scrollTo`.
Object.assign(globalThis, { scrollTo: () => {} });
// The library builds `new Event("change")` from the global, and happy-dom only takes its own Event class.
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
afterAll(() => {
  globalThis.Event = realEvent;
});

const BOT = {
  id: "00000000-0000-7000-8000-000000000001",
  name: "Ana",
  role: "Support lead",
  kind: "specialist",
};
const RESULT = {
  conversations: { imported: 12, alreadyThere: 3, skipped: { empty: 2, invalid: 1, overLimit: 1 } },
  messages: { imported: 345, skipped: { tooLong: 5, overLimit: 2 } },
};
type Call = { method: string; path: string; body: unknown };
const calls: Call[] = [];
let answer: { status: number; body: unknown } = { status: 200, body: { result: RESULT } };

// Before anything that loads the auth client: it keeps the `fetch` it finds at load time.
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  const raw = init?.body ?? (input instanceof Request ? await input.text() : undefined);
  calls.push({ method, path: url.pathname, body: raw ? JSON.parse(String(raw)) : undefined });
  if (url.pathname === "/api/bots") return Response.json({ items: [BOT], nextCursor: null });
  if (url.pathname === "/api/history-import" && method === "POST")
    return Response.json(answer.body, { status: answer.status });
  return Response.json({ message: `unexpected ${method} ${url.pathname}` }, { status: 500 });
}) as typeof fetch;

const settle = (ms = 40) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const press = (el: unknown) =>
  act(async () => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"])
      (el as Element).dispatchEvent(
        new win.MouseEvent(type, { bubbles: true, button: 0 }) as unknown as Event,
      );
  });
const countOf = (key: string) =>
  win.document.querySelector(`[data-count="${key}"] dd`)?.textContent ?? "";

async function mount() {
  calls.length = 0;
  win.document.body.replaceChildren();
  const { HistoryImportPage } = await import("./history-import-page");
  // The page links back to Preferences and on to the chats, so it needs a router around it.
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <HistoryImportPage />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  await act(async () => {
    createRoot(host as unknown as Element).render(<RouterProvider router={router} />);
  });
  await settle(80);
  return host as unknown as Element;
}

async function pickBot(host: Element) {
  await press(host.querySelector('[role="combobox"]'));
  await settle();
  const option = [...win.document.querySelectorAll('[role="option"]')].find((o) =>
    o.textContent?.includes(BOT.name),
  );
  if (!option) throw new Error(`no bot option in: ${text()}`);
  await press(option);
}

async function chooseFile(host: Element, file: File) {
  const input = host.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(
    async () => void input.dispatchEvent(new win.Event("change", { bubbles: true }) as never),
  );
  await settle();
}

const submit = async (host: Element) => {
  await act(
    async () =>
      void host
        .querySelector("form")!
        .dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as never),
  );
  await settle(80);
};

const exportFile = () =>
  new File(
    [JSON.stringify([{ uuid: "fake-1", name: "A pretend chat", chat_messages: [] }])],
    "conversations.json",
    { type: "application/json" },
  );

test("the page says what it does, in neutral words, and asks for a bot and a file", async () => {
  const host = await mount();
  expect(text()).toContain("Import chat history");
  expect(text()).toContain("export file from your other assistant");
  expect(host.querySelector('[role="combobox"]')).not.toBeNull();
  expect(host.querySelector('input[type="file"]')).not.toBeNull();
  // Nothing is sent before a bot and a file are chosen.
  await submit(host);
  expect(text()).toContain("Pick the bot that receives the chats.");
  await pickBot(host);
  await submit(host);
  expect(text()).toContain("Choose the export file first.");
  expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
});

test("after an import the page shows the counts and the way to the chats", async () => {
  answer = { status: 200, body: { result: RESULT } };
  const host = await mount();
  await pickBot(host);
  await chooseFile(host, exportFile());
  await submit(host);
  const sent = calls.filter((c) => c.method === "POST");
  expect(sent).toHaveLength(1);
  expect(sent[0]!.path).toBe("/api/history-import");
  const body = sent[0]!.body as { botId: string; file: { encoding: string; content: string } };
  expect(body.botId).toBe(BOT.id);
  expect(body.file.encoding).toBe("base64");
  expect(JSON.parse(atob(body.file.content))[0].uuid).toBe("fake-1");

  expect(text()).toContain("Import finished");
  expect(countOf("imported")).toBe("12");
  expect(countOf("alreadyThere")).toBe("3");
  expect(countOf("skipped")).toBe("4");
  expect(countOf("messages")).toBe("345");
  expect(countOf("messagesSkipped")).toBe("7");
  const link = [...host.querySelectorAll("a")].find((a) =>
    a.textContent?.includes("Open the chats with this bot"),
  );
  expect(link?.getAttribute("href")).toContain(`bot=${BOT.id}`);
});

test("a file the server refuses shows its reason and no counts", async () => {
  answer = {
    status: 400,
    body: { error: { code: "UNKNOWN_FORMAT", message: "server words" } },
  };
  const host = await mount();
  await pickBot(host);
  await chooseFile(host, exportFile());
  await submit(host);
  expect(text()).toContain("This file is not a chat history export Zetta can read.");
  expect(text()).not.toContain("server words");
  expect(text()).not.toContain("Import finished");
});
