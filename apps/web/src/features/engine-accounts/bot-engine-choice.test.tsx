import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { ENGINE_SIGN_IN } from "@zetta/core/engine-accounts";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const BOT = "00000000-0000-7000-8000-0000000000b1";
const account = (id: string, engine: string, label: string, more: object = {}) => ({
  id,
  engine,
  kind: "token",
  provider: null,
  label,
  use: "default",
  state: "active",
  checkedAt: null,
  createdAt: "2030-01-01T00:00:00.000Z",
  ...more,
});
const OWN_ACCOUNTS = [
  account("acc-claude", "claude-code", "Personal"),
  account("acc-claude-2", "claude-code", "Work", { use: "extra" }),
  account("acc-codex", "codex", "ChatGPT"),
  account("acc-gone", "codex", "Old", { state: "signed_out", use: "extra" }),
];
let accounts = OWN_ACCOUNTS;
let choice: Record<string, unknown> = {};
let workspaceAccounts: ReturnType<typeof account>[] = [];
let backups: string[] = [];
let resting: Record<string, string> = {};
const base = {
  botId: BOT,
  owner: false,
  ownerPays: false,
  default: { harness: "claude-code", model: null, effort: "high" },
  accountId: null,
  sharedAccount: "asker",
};
const sent: { method: string; path: string; body: Record<string, unknown> | null }[] = [];

globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
  if (method !== "GET") sent.push({ method, path: url.pathname, body });
  if (url.pathname === "/api/harnesses")
    return Response.json({
      nextCursor: null,
      items: ["claude-code", "codex", "pi"]
        .map((harness) => ({ harness, installed: true }))
        .concat({ harness: "omp", installed: false }),
    });
  if (url.pathname === "/api/engine-accounts/")
    return Response.json({
      items: accounts,
      nextCursor: null,
      workspace: workspaceAccounts,
      sealed: true,
      serverLogin: "allowed",
      runtime: "ready",
      methods: ENGINE_SIGN_IN,
    });
  if (url.pathname === `/api/engine-accounts/bots/${BOT}`) {
    if (method === "PUT") choice = { ...choice, ...body };
    return Response.json({ choice });
  }
  if (url.pathname === `/api/engine-accounts/bots/${BOT}/fallbacks`) {
    if (method === "PUT") backups = (body?.accountIds as string[]) ?? [];
    return Response.json({
      botId: BOT,
      max: 5,
      accounts: backups.map((id) => ({
        ...[...accounts, ...workspaceAccounts].find((a) => a.id === id)!,
        restingUntil: resting[id] ?? null,
      })),
    });
  }
  if (url.pathname === `/api/engine-accounts/bots/${BOT}/shared`) {
    choice = { ...choice, ...body };
    return Response.json({ botId: BOT, ...body });
  }
  return Response.json({ error: { code: "TEST", message: url.pathname } }, { status: 500 });
}) as typeof fetch;

const settle = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
/** The select whose label holds this text. */
const select = (label: string) =>
  [...win.document.querySelectorAll("select")].find((s) =>
    (s.closest("label")?.textContent ?? s.parentElement?.parentElement?.textContent ?? "").includes(
      label,
    ),
  ) as HTMLSelectElement | undefined;
/** The choices of a select, without the empty first one the Select component adds by itself. */
const options = (s: HTMLSelectElement | undefined) =>
  [...(s?.options ?? [])].map((o) => o.value).filter(Boolean);
async function choose(s: HTMLSelectElement, value: string) {
  await act(async () => {
    s.value = value;
    s.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
  });
  await settle();
}
const engineRadios = () => win.document.querySelectorAll('input[name="engine"]');
const save = () =>
  [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent === "Save",
  ) as HTMLButtonElement;

