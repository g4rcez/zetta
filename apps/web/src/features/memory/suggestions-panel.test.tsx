import { waitFor } from "@zetta/core/wait-for";
import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
// Loaded after the DOM exists: the library reads `document` when it is first imported.
const { SuggestionsPanel } = await import("./suggestions-panel");
(globalThis as { scrollTo?: () => void }).scrollTo = () => {};

const calls: { path: string; method: string; body: unknown }[] = [];
const row = (content: string, createdAt: string) => ({
  id: "01a25c7f-f29e-7c0c-8e95-697e7023e9b9",
  slug: "greeting",
  pageTitle: "Greeting",
  currentContent: "hello",
  pageVersion: 1,
  title: "Greeting",
  content,
  reason: "",
  baseVersion: 1,
  authorName: "Ana",
  botId: null,
  botName: null,
  createdAt,
});
let shown = row("hi there", "2026-01-02T03:04:05.000Z");
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  const path = `${url.pathname}${url.search}`;
  const method = init?.method ?? "GET";
  calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (url.pathname === "/api/memory-suggestions") {
    const incoming = url.searchParams.get("direction") === "incoming";
    return Response.json({ items: incoming ? [shown] : [], nextCursor: null });
  }
  if (path.endsWith("/decision")) {
    const body = JSON.parse(String(init?.body));
    if (body.seen !== shown.createdAt)
      return Response.json(
        { error: { code: "SUGGESTION_CHANGED", message: "The suggestion changed." } },
        { status: 409 },
      );
    return Response.json({ status: "accepted", version: 2 });
  }
  return Response.json(
    { error: { code: "TEST", message: `unexpected ${method} ${path}` } },
    { status: 500 },
  );
}) as typeof fetch;

const text = () => win.document.body.textContent ?? "";
/** Waits, inside `act`, until the page shows `shown`. */
const until = (shown: string) =>
  act(async () => void (await waitFor(() => text().includes(shown), { message: `no "${shown}"` })));
const press = async (label: string) => {
  const b = [...win.document.querySelectorAll("button")].find(
    (x) => x.textContent?.trim() === label,
  )!;
  await act(async () => void b.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));
};

test("accept sends the time of the text on screen; a replaced suggestion shows the message and the new text", async () => {
  const root = createRootRoute({ component: () => <SuggestionsPanel /> });
  const stub = (path: string) =>
    createRoute({ getParentRoute: () => root, path, component: () => <p>{path}</p> });
  const router = createRouter({
    routeTree: root.addChildren([stub("/memory"), stub("/memory/$slug")]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const mounted = createRoot(host as unknown as Element);
  await act(async () => {
    mounted.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
  });
  await until("hi there");

  // The author replaces the open suggestion after the person read it.
  shown = row("replacement text", "2026-01-02T03:05:00.000Z");
  await press("Accept");
  await until("The suggestion changed after you read it");
  await until("replacement text");
  const first = calls.filter((c) => c.path.endsWith("/decision")).at(-1)!;
  expect(first.body).toEqual({ decision: "accept", seen: "2026-01-02T03:04:05.000Z" });
  expect(win.document.body.textContent).toContain("The suggestion changed after you read it");
  // The list was loaded again: the new text is on screen.
  expect(win.document.body.textContent).toContain("replacement text");
  expect(win.document.body.textContent).not.toContain("hi there");

  // Control: accepting what is on screen now goes through.
  await press("Accept");
  await until("Accepted: the item has a new version.");
  const second = calls.filter((c) => c.path.endsWith("/decision")).at(-1)!;
  expect(second.body).toEqual({ decision: "accept", seen: "2026-01-02T03:05:00.000Z" });
  expect(win.document.body.textContent).toContain("Accepted: the item has a new version.");

  await act(async () => mounted.unmount());
  host.remove();
});
