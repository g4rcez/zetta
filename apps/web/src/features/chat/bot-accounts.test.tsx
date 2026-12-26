import { afterEach, expect, test } from "bun:test";
import { waitFor } from "@zetta/core/wait-for";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import type { Bot } from "./chat-client";

const win = setupDom();
const BOT = "01a19da2-3c92-783a-b90d-c35975f3c6b1";
let chosen: { id: string; label: string } | null = null;
globalThis.fetch = (async (input: URL | Request | string) => {
  const { pathname } = new URL(input instanceof Request ? input.url : String(input));
  if (pathname === `/api/bots/${BOT}/connections`)
    return Response.json({
      items: [
        {
          key: "main",
          provider: "anthropic",
          status: chosen ? "ready" : "missing",
          connection: chosen,
        },
      ],
      nextCursor: null,
    });
  // The first page of the person's accounts does not hold the chosen one.
  return Response.json({
    configured: true,
    providers: ["anthropic"],
    items: [{ id: "k2", provider: "anthropic", label: "Another key", state: "active" }],
    nextCursor: null,
  });
}) as typeof fetch;
const { BotAccounts } = await import("./bot-accounts");

let unmount = () => {};
afterEach(async () => {
  await act(async () => unmount());
});
async function mount() {
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as never);
  unmount = () => root.unmount();
  const bot = { id: BOT, version: 1, canEdit: false, requiredConnections: [] } as unknown as Bot;
  await act(async () =>
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <BotAccounts bot={bot} onBotChange={() => {}} />
      </QueryClientProvider>,
    ),
  );
  const field = await waitFor(async () => {
    await act(async () => {});
    const select = host.querySelector("select") as unknown as HTMLSelectElement | null;
    return select && !select.disabled ? select : undefined;
  });
  return field;
}

test("the account chosen for the bot is the one the field shows, also when it is not on the first page", async () => {
  chosen = { id: "k1", label: "My key" };
  const field = await mount();
  expect(field.value).toBe("k1");
  expect([...field.options].map((o) => o.textContent)).toContain("My key");
});

test("with nothing chosen the field asks for a choice", async () => {
  chosen = null;
  expect((await mount()).value).toBe("");
});