let root: ReturnType<typeof createRoot> | undefined;
async function mount() {
  const { BotEngineChoice } = await import("./bot-engine-choice");
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { queryClient } = await import("@/lib/query-client");
  queryClient.clear();
  function Harness() {
    const [botId] = useState(BOT);
    return (
      <QueryClientProvider client={queryClient}>
        <BotEngineChoice botId={botId} />
      </QueryClientProvider>
    );
  }
  const router = createRouter({
    routeTree: createRootRoute({ component: Harness }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const host = win.document.createElement("div") as unknown as Element;
  (win.document.body as unknown as Element).append(host);
  root = createRoot(host);
  await act(async () => root!.render(<RouterProvider router={router as never} />));
  await settle(120);
}
beforeEach(() => {
  choice = { ...base };
  accounts = OWN_ACCOUNTS;
  workspaceAccounts = [];
  backups = [];
  resting = {};
  sent.length = 0;
});
afterEach(async () => {
  await act(async () => root?.unmount());
  win.document.body.replaceChildren();
});

test("someone who is not the owner reads the bot's engine, model and thinking level, and picks only their account", async () => {
  await mount();
  expect(text()).toContain("This bot is someone else's, and its owner sets how it runs.");
  expect(text()).toContain("EngineClaude Code");
  expect(text()).toContain("ModelHarness default");
  expect(text()).toContain("ThinkingHigh");
  // Nothing to change the configuration with: the account, and the one that adds a backup account.
  expect(engineRadios()).toHaveLength(0);
  expect(select("Model")).toBeUndefined();
  expect(win.document.querySelectorAll("select")).toHaveLength(2);
  // Their accounts for the bot's engine, none of another one.
  expect(options(select("Account"))).toEqual(["default", "acc-claude", "acc-claude-2"]);
  expect(save().disabled).toBe(true);

  await choose(select("Account")!, "acc-claude-2");
  await act(async () => save().click());
  await settle();
  expect(sent).toEqual([
    {
      method: "PUT",
      path: `/api/engine-accounts/bots/${BOT}`,
      body: { accountId: "acc-claude-2" },
    },
  ]);
  // Who pays in a room is the owner's to set.
  expect(select("This account is used")).toBeUndefined();
});

test("an engine with no thinking setting shows none, and a bot with no level says the engine's default", async () => {
  choice = { ...base, default: { harness: "cursor", model: null, effort: null } };
  await mount();
  expect(text()).not.toContain("Thinking");
  await act(async () => root?.unmount());
  win.document.body.replaceChildren();
  choice = { ...base, default: { harness: "codex", model: "gpt-5", effort: null } };
  await mount();
  expect(text()).toContain("ThinkingEngine default");
});

test("with no account for the engine the page says so and links to where one is connected", async () => {
  accounts = accounts.filter((a) => a.engine !== "claude-code");
  await mount();
  expect(text()).toContain("You have no account for Claude Code.");
  expect(win.document.querySelector('a[href="/studio/accounts"]')).not.toBeNull();
  accounts = [
    account("acc-claude", "claude-code", "Personal"),
    account("acc-claude-2", "claude-code", "Work", { use: "extra" }),
    account("acc-codex", "codex", "ChatGPT"),
    account("acc-gone", "codex", "Old", { state: "signed_out", use: "extra" }),
  ];
});

test("the owner chooses which of their accounts runs the bot, and whose account pays in a room", async () => {
  choice = { ...base, owner: true };
  await mount();
  expect(text()).toContain("Your account for this bot");
  // The engine is the bot's own setting, not a choice here.
  expect(engineRadios()).toHaveLength(0);
  await choose(select("Account")!, "acc-claude-2");
  await choose(select("This account is used")!, "owner_in_rooms");
  expect(text()).toContain("their messages count against this account");
  await act(async () => save().click());
  await settle();
  expect(sent).toEqual([
    {
      method: "PUT",
      path: `/api/engine-accounts/bots/${BOT}`,
      body: { accountId: "acc-claude-2" },
    },
    {
      method: "PUT",
      path: `/api/engine-accounts/bots/${BOT}/shared`,
      body: { sharedAccount: "owner_in_rooms" },
    },
  ]);
});

test("a Chief that was shared with the person shows how it runs and whose account pays, and offers nothing to choose", async () => {
  choice = { ...base, ownerPays: true };
  await mount();
  expect(text()).toContain("This bot runs on its owner's engine and account");
  expect(text()).toContain("ThinkingHigh");
  expect(win.document.querySelector("select")).toBeNull();
  expect(save()).toBeUndefined();
});

const teamAccounts = () => [
  account("ws-main", "claude-code", "Team plan", { use: "workspace" }),
  account("ws-spare", "claude-code", "Team plan 2", { use: "workspace_extra" }),
  account("ws-gone", "claude-code", "Old team plan", {
    use: "workspace_extra",
    state: "signed_out",
  }),
];

test("the owner puts the bot on a workspace account for everyone who talks to it", async () => {
  choice = { ...base, owner: true };
  workspaceAccounts = teamAccounts();
  await mount();
  // The owner's own, then the workspace's working ones.
  expect(options(select("Account"))).toEqual([
    "default",
    "acc-claude",
    "acc-claude-2",
    "ws-main",
    "ws-spare",
  ]);
  expect(text()).toContain("Workspace · Team plan 2");
  expect(text()).not.toContain("may get at this account");
  await choose(select("Account")!, "ws-spare");
  await choose(select("This account is used")!, "everyone");
  expect(text()).toContain("Everyone who talks to this bot runs on this account");
  expect(text()).toContain("may get at this account");
  await act(async () => save().click());
  await settle();
  expect(sent.map((s) => s.body)).toEqual([
    { accountId: "ws-spare" },
    { sharedAccount: "everyone" },
  ]);
});

test("a chosen workspace account that signed out stays listed, and does not block changing who it is for", async () => {
  choice = { ...base, owner: true, accountId: "ws-gone", sharedAccount: "everyone" };
  workspaceAccounts = teamAccounts();
  await mount();
  expect(select("Account")!.value).toBe("ws-gone");
  expect(text()).toContain("Old team plan (signed out)");
  await choose(select("This account is used")!, "asker");
  await act(async () => save().click());
  await settle();
  expect(sent.map((s) => s.path)).toEqual([`/api/engine-accounts/bots/${BOT}/shared`]);
});

test("someone else never sees the workspace's accounts as a choice, and with none of their own is told it covers them", async () => {
  workspaceAccounts = teamAccounts();
  accounts = accounts.filter((a) => a.engine !== "claude-code");
  await mount();
  expect(options(select("Account"))).toEqual(["default"]);
  expect(text()).toContain("this runs on the workspace's account");
  expect(text()).not.toContain("You have no account for");
});

const buttonNamed = (name: string) =>
  [...win.document.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === name,
  ) as HTMLButtonElement;
const backupItems = () =>
  [...win.document.querySelectorAll('ol[aria-label="Backup accounts of the bot"] li')].map(
    (li) => li.textContent ?? "",
  );

test("backup accounts are listed in order, added from the person's own accounts of the engine, and saved as an ordered list", async () => {
  choice = { ...base, owner: true };
  await mount();
  expect(text()).toContain("Backup accounts");
  expect(text()).toContain("No backup accounts.");
  const add = select("Add a backup account")!;
  // Only this engine's active accounts: not the Codex ones, not a signed-out one.
  expect(options(add)).toEqual(["acc-claude", "acc-claude-2"]);
  await choose(add, "acc-claude-2");
  await choose(select("Add a backup account")!, "acc-claude");
  expect(backupItems()).toHaveLength(2);
  expect(backupItems()[0]).toContain("Work");
  expect(backupItems()[1]).toContain("Personal");
  // Moving the second one up puts it first; the first cannot go further up.
  expect(buttonNamed("Move up").disabled).toBe(true);
  await act(
    async () =>
      void [...win.document.querySelectorAll('button[aria-label="Move up"]')][1]!.dispatchEvent(
        new win.MouseEvent("click", { bubbles: true }) as never,
      ),
  );
  await settle();
  expect(backupItems()[0]).toContain("Personal");
  const saveBackups = [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent === "Save backup accounts",
  ) as HTMLButtonElement;
  await act(async () => saveBackups.click());
  await settle();
  const put = sent.find((r) => r.path.endsWith("/fallbacks"));
  expect(put?.method).toBe("PUT");
  expect(put?.body).toEqual({ accountIds: ["acc-claude", "acc-claude-2"] });
});

test("a backup account that is resting says when it is back; the workspace's accounts are offered to the bot's owner only", async () => {
  workspaceAccounts = [account("acc-ws", "claude-code", "Team", { use: "workspace" })];
  backups = ["acc-claude-2"];
  resting = { "acc-claude-2": new Date(Date.now() + 3 * 3600_000).toISOString() };
  choice = { ...base, owner: false };
  await mount();
  expect(backupItems()[0]).toContain("Resting, back");
  expect(options(select("Add a backup account"))).toEqual(["acc-claude"]);
  await act(async () => root?.unmount());
  choice = { ...base, owner: true };
  await mount();
  expect(options(select("Add a backup account"))).toEqual(["acc-claude", "acc-ws"]);
});
