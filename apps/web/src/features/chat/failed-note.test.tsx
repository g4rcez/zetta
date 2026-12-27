import { afterEach, expect, test } from "bun:test";
import { waitFor } from "@zetta/core/wait-for";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const BOT = "00000000-0000-7000-8000-0000000000b1";
let signIn: { engine: string; fix: string } | null = null;
globalThis.fetch = (async () =>
  Response.json({
    items: [{ botId: BOT, status: "error", reason: "x", task: null, openTasks: 0, signIn }],
    nextCursor: null,
  })) as unknown as typeof fetch;

const mounted: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
});

const settled = (check: () => unknown) =>
  waitFor(async () => {
    // React shows what changed when an `act` ends.
    await act(async () => {});
    return check();
  });

async function mount(meta: Record<string, unknown> | undefined) {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { FailedNote } = await import("./failed-note");
  const { queryClient } = await import("@/lib/query-client");
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient}>
          <FailedNote meta={meta as never} botId={BOT} />
        </QueryClientProvider>
      ),
    }),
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

test("the engine's own code and words are shown, with its real name", async () => {
  const host = await mount({
    error: "failed",
    engine: "claude-code",
    body: "notice",
    reason: { code: "ENOENT", text: "Error: spawn rg ENOENT" },
  });
  expect(host.textContent).toBe(
    "[ENOENT] Claude Code could not answer. Try again.Error: spawn rg ENOENT",
  );
});

test("a failure Zetta found by itself has Zetta's code, and a half-written reply keeps the plain line", async () => {
  expect((await mount({ error: "timeout", engine: "pi", body: "notice" })).textContent).toBe(
    "[TIMEOUT] Pi took too long and was stopped. Try a shorter request.",
  );
  expect(
    (await mount({ error: "failed", engine: "pi", reason: { code: "EXIT 1" } })).textContent,
  ).toBe("[EXIT 1] This reply failed.");
});

test("a disconnected engine offers its sign-in, and once it is connected only a look at the account", async () => {
  const meta = {
    error: "auth_required",
    engine: "claude-code",
    body: "notice",
    reason: { code: "401 authentication_error", text: "Invalid API key" },
  };
  signIn = { engine: "claude-code", fix: "connect" };
  const host = await mount(meta);
  await settled(() => host.querySelector("button"));
  expect(host.textContent).toContain("[401 authentication_error] Claude Code is disconnected.");
  expect(host.querySelector("button")?.textContent).toBe("Connect Claude Code");
  host.querySelector("button")!.click();
  const { signInPrompt } = await import("../engine-accounts/sign-in-prompt");
  expect(signInPrompt()?.botId).toBe(BOT);

  signIn = null;
  const { refreshBotStatus } = await import("../bots/status");
  await act(async () => refreshBotStatus());
  await settled(() => !host.querySelector("button"));
  expect(host.querySelector("button")).toBeNull();
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/studio/accounts?engine=claude-code");
});
