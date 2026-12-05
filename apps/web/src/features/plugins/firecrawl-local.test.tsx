import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import type { FirecrawlStatus } from "./firecrawl-api";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
const bunFormData = globalThis.FormData;
globalThis.FormData = win.FormData as never;
const realFetch = globalThis.fetch;
afterAll(() => {
  globalThis.Event = realEvent;
  globalThis.FormData = bunFormData;
  globalThis.fetch = realFetch;
});

const base: FirecrawlStatus = {
  may: "install",
  phase: "idle",
  progress: null,
  error: null,
  containers: "none",
  setUp: "no",
  address: "",
  problem: null,
  requested: false,
};
let status = base;
const FIRECRAWL = {
  id: "firecrawl",
  name: "Firecrawl",
  description: "Web pages as markdown.",
  icon: "globe",
  category: "browser",
  auth: "api-key",
  kind: "native",
  transport: null,
  fields: [
    {
      key: "mode",
      label: "Where Firecrawl runs",
      kind: "select",
      optional: true,
      options: [
        { value: "cloud", label: "Cloud" },
        { value: "local", label: "Local" },
        { value: "own", label: "Own" },
      ],
    },
    { key: "apiKey", label: "API key", secret: true, optional: true, kind: "password" },
    { key: "baseUrl", label: "Server address", optional: true, kind: "url" },
  ],
  docsUrl: null,
  verified: true,
  notes: null,
  guide: [],
  credentials: false,
  tools: [],
};
const requests: string[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
  if (url.pathname === "/api/services/firecrawl/") return Response.json(status);
  if (url.pathname === "/api/plugins/catalog")
    return Response.json({ items: [FIRECRAWL], nextCursor: null });
  if (url.pathname === "/api/plugins") return Response.json({ items: [], nextCursor: null });
  const answered = answerBots(url, []);
  if (answered) return answered;
  return Response.json({ ok: true });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
  status = base;
});
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 100))));
const text = () => win.document.body.textContent ?? "";
const button = (label: string) =>
  [...win.document.querySelectorAll("button")].find((b) => b.textContent === label);
const click = async (label: string) => {
  await act(async () => (button(label) as unknown as HTMLButtonElement).click());
  await settle();
};

async function mount(next: Partial<FirecrawlStatus>) {
  status = { ...base, ...next };
  const { FirecrawlLocal } = await import("./firecrawl-local");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <FirecrawlLocal />
      </QueryClientProvider>,
    ),
  );
  await settle();
  mounted.push(() => act(async () => root.unmount()));
}

describe("the shared Local Firecrawl", () => {
  test("the administrator installs it", async () => {
    await mount({});
    expect(text()).toContain("not installed");
    await click("Install Firecrawl");
    expect(requests).toContain("POST /api/services/firecrawl/install");
  });

  test("a server that cannot run containers says why and offers no install", async () => {
    await mount({ problem: "This server cannot run containers." });
    expect(text()).toContain("cannot run containers");
    expect(button("Install Firecrawl")).toBeUndefined();
  });

  test("while it installs, the step is shown and there is nothing to press", async () => {
    await mount({ phase: "installing", progress: { text: "Starting", percent: 80 } });
    expect(text()).toContain("Starting, 80%");
    expect(win.document.querySelectorAll("button")).toHaveLength(0);
  });

  test("running: the address, and removing asks first", async () => {
    await mount({ containers: "running", setUp: "yes", address: "http://127.0.0.1:34000" });
    expect(text()).toContain("running at http://127.0.0.1:34000");
    await click("Remove Firecrawl");
    expect(requests).not.toContain("POST /api/services/firecrawl/remove");
    await click("Remove");
    expect(requests).toContain("POST /api/services/firecrawl/remove");
  });

  test("a member can only ask", async () => {
    await mount({ may: "ask" });
    expect(button("Install Firecrawl")).toBeUndefined();
    expect(win.document.querySelector("input")).toBeNull();
    await click("Ask the administrator to install it");
    expect(requests).toContain("POST /api/services/firecrawl/request");
  });

  test("a member who asked is told so, and one with it running sees only that", async () => {
    await mount({ may: "ask", requested: true });
    expect(text()).toContain("You asked the administrator");
    await mount({ may: "ask", setUp: "yes", containers: "running" });
    expect(win.document.querySelectorAll("button")).toHaveLength(0);
  });
});

async function mountPage() {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { PluginPage } = await import("./plugin-page");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <PluginPage pluginId="firecrawl" isAdmin={false} />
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

describe("the plugin page", () => {
  const field = (name: string) => win.document.querySelector(`[name="${name}"]`);
  const choose = async (value: string) => {
    const select = field("mode") as unknown as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, "value")!.set!.call(
        select,
        value,
      );
      select.dispatchEvent(new win.Event("change", { bubbles: true }) as never);
    });
    await settle();
  };

  test("asks only for what the chosen place needs, and a member sees the Local section", async () => {
    await mountPage();
    expect(field("apiKey")).not.toBeNull();
    expect(field("baseUrl")).toBeNull();
    await choose("local");
    expect(field("apiKey")).toBeNull();
    expect(field("baseUrl")).toBeNull();
    await choose("own");
    expect(field("apiKey")).not.toBeNull();
    expect(field("baseUrl")).not.toBeNull();
    expect(
      win.document.querySelector('section[aria-label="Local (on this server)"]'),
    ).not.toBeNull();
  });
});
