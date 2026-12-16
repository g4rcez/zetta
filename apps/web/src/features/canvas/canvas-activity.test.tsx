import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CanvasNodeRow } from "@zetta/core/canvas";
import { waitFor } from "@zetta/core/wait-for";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
afterEach(() => {
  win.document.body.innerHTML = "";
});

const FLOW = "00000000-0000-7000-8000-0000000000d1";
const NODE = "00000000-0000-7000-8000-0000000000d2";
let status = 200;
globalThis.fetch = (async (input: URL | string) => {
  const url = new URL(String(input));
  if (url.pathname === `/api/workflows/${FLOW}/runs`)
    return status === 200
      ? Response.json({ items: [], nextCursor: null })
      : Response.json({ error: { code: "TEST", message: "down" } }, { status });
  return Response.json({ error: { code: "TEST", message: url.pathname } }, { status: 500 });
}) as typeof fetch;

const text = () => win.document.body.textContent ?? "";
const node: CanvasNodeRow = {
  id: NODE,
  kind: "workflow",
  refId: FLOW,
  x: 0,
  y: 0,
  w: 100,
  h: 60,
  z: 0,
  parentId: null,
  data: {},
  rev: 1,
};
/** Mounts the panel and waits until `shown` is on the page (no fixed sleep). */
async function mount(shown: string) {
  const { ActivityPanel } = await import("./canvas-activity");
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () =>
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ActivityPanel nodes={[node]} />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await waitFor(() => text().includes(shown), { message: `"${shown}" never showed` });
  });
  return () => act(async () => root.unmount());
}

test("a failed read of the runs says so and does not read as 'has not run yet'", async () => {
  status = 500;
  const unmount = await mount("The runs could not be loaded.");
  expect(text()).toContain("The runs could not be loaded.");
  expect(text()).not.toContain("Has not run yet.");
  await unmount();
});

test("an automation with no runs reads as 'has not run yet'", async () => {
  status = 200;
  const unmount = await mount("Has not run yet.");
  expect(text()).toContain("Has not run yet.");
  expect(text()).not.toContain("The runs could not be loaded.");
  await unmount();
});
