import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
});

async function mount(meta: Record<string, unknown> | undefined) {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { FailedNote } = await import("./failed-note");
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <FailedNote meta={meta as never} /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  mounted.push(() => act(async () => root.unmount()));
  return host as unknown as HTMLElement;
}

test("a limit that named its window and its reset says both and links to the limits", async () => {
  const host = await mount({
    error: "quota",
    limit: { window: "five_hour", resetsAt: "2099-01-01T15:10:00.000Z" },
  });
  const text = host.textContent ?? "";
  expect(text).toContain("Limit reached: 5-hour window.");
  expect(text).toContain("It resets");
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/ai-limits");
});

test("a limit with nothing parsed still says it was a limit", async () => {
  const host = await mount({ error: "quota" });
  expect(host.textContent).toContain("Usage limit reached.");
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/ai-limits");
});

test("another failure keeps the plain line and no limits link", async () => {
  const host = await mount({ error: "failed" });
  expect(host.textContent).toContain("This reply failed.");
  expect(host.querySelector("a")).toBeNull();
  const none = await mount(undefined);
  expect(none.textContent).toContain("This reply failed.");
});
