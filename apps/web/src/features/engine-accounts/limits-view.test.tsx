import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import type { AccountLimits } from "@zetta/core/account-limits";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const HOUR = 3_600_000;
const inHours = (n: number) => new Date(Date.now() + n * HOUR + 30_000).toISOString();
const account = (id: string, engine: string, more: object = {}) => ({
  id,
  engine,
  kind: "token",
  provider: null,
  label: "Subscription",
  use: "default",
  state: "active",
  checkedAt: null,
  createdAt: "2030-01-01T00:00:00.000Z",
  ...more,
});
const reading = (accountId: string, more: Partial<AccountLimits> = {}): AccountLimits => ({
  accountId,
  state: "ok",
  windows: [],
  plan: null,
  checkedAt: new Date().toISOString(),
  ...more,
});

let uncovered: { engine: string; reason: string; bots: string[] }[] = [];
let items: {
  account: ReturnType<typeof account>;
  limits: AccountLimits;
  restingUntil?: string | null;
}[] = [];
const sent: string[] = [];
globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const { pathname } = new URL(String(input));
  if ((init?.method ?? "GET") !== "GET") sent.push(`${init!.method} ${pathname}`);
  if (pathname === "/api/engine-accounts/limits")
    return Response.json({ items, nextCursor: null, uncovered });
  if (pathname === "/api/engine-accounts/limits/refresh") return Response.json({ items });
  return Response.json({ error: { code: "TEST", message: pathname } }, { status: 500 });
}) as typeof fetch;

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 60))));
const text = () => win.document.body.textContent ?? "";
const bars = () =>
  [...win.document.querySelectorAll('[role="progressbar"]')].map((bar) => ({
    value: bar.getAttribute("aria-valuenow"),
    name:
      bar.getAttribute("aria-label") ??
      win.document.getElementById(bar.getAttribute("aria-labelledby") ?? "")?.textContent,
  }));

let unmount: (() => Promise<void>) | undefined;
async function mount(page: "view" | "page" = "view") {
  const { AccountLimitsView } = await import("./limits-view");
  const { AiLimitsPage } = await import("./ai-limits-page");
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  // The app's own client: refreshing invalidates the queries of that one.
  const { queryClient } = await import("@/lib/query-client");
  queryClient.clear();
  const errors: string[] = [];
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient}>
          {page === "page" ? (
            <AiLimitsPage />
          ) : (
            <AccountLimitsView onError={(m) => errors.push(m)} />
          )}
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();
  unmount = () => act(async () => root.unmount());
  return { errors };
}

beforeEach(() => {
  sent.length = 0;
  items = [];
  uncovered = [];
});
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  win.document.body.replaceChildren();
});

test("each account shows its vendor's windows: a bar, the percent used and when it starts over", async () => {
  items = [
    {
      account: account("a", "claude-code", { label: "Work Claude" }),
      limits: reading("a", {
        windows: [
          { id: "five_hour", meter: "metered", usedPercent: 82, resetsAt: inHours(3) },
          { id: "weekly", meter: "metered", usedPercent: 12.5, resetsAt: inHours(48) },
        ],
      }),
    },
    {
      account: account("b", "codex", { kind: "login", label: "Home ChatGPT" }),
      limits: reading("b", {
        plan: "plus",
        windows: [{ id: "five_hour", meter: "metered", usedPercent: 4, resetsAt: null }],
      }),
    },
    {
      account: account("c", "pi", { kind: "login", provider: "github-copilot", label: "Copilot" }),
      limits: reading("c", {
        windows: [
          {
            id: "monthly_premium",
            meter: "metered",
            usedPercent: 60,
            resetsAt: inHours(100),
            used: 180,
            total: 300,
          },
        ],
      }),
    },
  ];
  await mount();
  const page = text();
  expect(page).toContain("Work Claude");
  expect(page).toContain("Claude · Claude Code");
  expect(page).toContain("ChatGPT · plus · Codex");
  expect(page).toContain("GitHub Copilot · Pi");
  expect(page).toContain("5-hour window");
  expect(page).toContain("82% used");
  expect(page).toContain("12.5% used");
  expect(page).toContain("Resets in 3h");
  expect(page).toContain("180 of 300 used");
  expect(page).toContain("Premium requests this month");
  // One bar per window, each named by account and window, so a screen reader can tell them apart.
  expect(bars()).toEqual([
    { value: "82", name: "Work Claude · 5-hour window" },
    { value: "12.5", name: "Work Claude · Weekly" },
    { value: "4", name: "Home ChatGPT · 5-hour window" },
    { value: "60", name: "Copilot · Premium requests this month" },
  ]);
});

test("an unlimited window has no bar, and a reset that has passed asks to check again", async () => {
  items = [
    {
      account: account("a", "pi", { kind: "login", provider: "github-copilot" }),
      limits: reading("a", {
        windows: [
          {
            id: "monthly_premium",
            meter: "unlimited",
            usedPercent: 0,
            resetsAt: new Date(Date.now() - HOUR).toISOString(),
          },
        ],
      }),
    },
  ];
  await mount();
  expect(text()).toContain("Unlimited");
  expect(text()).toContain("Reset due, check again");
  expect(bars()).toEqual([]);
});

