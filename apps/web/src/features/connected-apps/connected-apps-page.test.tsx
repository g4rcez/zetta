import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import type { ConnectedAppsSearch } from "./connected-apps-search";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
afterAll(() => {
  globalThis.Event = realEvent;
});

const app = (slug: string, more: Record<string, unknown> = {}) => ({
  slug,
  name: slug[0]!.toUpperCase() + slug.slice(1),
  description: `${slug} does things`,
  categories: [{ slug: "dev", name: "Developer tools" }],
  toolsCount: 12,
  noAuth: false,
  allowed: false,
  connected: false,
  ...more,
});
let apps: ReturnType<typeof app>[] = [];
let failWith: { status: number; code: string } | undefined;
let next: string | null = null;
const sent: { path: string; body: { options?: Record<string, unknown> } }[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  if (url.pathname === "/api/plugins/composio/connect") {
    sent.push({ path: url.pathname, body });
    if (failWith)
      return Response.json(
        { error: { code: failWith.code, message: "x" } },
        { status: failWith.status },
      );
    const action = body.options?.action;
    if (action === "catalog")
      return Response.json({
        data: {
          items: apps,
          nextCursor: next,
          categories: [{ slug: "dev", name: "Developer tools", count: 2 }],
          total: apps.length,
        },
      });
    if (action === "link")
      return Response.json({ authorizeUrl: "https://connect.example.invalid/x" });
    return Response.json({ message: "ok" });
  }
  return Response.json({ error: { code: "TEST", message: "unexpected" } }, { status: 500 });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  sent.length = 0;
  apps = [];
  failWith = undefined;
  next = null;
});
const settle = (ms = 100) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;

async function mount(
  search: ConnectedAppsSearch = {},
  setSearch: (s: ConnectedAppsSearch, h: string) => void = () => {},
) {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { ConnectedAppsPage } = await import("./connected-apps-page");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <ConnectedAppsPage search={search} setSearch={setSearch} />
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

describe("Connected apps", () => {
  test("each app is a card with its state, and the person's own connected ones offer Disconnect", async () => {
    apps = [
      app("github", { allowed: true, connected: true }),
      app("slack", { allowed: true }),
      app("notion"),
    ];
    await mount();
    expect(text()).toContain("Github");
    expect(text()).toContain("Developer tools · 12 actions");
    expect(text()).toContain("Connected");
    expect(text()).toContain("Not signed in");
    expect(button("Disconnect Github")).toBeDefined();
    expect(button("Connect Slack")).toBeDefined();
    expect(button("Connect Notion")).toBeDefined();
  });

  test("the search and the category are what the server is asked, read from the address", async () => {
    apps = [app("slack")];
    await mount({ q: "sla", category: "dev" });
    const first = sent[0]!.body.options!;
    expect(first).toMatchObject({ action: "catalog", query: "sla", category: "dev" });
  });

  test("typing in the search writes to the address, and choosing a category adds a history entry", async () => {
    apps = [app("slack")];
    const seen: [ConnectedAppsSearch, string][] = [];
    await mount({}, (s, how) => void seen.push([s, how]));
    const input = win.document.querySelector<HTMLInputElement>('input[name="q"]')!;
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "git");
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
    });
    expect(seen.at(-1)).toEqual([{ q: "git" }, "replace"]);
    await act(async () => void button("Developer tools")!.click());
    expect(seen.at(-1)).toEqual([{ category: "dev" }, "push"]);
  });

  test("connecting an app that is not on the list adds it first, then asks for the sign-in page", async () => {
    apps = [app("notion")];
    await mount();
    await act(async () => void button("Connect Notion")!.click());
    await settle();
    const actions = sent.map((s) => s.body.options!.action);
    expect(actions.slice(1, 3)).toEqual(["add", "link"]);
    expect(sent.find((s) => s.body.options!.action === "add")!.body.options).toMatchObject({
      toolkit: "notion",
    });
  });

  test("an app already on the list is not added again", async () => {
    apps = [app("slack", { allowed: true })];
    await mount();
    await act(async () => void button("Connect Slack")!.click());
    await settle();
    expect(sent.some((s) => s.body.options!.action === "add")).toBe(false);
    expect(sent.some((s) => s.body.options!.action === "link")).toBe(true);
  });

  test("disconnecting asks the server to remove the sign-in", async () => {
    apps = [app("github", { allowed: true, connected: true })];
    await mount();
    await act(async () => void button("Disconnect Github")!.click());
    await settle();
    expect(sent.some((s) => s.body.options!.action === "unlink")).toBe(true);
  });

  test("a person who has not set up Composio is told where to do it", async () => {
    failWith = { status: 404, code: "NOT_FOUND" };
    await mount();
    expect(text()).toContain("Connect your Composio account first");
    const link = [...win.document.querySelectorAll("a")].find((a) =>
      a.textContent?.includes("Set up Composio"),
    );
    expect(link).toBeDefined();
  });

  test("nothing matching says so, and another failure says it could not load", async () => {
    await mount({ q: "zzz" });
    expect(text()).toContain("No app matches that.");
    failWith = { status: 500, code: "UNAVAILABLE" };
    await mount();
    expect(text()).toContain("Could not load the apps.");
  });
});
