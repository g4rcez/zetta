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
const R1 = "0190aaaa-0000-7000-8000-0000000000a1";
const R2 = "0190aaaa-0000-7000-8000-0000000000a2";
const L1 = "0190aaaa-0000-7000-8000-0000000000b1";
let state = "active";
const requests: { method: string; path: string; body: unknown }[] = [];
const detail = () => ({
  portal: {
    id: ID,
    name: "Acme",
    status: state,
    projectId: null,
    createdAt: "2026-12-15T09:00:00.000Z",
    updatedAt: "2026-12-15T09:00:00.000Z",
  },
  items: [
    {
      id: "i1",
      kind: "review",
      state: "shown",
      reviewId: R1,
      taskId: null,
      title: "Spring reel",
      status: "in_review",
      openNotes: 2,
    },
    {
      id: "i2",
      kind: "review",
      state: "shown",
      reviewId: "0190aaaa-0000-7000-8000-0000000000a3",
      taskId: null,
      title: "Logo",
      status: "changes_requested",
      openNotes: 0,
    },
  ],
  links: [
    {
      id: L1,
      label: "Ana",
      role: "approver",
      expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      revokedAt: null,
      lastSeenAt: null,
      createdAt: "2026-12-15T09:00:00.000Z",
    },
    {
      id: "0190aaaa-0000-7000-8000-0000000000b2",
      label: "Old",
      role: "viewer",
      expiresAt: new Date(Date.now() - 86_400_000).toISOString(),
      revokedAt: null,
      lastSeenAt: new Date().toISOString(),
      createdAt: "2026-11-01T09:00:00.000Z",
    },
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
  if (url.pathname === `/api/portals/${ID}` && method === "GET") return Response.json(detail());
  if (url.pathname === "/api/portals/status")
    return Response.json({ enabled: true, reach: "public", origin: "https://zetta.example.com" });
  if (url.pathname === "/api/reviews")
    return Response.json({
      items: [
        {
          id: R1,
          title: "Spring reel",
          kind: "video",
          status: "in_review",
          openNotes: 0,
          versions: 1,
          updatedAt: "2026-12-15T09:00:00.000Z",
        },
        {
          id: R2,
          title: "Teaser",
          kind: "video",
          status: "in_review",
          openNotes: 0,
          versions: 1,
          updatedAt: "2026-12-15T09:00:00.000Z",
        },
      ],
      nextCursor: null,
    });
  if (url.pathname.endsWith("/rotate"))
    return Response.json({ access: detail().links[0], token: "zpt_fresh-token" });
  if (url.pathname.endsWith("/links") && method === "POST")
    return Response.json({ access: detail().links[0], token: "zpt_made-token" }, { status: 201 });
  return Response.json({ ok: true });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
  state = "active";
});
const settle = (ms = 100) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  ) as HTMLButtonElement | undefined;

async function mount() {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { PortalPage } = await import("./portal-page");
  const { NotificationsProvider } = await import("@/lib/notify");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <NotificationsProvider>
            <PortalPage portalId={ID} />
          </NotificationsProvider>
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

describe("a portal", () => {
  test("shows what the client sees, who each item waits on, and the links", async () => {
    await mount();
    expect(text()).toContain("Acme");
    expect(text()).toContain("Spring reel");
    expect(text()).toContain("2 open notes from the client");
    expect(text()).toContain("Needs you1");
    expect(text()).toContain("With the client1");
    expect(text()).toContain("Ana, Read, leave notes, approve or ask for changes");
    expect(text()).toContain("Not opened yet");
    expect(text()).toContain("Expired");
    const link = [...win.document.querySelectorAll("a")].find(
      (a) => a.textContent === "Spring reel",
    )!;
    expect(link.getAttribute("href")).toBe(`/reviews/${R1}`);
  });

  test("a review already shown is not offered again", async () => {
    await mount();
    const options = [...win.document.querySelectorAll("option")].map((o) => o.textContent);
    expect(options).toContain("Teaser");
    expect(options).not.toContain("Spring reel");
  });

  test("a new link is shown once, with its address, and can be copied", async () => {
    await mount();
    await act(async () => void button("New link")!.click());
    await settle();
    const rotate = requests.find((r) => r.path.endsWith("/rotate"));
    expect(rotate?.method).toBe("POST");
    const shown = win.document.querySelector<HTMLInputElement>("input[readonly]")!;
    expect(shown.value).toContain("/p/zpt_fresh-token");
    expect(text()).toContain("Copy this link now");
    await act(async () => void button("Done")!.click());
    expect(win.document.querySelector("input[readonly]")).toBeNull();
  });

  test("a copy that the browser refuses tells the person to copy by hand", async () => {
    Object.defineProperty(win.navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("denied")) },
      configurable: true,
    });
    await mount();
    await act(async () => void button("New link")!.click());
    await settle();
    await act(async () => void button("Copy the link")!.click());
    await settle();
    expect(text()).toContain("Could not copy. Select the link and copy it by hand.");
    expect(button("Copied")).toBeUndefined();
  });

  test("a link is closed from its row", async () => {
    await mount();
    await act(async () => void button("Close the link")!.click());
    await settle();
    const revoke = requests.find((r) => r.method === "DELETE");
    expect(revoke?.path).toBe(`/api/portals/${ID}/links/${L1}`);
  });

  test("pausing sends the status", async () => {
    await mount();
    await act(async () => void button("Pause")!.click());
    await settle();
    const patch = requests.find((r) => r.method === "PATCH");
    expect(patch?.body).toEqual({ status: "paused" });
  });

  test("closing for good and deleting ask first", async () => {
    await mount();
    await act(async () => void button("Close for good")!.click());
    expect(text()).toContain("Close this portal for good?");
    expect(requests.some((r) => r.method === "PATCH")).toBe(false);
    await act(async () => void button("Keep it")!.click());
    expect(text()).not.toContain("Close this portal for good?");
    await act(async () => void button("Delete portal")!.click());
    expect(text()).toContain("Delete this portal and its links?");
    expect(requests.some((r) => r.method === "DELETE")).toBe(false);
  });

  test("a closed portal offers no controls", async () => {
    state = "revoked";
    await mount();
    expect(text()).toContain("This portal is closed for good.");
    expect(button("Pause")).toBeUndefined();
    expect(button("Make a link")).toBeUndefined();
  });

  test("every icon-only button has a name", async () => {
    await mount();
    for (const b of win.document.querySelectorAll("button"))
      expect((b.textContent ?? "").trim() || b.getAttribute("aria-label")).toBeTruthy();
  });
});
