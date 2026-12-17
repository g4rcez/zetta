import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import type { ReviewsSearch } from "./reviews-search";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
afterAll(() => {
  globalThis.Event = realEvent;
});

const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: `0190aaaa-0000-7000-8000-00000000000${n}`,
  title: `Review ${n}`,
  kind: "video",
  status: "in_review",
  botId: null,
  projectId: null,
  taskId: null,
  currentVersionId: null,
  artifactId: null,
  openNotes: 0,
  versions: 1,
  createdAt: "2026-12-15T09:00:00.000Z",
  updatedAt: new Date().toISOString(),
  ...over,
});
let items: ReturnType<typeof row>[] = [];
const requests: { method: string; path: string; search: string }[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  requests.push({ method: init?.method ?? "GET", path: url.pathname, search: url.search });
  if (url.pathname === "/api/reviews") return Response.json({ items, nextCursor: null });
  return Response.json({ error: { code: "TEST", message: "unexpected" } }, { status: 500 });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
  items = [];
});
const settle = (ms = 100) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";

async function mount(search: ReviewsSearch = {}) {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { ReviewsPage } = await import("./reviews-page");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <ReviewsPage search={search} setSearch={() => {}} />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();
  mounted.push(() => act(async () => root.unmount()));
}

describe("Reviews", () => {
  test("lists each review as a link, with its state and what waits in it", async () => {
    items = [row(1, { openNotes: 2, versions: 3 }), row(2, { status: "approved", kind: "image" })];
    await mount();
    const links = [...win.document.querySelectorAll("a")].map((a) => [
      a.getAttribute("href"),
      a.textContent ?? "",
    ]);
    expect(links).toHaveLength(2);
    expect(links[0]![0]).toBe("/reviews/0190aaaa-0000-7000-8000-000000000001");
    expect(links[0]![1]).toContain("Review 1");
    expect(links[0]![1]).toContain("2 open notes");
    expect(links[0]![1]).toContain("3 versions");
    expect(links[0]![1]).toContain("Waiting for review");
    expect(links[1]![1]).toContain("Approved");
    expect(links[1]![1]).toContain("Picture");
  });

  test("with none it says how to start", async () => {
    await mount();
    expect(text()).toContain("No reviews yet.");
  });

  test("the filters in the address are what the list is asked for", async () => {
    await mount({ status: "approved", q: "reel" });
    const asked = requests.find((r) => r.path === "/api/reviews")!;
    const params = new URLSearchParams(asked.search);
    expect(params.get("status")).toBe("approved");
    expect(params.get("q")).toBe("reel");
    const search = win.document.querySelector<HTMLInputElement>('input[name="q"]')!;
    expect(search.value).toBe("reel");
    expect(
      [...win.document.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent),
    ).toEqual(["Approved"]);
  });

  test("a filter with no match says so", async () => {
    await mount({ status: "draft" });
    expect(text()).toContain("No review matches that.");
  });

  test("a file that is not a video or a picture is refused before it is sent", async () => {
    await mount();
    const input = win.document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new win.File(["x"], "notes.txt", { type: "text/plain" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new win.Event("change", { bubbles: true }));
    });
    await settle();
    expect(text()).toContain("Choose a video or a picture.");
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });
});
