import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

// The integration and machine lists come a page at a time: what each screen asks for, and what it must never lose.
const win = setupDom();

const CHAT = "00000000-0000-7000-8000-0000000000a1";
const TOOLS = ["alpha", "beta", "gamma"].map((name) => ({ name, description: "" }));

const requests: string[] = [];
const puts: unknown[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (init?.method === "PUT") {
    const body = JSON.parse(String(init.body));
    puts.push(body);
    return Response.json(body);
  }
  requests.push(`${url.pathname}${url.search}`);
  const second = url.searchParams.has("cursor");
  /** Two pages: the first `size` items, then the rest. */
  const two = <T,>(all: T[], size: number, extra: object = {}) =>
    Response.json({
      ...extra,
      items: second ? all.slice(size) : all.slice(0, size),
      nextCursor: second || all.length <= size ? null : "next",
    });
  if (url.pathname === "/api/bots/b1/integrations/s1/tools")
    return two(TOOLS, 2, { toolsMode: "selected", allowedTools: ["alpha", "beta", "gamma"] });
  if (url.pathname === "/api/sources")
    return two(
      ["First feed", "Second feed"].map((label) => ({ id: label, label, kind: "rss" })),
      1,
    );
  if (url.pathname === "/api/bots/b1/connections")
    return two([{ key: "main", provider: "anthropic", status: "missing" }], 1);
  if (url.pathname === "/api/connections")
    return two(
      ["Work", "Home"].map((label) => ({
        id: label,
        label,
        provider: "anthropic",
        state: "active",
        revision: 1,
      })),
      1,
      { configured: true, providers: ["anthropic"] },
    );
  if (url.pathname === "/api/phone/offer") return Response.json({ on: true });
  if (url.pathname === "/api/phone/calls/live")
    return two(
      [{ id: "c1", botName: "Caller", number: null, status: "ringing", requestedIn: CHAT }],
      1,
    );
  return Response.json({ error: { code: "TEST", message: url.pathname } }, { status: 404 });
}) as typeof fetch;

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  requests.length = 0;
  puts.length = 0;
});
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 80))));

async function mount(node: ReactNode) {
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  await act(async () => {
    root = createRoot(host as unknown as Element);
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        {node}
      </QueryClientProvider>,
    );
  });
  await settle();
  return host as unknown as HTMLElement;
}
const button = (host: HTMLElement, label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
const press = async (el: Element | undefined | null) => {
  if (!el) throw new Error("nothing to press");
  await act(async () => (el as HTMLElement).click());
  await settle();
};

test("the tool allow list holds every page, so saving it keeps the tools past the first", async () => {
  const { ToolPicker } = await import("./tool-picker");
  const host = await mount(<ToolPicker botId="b1" serverId="s1" name="Files" />);
  await press(host.querySelector("summary"));
  await settle();
  const boxes = [...host.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
  expect(boxes).toHaveLength(3);
  await press(boxes[0]);
  expect(puts).toEqual([{ toolsMode: "selected", allowedTools: ["beta", "gamma"] }]);
});

test("sources load the next page from the end of the list", async () => {
  const { Sources } = await import("../studio/sources");
  const host = await mount(<Sources onError={() => {}} />);
  expect(host.textContent).toContain("First feed");
  expect(host.textContent).not.toContain("Second feed");
  await press(button(host, "Load more"));
  expect(requests).toContain("/api/sources?cursor=next");
  expect(host.textContent).toContain("Second feed");
});

test("a bot's required account offers the person's active accounts of that provider, searched on the server", async () => {
  const { BotAccounts } = await import("../chat/bot-accounts");
  const bot = { id: "b1", version: 1, canEdit: false, requiredConnections: [] };
  const host = await mount(<BotAccounts bot={bot as never} onBotChange={() => {}} />);
  expect(requests).toContain("/api/connections?provider=anthropic&state=active");
  expect(host.querySelector("input[type=search]")).not.toBeNull();
  await press(button(host, "Load more"));
  expect(requests).toContain("/api/connections?provider=anthropic&state=active&cursor=next");
  expect([...host.querySelectorAll("option")].map((o) => o.textContent)).toEqual(
    expect.arrayContaining(["Work", "Home"]),
  );
});

test("the live calls asked for are the ones of the open chat", async () => {
  const { PhoneLiveCalls } = await import("../phone/live-calls");
  const host = await mount(<PhoneLiveCalls conversationId={CHAT} />);
  expect(requests).toContain(`/api/phone/calls/live?conversationId=${CHAT}`);
  expect(host.textContent).toContain("Caller is calling a number");
});
