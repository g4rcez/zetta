import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
// The router restores scroll on load; the test DOM has no `scrollTo`.
Object.assign(globalThis, { scrollTo: () => {} });

type Call = { method: string; path: string; body: unknown };
const calls: Call[] = [];
const FIREFOX =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:130.0) Gecko/20100101 Firefox/130.0";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36";

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const MIN = 60_000;
const HOUR = 3_600_000;
const session = (id: string, over: Record<string, unknown>): Record<string, unknown> => ({
  id,
  device: "other",
  client: "browser",
  ipAddress: null,
  createdAt: ago(3 * HOUR),
  lastActiveAt: null,
  online: false,
  ...over,
});
const SESSIONS = [
  session("s1", {
    device: "this",
    userAgent: FIREFOX,
    browser: "Firefox",
    os: "macOS",
    form: "computer",
    ipAddress: "203.0.113.7",
    online: true,
    createdAt: ago(5 * MIN),
  }),
  session("s2", {
    userAgent: SAFARI_IPHONE,
    browser: "Safari",
    os: "iOS",
    form: "phone",
    client: "paired_phone",
    ipAddress: "198.51.100.4",
    online: true,
    lastActiveAt: ago(10_000),
    createdAt: ago(2 * HOUR),
  }),
  session("s3", {
    userAgent: CHROME_WINDOWS,
    browser: "Chrome",
    os: "Windows",
    form: "computer",
    lastActiveAt: ago(12 * MIN),
  }),
  session("s4", { userAgent: null, browser: null, os: null, form: "unknown" }),
];
let sessions = SESSIONS;
let computers: Record<string, unknown>[] = [];
let revokeStatus = 200;

type Answer = { status?: number; body: unknown };
const api = (path: string, method: string): Answer => {
  if (path === "/api/profile/sessions" && method === "GET")
    return { body: { items: sessions, nextCursor: null } };
  if (path.startsWith("/api/profile/sessions/") && method === "DELETE")
    return revokeStatus === 200
      ? { body: { ok: true } }
      : {
          status: revokeStatus,
          body: { error: { code: "NOT_FOUND", message: "Resource not found." } },
        };
  if (path === "/api/devices") return { body: { items: computers, nextCursor: null } };
  if (path === "/api/auth/revoke-other-sessions") return { body: { status: true } };
  throw new Error(`unexpected ${method} ${path}`);
};
// Before anything that loads the auth client: it keeps the `fetch` it finds at load time.
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  const raw = init?.body ?? (input instanceof Request ? await input.text() : undefined);
  calls.push({ method, path: url.pathname, body: raw ? JSON.parse(String(raw)) : undefined });
  try {
    const answer = api(url.pathname, method);
    return Response.json(answer.body, { status: answer.status ?? 200 });
  } catch (e) {
    return Response.json({ message: (e as Error).message }, { status: 500 });
  }
}) as typeof fetch;

