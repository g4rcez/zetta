// The bot's plugins section (the page that edits a bot, and the last steps of the one that creates it) shows whose account each app
// uses for the people the bot is shared with, and saves the owner's choice.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });
const realEvent = globalThis.Event;
globalThis.Event = win.Event as unknown as typeof Event;
afterAll(() => {
  globalThis.Event = realEvent;
});

const BOT = "01a24c8e-0000-7000-8000-00000000000a";
const MAIL = {
  id: "mail",
  name: "Mail",
  description: "Mail plugin.",
  icon: "mail",
  category: "messaging",
  auth: "none",
  kind: "native",
  transport: null,
  fields: [],
  docsUrl: null,
  verified: true,
  notes: null,
  guide: [],
  credentials: false,
  tools: [],
};
type Row = {
  id: string;
  name: string;
  use: string;
  choices: string[];
  personal: boolean;
  editable: boolean;
};
let rows: Row[] = [];
let sent: { path: string; body: unknown }[] = [];
let refuse: string | undefined;

globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  if (url.pathname === "/api/plugins/catalog")
    return Response.json({ items: [MAIL], nextCursor: null });
  if (url.pathname === "/api/plugins")
    return Response.json({
      items: [{ id: "mail", serverId: "s1", hasSecret: true, sharing: "private" }],
      nextCursor: null,
    });
  if (url.pathname === `/api/bots/${BOT}/plugins`)
    return Response.json({ items: [{ id: "mail", scope: "mine" }], nextCursor: null });
  if (url.pathname === `/api/bots/${BOT}/account-use`)
    return Response.json({ items: rows, nextCursor: null });
  if (url.pathname.startsWith(`/api/bots/${BOT}/account-use/`) && method === "PUT") {
    const body = JSON.parse(String(init?.body)) as { use: string };
    sent.push({ path: url.pathname, body });
    if (refuse)
      return Response.json(
        { error: { code: "NO_TEAM_ACCOUNT", message: refuse } },
        { status: 400 },
      );
    rows = rows.map((r) => (url.pathname.endsWith(`/${r.id}`) ? { ...r, use: body.use } : r));
    return Response.json({ id: "mail", use: body.use });
  }
  if (url.pathname.includes("/integrations/"))
    return Response.json({ items: [], nextCursor: null, toolsMode: "all", allowedTools: [] });
  if (url.pathname === "/api/identity/status")
    return Response.json({ state: "active", userId: "u1", isAdmin: false });
  return Response.json({ items: [], nextCursor: null });
}) as typeof fetch;

const settle = (ms = 120) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const radio = (value: string) =>
  win.document.querySelector(
    `input[type="radio"][name="account-use-mail"][value="${value}"]`,
  ) as unknown as HTMLInputElement | null;
const click = async (target: unknown) => {
  await act(async () => void (target as HTMLElement).click());
  await settle();
};

const mounted: (() => Promise<void>)[] = [];
async function mount() {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { BotPluginsSection } = await import("./bot-plugins");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <BotPluginsSection botId={BOT} />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle(250);
  mounted.push(() => act(async () => root.unmount()));
}

beforeEach(() => {
  rows = [
    {
      id: "mail",
      name: "Mail",
      use: "each_person",
      choices: ["each_person", "owner", "team"],
      personal: true,
      editable: true,
    },
  ];
  sent = [];
  refuse = undefined;
});
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
  win.document.body.replaceChildren();
});

test("the owner sees the setting for each app the bot uses, with what an unattended run does", async () => {
  await mount();
  expect(text()).toContain("Whose account other people use");
  expect(text()).toContain("A routine or a trigger runs as the person who owns it");
  expect(radio("each_person")!.checked).toBe(true);
  expect(radio("owner")!.checked).toBe(false);
  expect(radio("team")!.checked).toBe(false);
  expect(text()).not.toContain("Mail holds private data");
});

test("picking a choice saves it, and lending a personal app says what teammates can then read", async () => {
  await mount();
  await click(radio("owner"));
  expect(sent).toEqual([{ path: `/api/bots/${BOT}/account-use/mail`, body: { use: "owner" } }]);
  expect(radio("owner")!.checked).toBe(true);
  expect(text()).toContain("Saved.");
  expect(text()).toContain("Mail holds private data");
  // The choice that is already set is not sent again.
  await click(radio("owner"));
  expect(sent).toHaveLength(1);
});

test("a refused choice stays as it was and shows why", async () => {
  refuse = "The workspace has no shared account of that plugin.";
  await mount();
  await click(radio("team"));
  expect(sent).toHaveLength(1);
  expect(radio("each_person")!.checked).toBe(true);
  expect(text()).toContain("The workspace has no shared account of that plugin.");
});

test("only the choices that exist are offered", async () => {
  rows = [{ ...rows[0]!, choices: ["each_person", "owner"] }];
  await mount();
  expect(radio("owner")).not.toBeNull();
  expect(radio("team")).toBeNull();
});

test("someone who is not the owner reads the choice and cannot change it", async () => {
  rows = [{ ...rows[0]!, use: "owner", editable: false }];
  await mount();
  expect(radio("owner")).toBeNull();
  expect(text()).toContain("Everyone uses the Mail account of the bot's owner.");
  expect(text()).toContain("The owner of this bot chose whose account it uses for each app.");
});

test("a bot with no app that takes a choice shows nothing", async () => {
  rows = [];
  await mount();
  expect(text()).not.toContain("Whose account other people use");
});
