import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const BOT = "0192f0a0-b0b0-7000-8000-000000000001";
const MAC = "0192f0a0-1111-7000-8000-000000000001";
const OFF = "0192f0a0-2222-7000-8000-000000000002";
const NOSWITCH = "0192f0a0-3333-7000-8000-000000000003";
const computer = (id: string, name: string, online: boolean, botRuns: boolean, shared = true) => ({
  id,
  name,
  platform: "darwin",
  online,
  botRuns,
  lastSeenAt: null,
  botIds: shared ? [BOT] : [],
  createdAt: "2026-12-08T10:00:00Z",
});
let computers = [
  computer(MAC, "Studio Mac", true, true),
  computer(OFF, "Old Laptop", false, false),
  computer(NOSWITCH, "Work PC", true, false),
  computer("0192f0a0-4444-7000-8000-000000000004", "Not Shared", true, true, false),
];
let placement: {
  placement: "server" | "computer";
  deviceId: string | null;
  deviceName: string | null;
} = {
  placement: "server",
  deviceId: null,
  deviceName: null,
};
let writes: { deviceId: string | null }[] = [];
let refuse: { status: number; code: string } | null = null;

globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  if (url.pathname === "/api/devices") return Response.json({ items: computers, nextCursor: null });
  if (url.pathname === `/api/bots/${BOT}/placement`) {
    if (method === "PUT") {
      const body = JSON.parse(String(init!.body)) as { deviceId: string | null };
      writes.push(body);
      if (refuse)
        return Response.json(
          { error: { code: refuse.code, message: "That computer is not paired." } },
          { status: refuse.status },
        );
      const d = computers.find((c) => c.id === body.deviceId);
      placement = body.deviceId
        ? { placement: "computer", deviceId: body.deviceId, deviceName: d?.name ?? null }
        : { placement: "server", deviceId: null, deviceName: null };
    }
    return Response.json(placement);
  }
  return Response.json({ error: { code: "TEST" } }, { status: 500 });
}) as typeof fetch;

const notes: string[] = [];
const settle = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const select = () => win.document.querySelector("select") as unknown as HTMLSelectElement;
// The library's select starts with an empty disabled placeholder; it is not a choice.
const options = () =>
  [...select().options]
    .filter((o) => o.value !== "")
    .map((o) => ({ label: o.textContent, value: o.value, disabled: o.disabled }));
const choose = async (value: string) => {
  const el = select();
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new win.Event("change", { bubbles: true }) as never);
  });
  await settle();
};
const mounted: (() => Promise<unknown>)[] = [];
beforeEach(() => {
  writes = [];
  notes.length = 0;
  refuse = null;
  placement = { placement: "server", deviceId: null, deviceName: null };
});
afterEach(async () => {
  for (const u of mounted.splice(0)) await u();
});

async function mount() {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { BotPlacementPanel } = await import("./bot-placement-panel");
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <BotPlacementPanel
            bot={{ id: BOT, harness: "claude-code" } as never}
            notify={(m) => void notes.push(m)}
          />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  let root!: ReturnType<typeof createRoot>;
  await act(async () => {
    root = createRoot(host as unknown as Element);
    root.render(<RouterProvider router={router} />);
  });
  await settle(120);
  mounted.push(() => act(async () => void root.unmount()));
}

test("it offers the server and only the computers shared with this bot, and says which cannot take it now", async () => {
  await mount();
  expect(options()).toEqual([
    { label: "The server", value: "server", disabled: false },
    { label: "Studio Mac", value: MAC, disabled: false },
    { label: "Old Laptop (offline)", value: OFF, disabled: false },
    { label: "Work PC (not allowed in the desktop app)", value: NOSWITCH, disabled: false },
  ]);
  expect(select().value).toBe("server");
  expect(text()).toContain("It runs on the server, as always.");
});

test("choosing a computer saves at once and says what that means; choosing the server undoes it", async () => {
  await mount();
  await choose(MAC);
  expect(writes).toEqual([{ deviceId: MAC }]);
  expect(notes).toEqual(["This bot now runs on Studio Mac."]);
  expect(text()).toContain("Claude Code runs on Studio Mac, in a folder of its own");
  expect(text()).toContain("cannot run commands or change files on that computer");
  expect(select().value).toBe(MAC);
  await choose("server");
  expect(writes.at(-1)).toEqual({ deviceId: null });
  expect(notes.at(-1)).toBe("This bot runs on the server again.");
  expect(text()).toContain("It runs on the server, as always.");
});

test("a computer that cannot take the bot now is said so, with no promise of a fallback to the server", async () => {
  placement = { placement: "computer", deviceId: OFF, deviceName: "Old Laptop" };
  await mount();
  expect(select().value).toBe(OFF);
  expect(text()).toContain("Old Laptop is not connected right now");
  expect(text()).toContain("does not move to the server by itself");
});

test("a computer whose switch is off says how to turn it on", async () => {
  placement = { placement: "computer", deviceId: NOSWITCH, deviceName: "Work PC" };
  await mount();
  expect(text()).toContain("Work PC does not let your bots run there");
  expect(text()).toContain("Let my bots run here");
});

test("a bot whose computer was removed shows that, and cannot be left there", async () => {
  placement = { placement: "computer", deviceId: null, deviceName: null };
  await mount();
  expect(options().find((o) => o.value === "gone")).toMatchObject({
    label: "A computer that is no longer available",
    disabled: true,
  });
  expect(text()).toContain("Its computer was removed or is no longer shared");
});

test("with no computer shared, it says where to share one", async () => {
  computers = computers.map((c) => ({ ...c, botIds: [] }));
  await mount();
  expect(options()).toEqual([{ label: "The server", value: "server", disabled: false }]);
  expect(text()).toContain("Only computers shared with this bot are listed.");
  const link = [...win.document.querySelectorAll("a")].find((a) =>
    a.textContent?.includes("Share a computer with it"),
  );
  expect(link?.getAttribute("href")).toBe("/studio/computer");
  computers = [
    computer(MAC, "Studio Mac", true, true),
    computer(OFF, "Old Laptop", false, false),
    computer(NOSWITCH, "Work PC", true, false),
    computer("0192f0a0-4444-7000-8000-000000000004", "Not Shared", true, true, false),
  ];
});

test("a refusal from the server is shown, and the choice is not kept", async () => {
  await mount();
  refuse = { status: 404, code: "NOT_FOUND" };
  await choose(MAC);
  expect(
    [...win.document.querySelectorAll('[role="alert"]')].some((el) =>
      el.textContent?.includes("not paired"),
    ),
  ).toBe(true);
  expect(select().value).toBe("server");
  expect(notes).toEqual([]);
});
