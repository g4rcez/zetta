import { expect, test } from "bun:test";
import { createPushRoutes, type PushServices } from "./routes";
import { fakeBrowser, publicResolve } from "./testing";

const ORIGIN = "https://zetta.example.invalid";

function app(resolve: PushServices["resolve"] = publicResolve) {
  const saved: { userId: string; endpoint: string }[] = [];
  const tested: string[] = [];
  const s: PushServices = {
    access: { requireActive: async () => ({ userId: "u1" }) as never },
    store: {
      save: async (userId, v) => {
        saved.push({ userId, endpoint: v.endpoint });
        return "0193a000-0000-7000-8000-000000000001";
      },
      list: async () => [{ id: "d1", userAgent: "Phone", createdAt: 1, lastUsedAt: 2 }],
      unsubscribe: async () => true,
    },
    keys: { publicKey: async () => "B".repeat(87), state: async () => "set" },
    sender: {
      test: async (userId, p) => (tested.push(`${userId}:${p.title}`), ["sent", "gone"]),
    },
    resolve,
  };
  const routes = createPushRoutes(s, [ORIGIN]);
  const call = (method: string, path: string, body?: unknown) =>
    routes.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: { origin: ORIGIN, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  return { call, saved, tested };
}

test("the page reads the public key and the person's devices, never an endpoint or a key", async () => {
  const res = await app().call("GET", "/api/push");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    publicKey: "B".repeat(87),
    keyState: "set",
    devices: [{ id: "d1", userAgent: "Phone", createdAt: 1, lastUsedAt: 2 }],
  });
});

test("subscribing saves a checked subscription; http, a local name or a private address are refused", async () => {
  const a = app();
  const sub = fakeBrowser().subscription;
  expect((await a.call("POST", "/api/push/subscriptions", sub)).status).toBe(200);
  expect(a.saved).toEqual([{ userId: "u1", endpoint: sub.endpoint }]);
  for (const endpoint of [
    "http://push.example.invalid/x",
    "https://localhost/x",
    "https://10.0.0.1/x",
  ])
    expect((await a.call("POST", "/api/push/subscriptions", { ...sub, endpoint })).status).toBe(
      400,
    );
  const priv = app(async () => ["192.168.1.10"]);
  expect((await priv.call("POST", "/api/push/subscriptions", sub)).status).toBe(400);
  expect(priv.saved).toEqual([]);
});

test("unsubscribe by endpoint or id, and the test push reports what happened, at most once in a short while", async () => {
  const a = app();
  expect(
    await (
      await a.call("DELETE", "/api/push/subscriptions", { endpoint: "https://x.example.invalid/1" })
    ).json(),
  ).toEqual({ removed: true });
  expect(
    await (
      await a.call("DELETE", "/api/push/subscriptions/0193a000-0000-7000-8000-000000000001")
    ).json(),
  ).toEqual({ removed: true });
  expect(await (await a.call("POST", "/api/push/test", { title: "x".repeat(81) })).status).toBe(
    400,
  );
  expect(
    await (await a.call("POST", "/api/push/test", { title: "Funciona", body: "Ok" })).json(),
  ).toEqual({
    sent: 1,
    failed: 1,
    waited: false,
  });
  expect(await (await a.call("POST", "/api/push/test")).json()).toMatchObject({ waited: true });
  expect(a.tested).toEqual(["u1:Funciona"]);
});
