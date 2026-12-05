import { afterAll, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

// Moving a hook writes the position of every hook, so the screen must hold every page of them.
const win = setupDom();
const hooks = ["one", "two", "three"].map((value, position) => ({
  id: `h-${value}`,
  kind: "add_context" as const,
  pattern: "",
  value,
  enabled: true,
  position,
}));
const patched: [string, number][] = [];
const real = globalThis.fetch;
(globalThis as { fetch: unknown }).fetch = async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  if (init?.method === "PATCH") {
    const id = url.pathname.split("/").pop()!;
    patched.push([id, (JSON.parse(String(init.body)) as { position: number }).position]);
    return Response.json({ hook: hooks.find((h) => h.id === id) });
  }
  // One hook a page.
  const at = Number(url.searchParams.get("cursor") ?? 0);
  return Response.json({
    items: [hooks[at]],
    nextCursor: at + 1 < hooks.length ? String(at + 1) : null,
  });
};
afterAll(() => {
  globalThis.fetch = real;
});

const { BotHooks } = await import("./bot-hooks");
const { SidebarDataProvider } = await import("./sidebar-data");

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));

test("every hook is there to be moved, whatever page it came on, and none is lost", async () => {
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as never);
  await act(async () =>
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <SidebarDataProvider>
          <BotHooks bot={{ id: "b1", name: "Bot" } as never} />
        </SidebarDataProvider>
      </QueryClientProvider>,
    ),
  );
  await settle();
  const rows = () => [...host.querySelectorAll("ol li")].map((li) => li.textContent ?? "");
  expect(rows()).toHaveLength(3);
  // The last hook, which came on the third page, moves up.
  const up = host.querySelectorAll('button[aria-label^="Move"][aria-label$="up"]');
  await act(
    async () =>
      void (up[2] as unknown as HTMLElement).dispatchEvent(
        new win.MouseEvent("click", { bubbles: true }) as never,
      ),
  );
  await settle();
  expect(patched).toEqual([
    ["h-three", 1],
    ["h-two", 2],
  ]);
  expect(rows()).toHaveLength(3);
  expect(rows()[1]).toContain("three");
  await act(async () => root.unmount());
});
