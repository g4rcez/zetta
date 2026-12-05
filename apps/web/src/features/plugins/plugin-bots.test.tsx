import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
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

const TELEGRAM = {
  id: "telegram",
  name: "Telegram",
  description: "Telegram plugin.",
  icon: "chat",
  category: "messaging",
  auth: "none",
  kind: "native",
  transport: null,
  fields: [],
  docsUrl: null,
  verified: true,
  notes: null,
  guide: [],
  credentials: false,
  tools: [],
};
const bot = (id: string, name: string) => ({
  id,
  name,
  slug: id,
  kind: "specialist",
  visibility: "private",
  description: "",
  role: "",
  model: null,
  harness: "claude-code",
  avatar: null,
});
const requests: string[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  requests.push(`${init?.method ?? "GET"} ${url.pathname}`);
  if (url.pathname === "/api/plugins/catalog")
    return Response.json({ items: [TELEGRAM], nextCursor: null });
  if (url.pathname === "/api/plugins")
    return Response.json({
      items: [{ id: "telegram", serverId: "s1", hasSecret: false, sharing: "private" }],
      nextCursor: null,
    });
  const answered = answerBots(url, [bot("b1", "Ada"), bot("b2", "Bo"), bot("b3", "Cy")], {
    method: init?.method,
  });
  if (answered) return answered;
  if (url.pathname === "/api/plugins/bindings")
    return Response.json({ bots: { b2: [{ id: "telegram", scope: "mine" }] } });
  if (url.pathname === "/api/identity/status")
    return Response.json({ state: "active", userId: "u1", isAdmin: false });
  return Response.json({ error: { code: "TEST", message: url.pathname } }, { status: 500 });
}) as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
  requests.length = 0;
});

async function mount() {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { PluginPage } = await import("./plugin-page");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <PluginPage pluginId="telegram" isAdmin={false} />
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
  await act(async () => void (await new Promise((r) => setTimeout(r, 200))));
  mounted.push(() => act(async () => root.unmount()));
}

describe("a plugin's page and its bots", () => {
  test("asks once for every bot's plugins, and shows who uses this one", async () => {
    await mount();
    expect(requests.filter((r) => r.includes("/api/plugins/bindings"))).toHaveLength(1);
    expect(requests.filter((r) => /\/api\/bots\/[^/]+\/plugins/.test(r))).toEqual([]);
    const switches = [...win.document.querySelectorAll('[role="switch"], input[type="checkbox"]')]
      .map((el) => el as unknown as HTMLElement)
      .filter((el) => /Telegram/.test(el.getAttribute("aria-label") ?? ""));
    expect(
      switches.map((el) => [
        el.getAttribute("aria-label"),
        el.getAttribute("aria-checked") === "true" || (el as HTMLInputElement).checked === true,
      ]),
    ).toEqual([
      [expect.stringContaining("Ada"), false],
      [expect.stringContaining("Bo"), true],
      [expect.stringContaining("Cy"), false],
    ]);
  });
});
