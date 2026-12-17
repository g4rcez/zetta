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

const P1 = "0190aaaa-0000-7000-8000-000000000001";
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: "Acme",
  status: "active",
  projectId: null,
  createdAt: "2026-12-15T09:00:00.000Z",
  updatedAt: new Date().toISOString(),
  withClient: 2,
  needsYou: 1,
  approved: 3,
  links: 2,
  ...over,
});
let items: ReturnType<typeof row>[] = [];
let status: { enabled: boolean; reach: string; origin: string } = {
  enabled: true,
  reach: "public",
  origin: "https://zetta.example.com",
};
const requests: { method: string; path: string; body: unknown }[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  requests.push({
    method,
    path: url.pathname,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  });
  if (url.pathname === "/api/portals/status") return Response.json(status);
  if (url.pathname === "/api/portals" && method === "GET")
    return Response.json({ items, nextCursor: null });
  if (url.pathname === "/api/portals" && method === "POST")
    return Response.json({ portal: { id: P1 } }, { status: 201 });
  return Response.json({ error: { code: "TEST", message: "unexpected" } }, { status: 500 });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
  items = [];
  status = { enabled: true, reach: "public", origin: "https://zetta.example.com" };
});
const settle = (ms = 100) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";

async function mount() {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { PortalsPage } = await import("./portals-page");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <PortalsPage />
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

describe("Client portals", () => {
  test("lists each portal as a link with who its items wait on", async () => {
    items = [
      row(P1),
      row("0190aaaa-0000-7000-8000-000000000002", {
        name: "Globex",
        status: "paused",
        needsYou: 0,
      }),
    ];
    await mount();
    const links = [...win.document.querySelectorAll("a")].map((a) => [
      a.getAttribute("href"),
      a.textContent ?? "",
    ]);
    expect(links).toHaveLength(2);
    expect(links[0]![0]).toBe(`/portals/${P1}`);
    expect(links[0]![1]).toContain("Acme");
    expect(links[0]![1]).toContain("Needs you1");
    expect(links[0]![1]).toContain("With the client2");
    expect(links[0]![1]).toContain("Approved3");
    expect(links[0]![1]).toContain("2 links");
    expect(links[1]![1]).toContain("Paused");
  });

  test("with none it says how to start", async () => {
    await mount();
    expect(text()).toContain("No portals yet.");
  });

  test("a server with portals off says so and does not let one be made", async () => {
    status = { enabled: false, reach: "public", origin: "https://zetta.example.com" };
    await mount();
    expect(text()).toContain("Client portals are off on this server.");
    const submit = [...win.document.querySelectorAll("button")].find(
      (b) => b.textContent === "Make a portal",
    )!;
    expect(submit.disabled).toBe(true);
  });

  test("an address only a network can open is warned about, a public one is not", async () => {
    status = { enabled: true, reach: "private", origin: "https://192.168.1.5:3000" };
    await mount();
    expect(text()).toContain("https://192.168.1.5:3000");
    expect(text()).toContain("local network or a VPN");
  });

  test("a public address shows no warning", async () => {
    await mount();
    expect(text()).not.toContain("local network");
    expect(text()).not.toContain("Client portals are off");
  });
});