test("an account with no windows says why, and a sign-in that needs attention links to Accounts", async () => {
  items = [
    {
      account: account("k", "deepseek", { kind: "api_key", provider: "deepseek", label: "Key" }),
      limits: reading("k", { state: "per_use" }),
    },
    {
      account: account("s", "claude-code", { label: "Old" }),
      limits: reading("s", { state: "signed_out" }),
    },
    {
      account: account("w", "codex", { kind: "login", use: "workspace", label: "Team" }),
      limits: reading("w", { state: "expired" }),
    },
    {
      account: account("u", "claude-code", { label: "Offline" }),
      limits: reading("u", { state: "unreachable" }),
    },
  ];
  await mount();
  const page = text();
  expect(page).toContain("DeepSeek · DeepSeek");
  expect(page).toContain("Billed per use. A key has no cap to show here.");
  expect(page).toContain("Signed out. Sign in again to see its limits.");
  expect(page).toContain("The sign-in is old. Run a bot on this account to renew it");
  expect(page).toContain("Could not reach the vendor.");
  expect(page).toContain("Workspace");
  expect(bars()).toEqual([]);
  // Only the two a person can fix by signing in again lead to Accounts, as an in-app link.
  const links = [...win.document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
  expect(links).toEqual(["/studio/accounts", "/studio/accounts"]);
});

test("Check again reads every account from its vendor and then shows the new reading", async () => {
  items = [
    {
      account: account("a", "claude-code"),
      limits: reading("a", {
        windows: [{ id: "five_hour", meter: "metered", usedPercent: 10, resetsAt: null }],
      }),
    },
  ];
  await mount();
  expect(text()).toContain("10% used");
  items = [
    {
      account: account("a", "claude-code"),
      limits: reading("a", {
        windows: [{ id: "five_hour", meter: "metered", usedPercent: 55, resetsAt: null }],
      }),
    },
  ];
  const button = [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Check again",
  )!;
  await act(async () => button.click());
  await settle();
  expect(sent).toEqual(["POST /api/engine-accounts/limits/refresh"]);
  expect(text()).toContain("55% used");
});

test("with no account there is nothing to read, and a way to connect one", async () => {
  await mount();
  expect(text()).toContain("No accounts connected yet.");
  expect(win.document.querySelector("a")?.getAttribute("href")).toBe("/studio/accounts");
});

test("the page of its own has a title, says what it is for, and shows the accounts", async () => {
  items = [
    {
      account: account("a", "claude-code", { label: "Work Claude" }),
      limits: reading("a", {
        windows: [{ id: "five_hour", meter: "metered", usedPercent: 30, resetsAt: null }],
      }),
    },
  ];
  await mount("page");
  expect(win.document.querySelector("h1")?.textContent).toBe("AI limits");
  expect(text()).toContain("What each connected account may still use");
  expect(text()).toContain("Work Claude");
  expect(text()).toContain("30% used");
});

test("an engine with bots and no account is listed with its bots and a way to connect one, never left out", async () => {
  items = [
    {
      account: account("a", "pi", { kind: "login", provider: "openai-codex", label: "ChatGPT" }),
      limits: reading("a", {
        windows: [{ id: "weekly", meter: "metered", usedPercent: 0, resetsAt: null }],
      }),
    },
  ];
  uncovered = [
    { engine: "claude-code", reason: "server_login", bots: ["Zetta", "Bartender", "Alfred"] },
    { engine: "codex", reason: "no_account", bots: ["Scribe"] },
  ];
  await mount();
  const page = text();
  expect(page).toContain("ChatGPT");
  expect(page).toContain("Claude Code");
  expect(page).toContain("Zetta, Bartender, Alfred");
  expect(page).toContain("3 bots run on this server's own sign-in");
  expect(page).toContain("1 bot has no account for this engine, so it cannot run.");
  expect(page).toContain("Connect Claude Code");
  const links = [...win.document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
  expect(links).toEqual(["/studio/accounts?engine=claude-code", "/studio/accounts?engine=codex"]);
  // With nothing connected at all the page still names them, instead of saying there is nothing.
  items = [];
  await unmount?.();
  win.document.body.replaceChildren();
  await mount();
  expect(text()).not.toContain("No accounts connected yet.");
  expect(text()).toContain("Claude Code");
});

test("an account that hit a limit says when it is back, and one whose rest is over says nothing", async () => {
  items = [
    {
      account: account("a", "claude-code", { label: "Work Claude" }),
      limits: reading("a"),
      restingUntil: inHours(2),
    },
    {
      account: account("b", "claude-code", { label: "Personal Claude" }),
      limits: reading("b"),
      restingUntil: new Date(Date.now() - HOUR).toISOString(),
    },
    {
      account: account("c", "claude-code", { label: "Spare" }),
      limits: reading("c"),
      restingUntil: null,
    },
  ];
  await mount();
  expect(text().match(/Resting, back/g)).toHaveLength(1);
});
