import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();

type Call = { method: string; path: string; body: unknown };
const calls: Call[] = [];
let unsubscribeFails = false;
let infoFails = false;
let devices = [{ id: "d-phone", userAgent: "", createdAt: 1, lastUsedAt: Date.now() - 60_000 }];
const api = (path: string, method: string): unknown => {
  if (path === "/api/preferences") return { preferences: { pushMode: "mentions_and_approvals" } };
  if (path === "/api/push" && infoFails) throw new Error("push is down");
  if (path === "/api/push") return { publicKey: "B".repeat(87), keyState: "set", devices };
  if (path === "/api/push/subscriptions" && method === "POST") return { id: "d-new" };
  if (path.startsWith("/api/push/subscriptions") && method === "DELETE") {
    if (unsubscribeFails) throw new Error("server is down");
    devices = [];
    return { removed: true };
  }
  if (path === "/api/push/test") return { sent: 2, failed: 0, waited: false };
  throw new Error(`unexpected ${method} ${path}`);
};
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, path: url.pathname, body });
  try {
    return Response.json(api(url.pathname, method));
  } catch (e) {
    return Response.json({ message: (e as Error).message }, { status: 500 });
  }
}) as typeof fetch;

/** A browser with the Push API: one registration whose subscription the test can see. */
let subscription: { endpoint: string; toJSON(): unknown; unsubscribe(): Promise<boolean> } | null =
  null;
let permission: NotificationPermission = "default";
let pushApi: "present" | "absent" = "present";
function browser() {
  const reg = {
    pushManager: {
      getSubscription: async () => subscription,
      subscribe: async (o: { applicationServerKey: Uint8Array }) => {
        expect(o.applicationServerKey.length).toBe(65);
        subscription = {
          endpoint: "https://push.example.invalid/sub/1",
          toJSON: () => ({
            endpoint: "https://push.example.invalid/sub/1",
            keys: { p256dh: "p".repeat(87), auth: "a".repeat(22) },
          }),
          unsubscribe: async () => {
            subscription = null;
            return true;
          },
        };
        return subscription;
      },
    },
  };
  if (pushApi === "present") Object.assign(win, { PushManager: class {} });
  else delete (win as unknown as Record<string, unknown>).PushManager;
  Object.defineProperty(win.navigator, "serviceWorker", {
    configurable: true,
    value: { getRegistration: async () => reg },
  });
  Object.assign(globalThis, {
    Notification: {
      get permission() {
        return permission;
      },
      requestPermission: async () => (permission = "granted"),
    },
  });
}

const settle = (ms = 40) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";
const press = async (label: string) => {
  const b = [...win.document.querySelectorAll("button")].find(
    (x) => x.textContent?.trim() === label,
  );
  if (!b) throw new Error(`no button "${label}" in: ${text()}`);
  await act(
    async () => void b.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle(60);
};

async function mount() {
  calls.length = 0;
  browser();
  const { NotificationsSection } = await import("./notifications-section");
  const { PreferencesProvider } = await import("./preferences");
  const { NotificationsProvider } = await import("@/lib/notify");
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    createRoot(host as unknown as Element).render(
      <QueryClientProvider client={client}>
        <NotificationsProvider>
          <PreferencesProvider>
            <NotificationsSection />
          </PreferencesProvider>
        </NotificationsProvider>
      </QueryClientProvider>,
    );
  });
  await settle(80);
}
const writes = () => calls.filter((c) => c.method !== "GET");

test("shows the push choice and the devices, and turns this device on with the server's key", async () => {
  subscription = null;
  permission = "default";
  await mount();
  expect(text()).toContain("What may reach you while Zetta is closed");
  expect(text()).toContain("Only decisions (default)");
  expect(text()).toContain("This device does not get pushes.");
  expect(text()).toContain("Devices that get pushes");
  await press("Turn on for this device");
  expect(writes()).toEqual([
    {
      method: "POST",
      path: "/api/push/subscriptions",
      body: {
        endpoint: "https://push.example.invalid/sub/1",
        p256dh: "p".repeat(87),
        auth: "a".repeat(22),
        userAgent: expect.any(String),
      },
    },
  ]);
  expect(text()).toContain("This device gets pushes.");
});

test("sends a test in the person's language, and turns this device off on the server and in the browser", async () => {
  await mount();
  expect(text()).toContain("This device gets pushes.");
  await press("Send a test");
  expect(writes()[0]).toEqual({
    method: "POST",
    path: "/api/push/test",
    body: {
      title: "Zetta notifications work",
      body: "Items that need you now will show up here.",
    },
  });
  calls.length = 0;
  await press("Turn off for this device");
  expect(writes()).toEqual([
    {
      method: "DELETE",
      path: "/api/push/subscriptions",
      body: { endpoint: "https://push.example.invalid/sub/1" },
    },
  ]);
  expect(subscription).toBeNull();
  expect(text()).toContain("This device does not get pushes.");
});

test("removes another device by id", async () => {
  devices = [{ id: "d-phone", userAgent: "", createdAt: 1, lastUsedAt: Date.now() }];
  await mount();
  await press("Remove");
  expect(writes()).toEqual([
    { method: "DELETE", path: "/api/push/subscriptions/d-phone", body: undefined },
  ]);
});

test("a browser with no Push API and a blocked site each say so, with no button to turn it on", async () => {
  pushApi = "absent";
  await mount();
  expect(text()).toContain("This browser or app cannot get pushes.");
  expect(text()).not.toContain("Turn on for this device");
  pushApi = "present";
  permission = "denied";
  await mount();
  expect(text()).toContain("Notifications are blocked for this site.");
  expect(text()).not.toContain("Turn on for this device");
});

test("when the server cannot take this device off, the device stays on and the person is told", async () => {
  permission = "granted";
  devices = [{ id: "d-phone", userAgent: "", createdAt: 1, lastUsedAt: Date.now() }];
  let browserUnsubscribed = false;
  subscription = {
    endpoint: "https://push.example.invalid/sub/2",
    toJSON: () => ({}),
    unsubscribe: async () => {
      browserUnsubscribed = true;
      return true;
    },
  };
  unsubscribeFails = true;
  try {
    await mount();
    expect(text()).toContain("This device gets pushes.");
    await press("Turn off for this device");
    expect(browserUnsubscribed).toBe(false);
    expect(text()).toContain("Could not change notifications. Try again.");
    expect(text()).toContain("This device gets pushes.");
  } finally {
    unsubscribeFails = false;
    subscription = null;
  }
});

test("a device list that cannot be loaded says so", async () => {
  infoFails = true;
  try {
    await mount();
    expect(text()).toContain("Your devices could not be loaded.");
  } finally {
    infoFails = false;
  }
});
