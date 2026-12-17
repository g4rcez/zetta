import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
afterAll(() => {
  globalThis.Event = realEvent;
});

const ID = "0190aaaa-0000-7000-8000-000000000001";
const V1 = "0190aaaa-0000-7000-8000-0000000000a1";
const V2 = "0190aaaa-0000-7000-8000-0000000000a2";
const F1 = "0190aaaa-0000-7000-8000-0000000000f1";
const F2 = "0190aaaa-0000-7000-8000-0000000000f2";

const note = (id: string, versionId: string, over: Record<string, unknown>) => ({
  id,
  versionId,
  authorKind: "person",
  authorName: "Ana",
  anchorKind: "none",
  timeMs: null,
  x: null,
  y: null,
  w: null,
  h: null,
  body: "",
  status: "open",
  createdAt: "2026-12-15T10:00:00.000Z",
  ...over,
});

let status = "in_review";
let kind = "video";
const requests: { method: string; path: string; body: unknown }[] = [];
const detail = () => ({
  review: {
    id: ID,
    title: "Winter Blend reel",
    kind,
    status,
    botId: null,
    projectId: null,
    taskId: null,
    currentVersionId: V2,
    createdAt: "2026-12-15T09:00:00.000Z",
    updatedAt: "2026-12-15T10:00:00.000Z",
  },
  versions: [
    {
      id: V1,
      number: 1,
      changeNote: "",
      artifactId: F1,
      createdAt: "x",
      fileName: "v1.mp4",
      mimeType: "video/mp4",
      size: 10,
    },
    {
      id: V2,
      number: 2,
      changeNote: "New track, opening cut to 1.5 s.",
      artifactId: F2,
      createdAt: "x",
      fileName: "v2.mp4",
      mimeType: "video/mp4",
      size: 10,
    },
  ],
  notes: [
    note("n1", V2, { body: "Make the title bigger.", anchorKind: "time", timeMs: 2100 }),
    note("n2", V2, { body: "Logo is cut off.", anchorKind: "point", x: 0.9, y: 0.1, timeMs: 6400 }),
    note("n3", V2, { body: "Date fixed.", status: "resolved" }),
    note("n4", V1, { body: "Old note about version one." }),
  ],
});
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  requests.push({
    method,
    path: url.pathname,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  });
  if (url.pathname === `/api/reviews/${ID}` && method === "GET") return Response.json(detail());
  return Response.json({ review: detail().review, note: {}, ok: true });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
  status = "in_review";
  kind = "video";
});
const settle = (ms = 100) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;

async function mount(search: { v?: number; notes?: "open" | "resolved" } = {}) {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { ReviewPage } = await import("./review-page");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <ReviewPage reviewId={ID} search={search} setSearch={() => {}} />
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

describe("an open review", () => {
  test("shows the newest version: its file, what changed, and only its notes, numbered", async () => {
    await mount();
    expect(text()).toContain("Winter Blend reel");
    expect(text()).toContain("Waiting for review");
    expect(text()).toContain("New track, opening cut to 1.5 s.");
    const video = win.document.querySelector("video") as HTMLVideoElement;
    expect(video.getAttribute("src")).toContain(`/api/artifacts/${F2}/content`);
    expect(text()).toContain("Make the title bigger.");
    expect(text()).toContain("Logo is cut off.");
    expect(text()).not.toContain("Old note about version one.");
    const items = [...win.document.querySelectorAll("li")].filter(
      (li) => li.textContent?.includes("Make the title") || li.textContent?.includes("Logo is cut"),
    );
    expect(items[0]!.querySelector('[aria-label="Note 1"]')).not.toBeNull();
    expect(items[1]!.querySelector('[aria-label="Note 2"]')).not.toBeNull();
    expect(text()).toContain("At 0:02.1");
    expect(text()).toContain("At 90%, 10%");
  });

  test("the version in the address is the one shown, with its own notes", async () => {
    await mount({ v: 1 });
    const video = win.document.querySelector("video") as HTMLVideoElement;
    expect(video.getAttribute("src")).toContain(`/api/artifacts/${F1}/content`);
    expect(text()).toContain("Old note about version one.");
    expect(text()).not.toContain("Make the title bigger.");
    const pressed = [...win.document.querySelectorAll('button[aria-pressed="true"]')].map(
      (b) => b.textContent,
    );
    expect(pressed).toContain("Version 1");
  });

  test("the note filter in the address lists the open notes or the resolved ones", async () => {
    await mount({ notes: "open" });
    expect(text()).toContain("Make the title bigger.");
    expect(text()).not.toContain("Date fixed.");
    await act(async () => win.document.body.replaceChildren());
  });

  test("a resolved filter lists only what is resolved", async () => {
    await mount({ notes: "resolved" });
    expect(text()).toContain("Date fixed.");
    expect(text()).not.toContain("Make the title bigger.");
  });

  test("Approve and Ask for changes send the decision", async () => {
    await mount();
    await act(async () => void button("Approve")!.click());
    await settle();
    expect(
      requests.find((r) => r.method === "POST" && r.path === `/api/reviews/${ID}/decision`)?.body,
    ).toEqual({ decision: "approve" });
    requests.length = 0;
    await act(async () => void button("Ask for changes")!.click());
    await settle();
    expect(requests.find((r) => r.path === `/api/reviews/${ID}/decision`)?.body).toEqual({
      decision: "changes",
    });
  });

  test("a decided review offers no decision, and says where it stands", async () => {
    status = "approved";
    await mount();
    expect(button("Approve")).toBeUndefined();
    expect(text()).toContain("Approved as it is.");
    status = "changes_requested";
    win.document.body.replaceChildren();
    await mount();
    expect(text()).toContain("Changes were asked for.");
  });

  test("a note is resolved from the list", async () => {
    await mount();
    await act(async () => void button("Resolve")!.click());
    await settle();
    const patch = requests.find((r) => r.method === "PATCH");
    expect(patch?.path).toBe(`/api/reviews/${ID}/notes/n1`);
    expect(patch?.body).toEqual({ status: "resolved" });
  });

  test("a picture is shown as a picture, with no player", async () => {
    kind = "image";
    await mount();
    expect(win.document.querySelector("video")).toBeNull();
    expect(win.document.querySelector("img")?.getAttribute("src")).toContain(
      `/api/artifacts/${F2}/content`,
    );
  });

  test("deleting asks first", async () => {
    await mount();
    await act(async () => void button("Delete review")!.click());
    expect(text()).toContain("Delete this review and its notes?");
    expect(requests.some((r) => r.method === "DELETE")).toBe(false);
    await act(async () => void button("Keep it")!.click());
    expect(text()).not.toContain("Delete this review and its notes?");
  });

  test("every icon-only button has a name", async () => {
    await mount();
    for (const b of win.document.querySelectorAll("button")) {
      expect((b.textContent ?? "").trim() || b.getAttribute("aria-label")).toBeTruthy();
    }
  });
});
