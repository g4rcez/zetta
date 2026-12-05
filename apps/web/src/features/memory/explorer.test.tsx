import { expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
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
const { MemoryExplorer } = await import("./explorer");
const { parseMemorySearch } = await import("./memory-filters");
(globalThis as { scrollTo?: () => void }).scrollTo = () => {};

const row = (n: number) => ({
  id: `00000000-0000-7000-8000-0000000000a${n}`,
  slug: `item-${n}`,
  title: `Item ${n}`,
  type: "owner",
  howto: "",
  tags: ["x"],
  score: 50,
  status: "current",
  botAccess: "suggest",
  access: "own",
  ownerName: null,
  version: 1,
  authorBotId: null,
  updatedByBotId: null,
  teams: [],
  projects: [],
  updatedBy: "user",
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
});
const asked: URL[] = [];
const empty = { items: [], nextCursor: null };
globalThis.fetch = (async (input: URL | string) => {
  const url = new URL(String(input));
  const answered = answerBots(url, []);
  if (answered) return answered;
  if (url.pathname === "/api/memory") {
    asked.push(url);
    return url.searchParams.get("cursor")
      ? Response.json({ items: [row(2)], nextCursor: null })
      : Response.json({ items: [row(1)], nextCursor: "second" });
  }
  if (url.pathname === "/api/memory-summary") {
    asked.push(url);
    return Response.json({ total: 90, matching: 60, tags: [{ tag: "x", count: 60 }] });
  }
  if (url.pathname === "/api/memory-checks")
    return Response.json({
      checks: {
        brokenLinks: [],
        unlinked: [],
        old: [],
        stale: [],
        unsourced: [],
        openSuggestions: 0,
      },
      jobs: [],
    });
  if (url.pathname === "/api/projects")
    return Response.json({ items: [], nextCursor: null, unfiled: { total: 0, open: 0 } });
  return Response.json(empty);
}) as typeof fetch;

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 60))));
const text = () => win.document.body.textContent ?? "";

test("the address's filters go to the server, the counts come from the summary and the list loads more", async () => {
  const search = parseMemorySearch({ tag: "x", sort: "title" });
  const root = createRootRoute();
  const stub = (path: string) =>
    createRoute({ getParentRoute: () => root, path, component: () => <p>{path}</p> });
  const memory = createRoute({
    getParentRoute: () => root,
    path: "/memory",
    component: () => <MemoryExplorer search={search} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([memory, stub("/memory/$slug"), stub("/memory-add")]),
    history: createMemoryHistory({ initialEntries: ["/memory"] }),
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
    await router.load();
  });
  await settle();

  const list = asked.find((u) => u.pathname === "/api/memory")!;
  expect(Object.fromEntries(list.searchParams)).toEqual({
    tag: "x",
    sort: "title",
    access: "all",
    status: "current,stale",
  });
  expect(asked.some((u) => u.pathname === "/api/memory-summary")).toBe(true);
  expect(text()).toContain("Item 1");
  expect(text()).not.toContain("Item 2");
  // Of 90 items 60 match, whatever has been loaded.
  expect(text()).toContain("60");
  expect(text()).toContain("90");

  const more = [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Load more",
  )!;
  await act(async () => void more.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));
  await settle();
  expect(text()).toContain("Item 2");
  await act(async () => mounted.unmount());
});
