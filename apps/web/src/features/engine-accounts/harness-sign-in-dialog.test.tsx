import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { ENGINE_SIGN_IN } from "@zetta/core/engine-accounts";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const BOT = "00000000-0000-7000-8000-0000000000b1";
const account = (id: string, more: object = {}) => ({
  id,
  engine: "codex",
  kind: "login",
  provider: null,
  label: id,
  use: "default",
  state: "active",
  checkedAt: null,
  createdAt: "2030-01-01T00:00:00.000Z",
  ...more,
});
let accounts: ReturnType<typeof account>[] = [];
let signIn: { engine: string; fix: string } | null = null;
let chosen: string | null = null;
let sent: string[] = [];

globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const { pathname } = new URL(String(input));
  const method = init?.method ?? "GET";
  if (method !== "GET") sent.push(`${method} ${pathname}`);
  if (pathname === "/api/bots/status")
    return Response.json({
      items: [
        {
          botId: BOT,
          status: signIn ? "error" : "available",
          reason: "x",
          task: null,
          openTasks: 0,
          signIn,
        },
      ],
      nextCursor: null,
    });
  if (pathname === "/api/bots" || pathname === `/api/bots/${BOT}`)
    return Response.json({
      items: [{ id: BOT, name: "Ada", harness: "codex" }],
      bot: { id: BOT, name: "Ada", harness: "codex" },
      nextCursor: null,
    });
  if (pathname === "/api/harnesses")
    return Response.json({
      items: [{ harness: "codex", label: "Codex", installed: true, status: "needs_login" }],
      nextCursor: null,
    });
  if (pathname === "/api/engine-accounts/")
    return Response.json({
      items: accounts,
      nextCursor: null,
      workspace: [],
      mayConnectForWorkspace: false,
      sealed: true,
      serverLogin: "off",
      runtime: "ready",
      methods: ENGINE_SIGN_IN,
    });
  if (pathname === "/api/engine-accounts/sign-in" || pathname === "/api/engine-accounts/sign-in/s1")
    return Response.json({
      signIn: {
        id: "s1",
        engine: "codex",
        method: "subscription",
        state: method === "GET" ? "done" : "starting",
        url: null,
        code: null,
        input: "none",
        message: null,
        accountId: method === "GET" ? "new" : null,
      },
    });
  if (pathname === "/api/engine-accounts/new/default") {
    // The server says the bot is signed in only once the account it names is the new one.
    if (!chosen) signIn = null;
    return Response.json({ account: account("new") });
  }
  if (pathname === `/api/engine-accounts/bots/${BOT}`) {
    if (method === "PUT") {
      chosen = (JSON.parse(String(init!.body)) as { accountId: string }).accountId;
      signIn = null;
    }
    return Response.json({ choice: { botId: BOT, accountId: chosen } });
  }
  return Response.json({ error: { code: "TEST", message: pathname } }, { status: 500 });
}) as typeof fetch;

const settle = (ms = 80) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const dialog = () => win.document.querySelector('[role="dialog"]');
const mark = () => win.document.querySelector('[aria-label="Disconnected: sign in again"]');
const press = async (name: string) => {
  const button = [...win.document.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!button) throw new Error(`no button "${name}"`);
  await act(async () => button.click());
  await settle();
};

let root: ReturnType<typeof createRoot> | undefined;
let opened = 0;
beforeEach(async () => {
  accounts = [];
  chosen = null;
  sent = [];
  opened = 0;
  signIn = { engine: "codex", fix: "connect" };
  const { HarnessSignInDialog } = await import("./harness-sign-in-dialog");
  const { openBot } = await import("./sign-in-prompt");
  const { BotStatusDot } = await import("@/components/bot-status");
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { queryClient } = await import("@/lib/query-client");
  queryClient.clear();
  const router = createRouter({
    history: createMemoryHistory(),
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient}>
          <BotStatusDot botId={BOT} />
          <button type="button" onClick={() => openBot(BOT, () => void opened++)}>
            Ada
          </button>
          <HarnessSignInDialog />
        </QueryClientProvider>
      ),
    }),
  });
  const host = win.document.createElement("div");
  win.document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<RouterProvider router={router} />));
  await settle(150);
});
afterEach(async () => {
  // A press on the connected bot forgets that it was asked, so each test starts as the first time.
  signIn = null;
  const { refreshBotStatus } = await import("../bots/status");
  await act(async () => refreshBotStatus());
  await settle();
  await press("Ada");
  await act(async () => root?.unmount());
  win.document.body.innerHTML = "";
});

test("a disconnected bot is marked, and its first press asks for its own engine's sign-in; the next opens the chat", async () => {
  expect(mark()).not.toBeNull();
  await press("Ada");
  expect(opened).toBe(0);
  expect(dialog()?.textContent).toContain("Codex is disconnected");
  expect(dialog()?.textContent).toContain("Connect my account");
  await press("Not now");
  expect(dialog()).toBeNull();
  expect(opened).toBe(1);
  await press("Ada");
  expect(dialog()).toBeNull();
  expect(opened).toBe(2);
});

test("signing in uses the new account, opens the chat and takes the mark away", async () => {
  // The bot names an account of the person's that the provider refused: the new one takes its place there too.
  accounts = [account("old")];
  chosen = "old";
  await press("Ada");
  await press("Connect another account");
  await press("Sign in with your ChatGPT plan");
  await press("Start sign-in");
  await settle(200);
  expect(sent).toEqual([
    "POST /api/engine-accounts/sign-in",
    "PUT /api/engine-accounts/new/default",
    `PUT /api/engine-accounts/bots/${BOT}`,
  ]);
  expect(dialog()).toBeNull();
  expect(opened).toBe(1);
  expect(mark()).toBeNull();
});

test("a bot on its owner's account offers no sign-in, only who to ask", async () => {
  signIn = { engine: "codex", fix: "owner" };
  const { refreshBotStatus } = await import("../bots/status");
  await act(async () => refreshBotStatus());
  await settle();
  await press("Ada");
  expect(dialog()?.textContent).toContain("Ask the owner");
  expect(dialog()?.textContent).not.toContain("Connect my account");
  await press("Not now");
});

test("a connected bot opens at once", async () => {
  signIn = null;
  const { refreshBotStatus } = await import("../bots/status");
  await act(async () => refreshBotStatus());
  await settle();
  expect(mark()).toBeNull();
  await press("Ada");
  expect(dialog()).toBeNull();
  expect(opened).toBe(1);
});