const settle = (ms = 40) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const rows = () => [...win.document.querySelectorAll("ul[aria-label] > li")];
const rowOf = (label: string) => {
  const row = rows().find((li) => li.textContent?.includes(label));
  if (!row) throw new Error(`no row "${label}" in: ${text()}`);
  return row;
};
const buttonIn = (root: Element | Document, label: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as
    | HTMLButtonElement
    | undefined;
const press = async (root: Element | Document, label: string) => {
  const b = buttonIn(root, label);
  if (!b) throw new Error(`no button "${label}" in: ${root.textContent}`);
  await act(
    async () => void b.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle();
};
// The question a ConfirmButton asks is a group named by it; its confirm button is the only "Sign out" inside.
const groupAsking = (question: string) =>
  win.document.querySelector(`[role="group"][aria-label="${question}"]`)!;
const writes = () => calls.filter((c) => c.method !== "GET");

async function mount(given: { sessions?: typeof SESSIONS; computers?: typeof computers } = {}) {
  calls.length = 0;
  sessions = given.sessions ?? SESSIONS;
  computers = given.computers ?? [];
  revokeStatus = 200;
  const { DevicesPage } = await import("./devices-page");
  // The header links to the Run page, so the page needs a router around it.
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <DevicesPage />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  await act(async () => {
    createRoot(host as unknown as Element).render(<RouterProvider router={router} />);
  });
  await settle(80);
}

test("every session names its device, says whether it is online, and marks this one", async () => {
  await mount();
  expect(text().match(/This device/g)).toHaveLength(1);
  expect(rowOf("Firefox on macOS").textContent).toContain("This device");
  expect(rowOf("Firefox on macOS").textContent).toContain("Online now");
  const phone = rowOf("Safari on iOS").textContent ?? "";
  expect(phone).toContain("Online now");
  expect(phone).toContain("Phone paired by QR code");
  expect(phone).toContain("198.51.100.4");
  expect(phone).toContain("Signed in 2h ago");
  // Offline: the last time it was seen, or plain offline when it never was. Never a colour alone.
  expect(rowOf("Chrome on Windows").textContent).toContain("Last active 12m ago");
  expect(rowOf("Chrome on Windows").textContent).not.toContain("Online now");
  expect(rowOf("Unknown device").textContent).toContain("Offline");
  expect(rowOf("Unknown device").textContent).toContain("Unknown address");
});

test("this device has no sign-out button, every other one has", async () => {
  await mount();
  expect(buttonIn(rowOf("Firefox on macOS"), "Sign out")).toBeUndefined();
  for (const label of ["Safari on iOS", "Chrome on Windows", "Unknown device"])
    expect(buttonIn(rowOf(label), "Sign out")).toBeDefined();
});

test("signing a device out asks first, then removes only that session and reloads the list", async () => {
  await mount();
  await press(rowOf("Chrome on Windows"), "Sign out");
  expect(writes()).toEqual([]);
  sessions = SESSIONS.filter((s) => s.id !== "s3");
  await press(rowOf("Chrome on Windows"), "Sign out");
  expect(writes()).toEqual([
    { method: "DELETE", path: "/api/profile/sessions/s3", body: undefined },
  ]);
  expect(text()).not.toContain("Chrome on Windows");
  expect(text()).toContain("Safari on iOS");
});

test("a device that was already gone is not an error the person has to read twice: the list reloads", async () => {
  await mount();
  revokeStatus = 404;
  sessions = SESSIONS.filter((s) => s.id !== "s3");
  await press(rowOf("Chrome on Windows"), "Sign out");
  await press(rowOf("Chrome on Windows"), "Sign out");
  expect(text()).not.toContain("Chrome on Windows");
});

test("sign out everywhere else asks first, then calls the endpoint once", async () => {
  await mount();
  await press(win.document, "Sign out everywhere else");
  expect(writes()).toEqual([]);
  await press(
    groupAsking("Sign out every other device? They will have to sign in again."),
    "Sign out",
  );
  expect(writes()).toEqual([{ method: "POST", path: "/api/auth/revoke-other-sessions", body: {} }]);
});

test("with only this device there is nothing to sign out", async () => {
  await mount({ sessions: [SESSIONS[0]!] });
  expect(rows()).toHaveLength(1);
  expect(buttonIn(win.document, "Sign out")).toBeUndefined();
  expect(buttonIn(win.document, "Sign out everywhere else")).toBeUndefined();
});

test("no paired computer says how to connect one, and a paired one shows whether it is online", async () => {
  await mount();
  expect(text()).toContain("No computer is connected yet.");
  await mount({
    computers: [
      {
        id: "d1",
        name: "Studio Mac",
        platform: "darwin",
        online: true,
        sharesConnection: false,
        lastSeenAt: ago(MIN),
        botIds: [],
        createdAt: ago(HOUR),
      },
    ],
  });
  expect(text()).not.toContain("No computer is connected yet.");
  expect(text()).toContain("Studio Mac");
  expect(text()).toContain("Online");
});

test("the header offers to run a command from here", async () => {
  await mount();
  const link = [...win.document.querySelectorAll("a")].find((a) =>
    a.textContent?.includes("Run a command"),
  );
  expect(link?.getAttribute("href")).toBe("/devices/run");
});
