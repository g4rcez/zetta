import { afterAll, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
// The router scrolls to the top after a navigation; the fake window has no scrollTo.
(globalThis as { scrollTo?: () => void }).scrollTo = () => {};
afterAll(() => {
  delete (globalThis as { scrollTo?: () => void }).scrollTo;
});

const requests: string[] = [];
const row = (id: string, title: string, over: Record<string, unknown> = {}) => ({
  id,
  title,
  description: "",
  fileName: `${id}.html`,
  mimeType: "text/html",
  kind: "html",
  size: 10,
  botId: null,
  conversationId: null,
  routineRunId: null,
  pinnedAt: null,
  createdAt: "2026-11-05T00:00:00Z",
  ...over,
});
globalThis.fetch = (async (input: URL | string) => {
  const url = new URL(String(input));
  const path = `${url.pathname}${url.search}`;
  requests.push(path);
  if (url.pathname === "/api/artifacts/usage") return Response.json({ used: 1, quota: 100 });
  if (url.pathname === "/api/artifacts") {
    if (url.searchParams.get("versionsOf") === "new")
      return Response.json({ items: [row("old", "Daily report (older)")], nextCursor: null });
    if (url.searchParams.get("view") === "latest")
      return url.searchParams.get("cursor")
        ? Response.json({ items: [row("w", "Weekly", { olderCount: 0 })], nextCursor: null })
        : Response.json({
            items: [row("new", "Daily report", { olderCount: 1 })],
            nextCursor: "more",
          });
    return Response.json({ items: [], nextCursor: null });
  }
  return Response.json({ items: [], nextCursor: null });
}) as typeof fetch;

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const text = () => win.document.body.textContent ?? "";
const press = async (label: string) => {
  const button = [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label,
  )!;
  await act(async () => void button.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));
  await settle();
};

test("one row per file, its older versions read on demand, and more files a page at a time", async () => {
  const { createRoot } = await import("react-dom/client");
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { ArtifactsPage } = await import("./artifacts-page");
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <ArtifactsPage filter={{}} />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();

  expect(requests).toContain("/api/artifacts?view=latest");
  expect(text()).toContain("Daily report");
  expect(text()).not.toContain("Daily report (older)");

  await press("1 older");
  expect(requests).toContain("/api/artifacts?versionsOf=new");
  expect(text()).toContain("Daily report (older)");

  await press("Load more");
  expect(requests).toContain("/api/artifacts?view=latest&cursor=more");
  expect(text()).toContain("Weekly");
  await act(async () => root.unmount());
});
