import { afterAll, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => Response.json({ statuses: [] })) as unknown as typeof fetch;
afterAll(() => void (globalThis.fetch = realFetch));

const { BotsContext } = await import("@/components/bot-identity");
const { Response: Message } = await import("./response");

const ID = "0198f0a0-0000-7000-8000-000000000001";

test("a mention of a bot that was not listed yet becomes its chip once it is", async () => {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let list: (bots: ReadonlyMap<string, unknown>) => void = () => {};
  function Page() {
    const [bots, setBots] = useState<ReadonlyMap<string, unknown>>(new Map());
    list = setBots;
    return (
      <QueryClientProvider client={client}>
        <BotsContext.Provider value={bots as never}>
          <Message text={`Created [@Scout](bot:${ID}).`} />
        </BotsContext.Provider>
      </QueryClientProvider>
    );
  }
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  const settle = (work: () => void) =>
    act(async () => {
      work();
      await new Promise((r) => setTimeout(r, 50));
    });
  await settle(() => root.render(<RouterProvider router={router} />));
  expect(host.textContent).toContain("Created @Scout.");
  await settle(() => list(new Map([[ID, { id: ID, name: "Scout Prime" }]])));
  // The chip shows the bot's name as it is now.
  expect(host.textContent).toContain("@Scout Prime");
  await act(async () => root.unmount());
});
