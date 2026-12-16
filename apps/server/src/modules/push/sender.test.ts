import { afterEach, describe, expect, test } from "bun:test";
import type { PushMode } from "@zetta/core/push";
import {
  createPushSender,
  payloadOf,
  PUSH_BODY_MAX,
  PUSH_TITLE_MAX,
  type PushCard,
  type PushSenderDeps,
} from "./sender";
import type { PushTarget } from "./store";
import { decryptPush, fakeBrowser, fakePushService, publicResolve } from "./testing";
import { generateVapidKeys } from "./web-push";

const keys = generateVapidKeys();
const card = (over: Partial<PushCard> = {}): PushCard => ({
  id: crypto.randomUUID(),
  kind: "permission_request",
  title: "Ada asks to run a command",
  nextAction: "Answer or deny",
  resultLink: null,
  urgency: "now",
  ...over,
});

/** One person's devices in memory, with what the sender did to them. */
function harness(o: {
  mode?: PushMode;
  devices?: number;
  service?: ReturnType<typeof fakePushService>;
}) {
  const service = o.service ?? fakePushService();
  const browsers = Array.from({ length: o.devices ?? 2 }, () => fakeBrowser());
  const rows: PushTarget[] = browsers.map((b, i) => ({ id: `sub-${i}`, ...b.subscription }));
  const removed: string[] = [];
  const warnings: string[] = [];
  const deps: PushSenderDeps = {
    store: {
      targets: async () => rows.filter((r) => !removed.includes(r.id)),
      remove: async (id) => void removed.push(id),
      touch: async () => {},
    },
    modeOf: async () => o.mode ?? "mentions_and_approvals",
    keys: async () => keys,
    subject: async () => "https://zetta.example.invalid",
    resolve: publicResolve,
    fetch: service.fetchVia,
    timeoutMs: 300,
    warn: (m) => void warnings.push(m),
  };
  return { service, browsers, removed, warnings, sender: createPushSender(deps) };
}

let stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops) s();
  stops = [];
});
const track = <T extends { service: { stop: () => void } }>(h: T) => {
  stops.push(h.service.stop);
  return h;
};

describe("push sender", () => {
  test("a `now` card goes once to each of the person's devices, and each device opens its own copy", async () => {
    const h = track(harness({ devices: 2 }));
    const c = card();
    expect(await h.sender.card("u1", c)).toEqual(["sent", "sent"]);
    // The same card again (a repeat or a second listener) sends nothing more.
    expect(await h.sender.card("u1", c)).toEqual([]);
    expect(h.service.hits).toHaveLength(2);
    for (const [i, b] of h.browsers.entries()) {
      const hit = h.service.hits.find((x) => x.path === new URL(b.subscription.endpoint).pathname)!;
      expect(hit.headers.get("content-encoding")).toBe("aes128gcm");
      expect(hit.headers.get("authorization")).toStartWith("vapid t=");
      const payload = JSON.parse(decryptPush(hit.body, b.uaPrivate, b.auth));
      expect(payload).toEqual({
        title: "Ada asks to run a command",
        body: "Answer or deny",
        url: `/catch-up?item=card:${c.id}`,
        tag: `card:${c.id}`,
      });
      expect(i).toBeLessThan(2);
    }
  });

  test("a `today` card sends nothing", async () => {
    const h = track(harness({}));
    expect(await h.sender.card("u1", card({ urgency: "today" }))).toEqual([]);
    expect(h.service.hits).toHaveLength(0);
  });

  test("a person who turned pushes off gets nothing; `mentions_and_approvals` lets a decision through but not an update", async () => {
    const off = track(harness({ mode: "off" }));
    expect(await off.sender.card("u1", card())).toEqual([]);
    expect(off.service.hits).toHaveLength(0);

    const some = track(harness({ mode: "mentions_and_approvals", devices: 1 }));
    expect(await some.sender.card("u1", card({ kind: "background_failed" }))).toEqual([]);
    expect(await some.sender.card("u1", card({ kind: "routine_failed" }))).toEqual(["sent"]);

    const all = track(harness({ mode: "all", devices: 1 }));
    expect(await all.sender.card("u1", card({ kind: "background_failed" }))).toEqual(["sent"]);
  });

  test("a 410 or a 404 deletes the subscription; a 500 keeps it", async () => {
    const service = fakePushService({
      status: (p) => (p.endsWith("gone") ? 410 : p.endsWith("missing") ? 404 : 500),
    });
    const h = track(harness({ devices: 0, service }));
    const targets = ["gone", "missing", "broken"].map((n) => ({
      ...fakeBrowser(n).subscription,
      id: n,
    }));
    const sender = createPushSender({
      store: {
        targets: async () => targets.filter((t) => !h.removed.includes(t.id)),
        remove: async (id) => void h.removed.push(id),
        touch: async () => {},
      },
      modeOf: async () => "all",
      keys: async () => keys,
      subject: async () => undefined,
      resolve: publicResolve,
      fetch: service.fetchVia,
      warn: (m) => void h.warnings.push(m),
    });
    expect(await sender.card("u1", card())).toEqual(["gone", "gone", "failed"]);
    expect(h.removed.sort()).toEqual(["gone", "missing"]);
    // Nothing logged names an endpoint or a key.
    expect(h.warnings.join("\n")).not.toContain("example.invalid");
  });

  test("the payload is short and carries no secret or message body", () => {
    const p = payloadOf(
      card({
        title: `Deploy failed with OPENAI_API_KEY=sk-test-abcdefghijklmnop ${"x".repeat(300)}`,
        nextAction: "Bearer abc.def.ghi\nsecond line with the whole log",
        kind: "background_failed",
        resultLink: "https://evil.example.invalid/phish",
      }),
    );
    expect(p.title.length).toBeLessThanOrEqual(PUSH_TITLE_MAX);
    expect(p.body.length).toBeLessThanOrEqual(PUSH_BODY_MAX);
    expect(JSON.stringify(p)).not.toContain("sk-test-abcdefghijklmnop");
    expect(p.body).not.toContain("abc.def.ghi");
    expect(p.body).not.toContain("second line");
    // A link that leaves the app is never carried: the push opens Inbox instead.
    expect(p.url).toBe("/catch-up");
    expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThan(600);
  });

  test("a private address is refused and nothing is sent; no key means no push", async () => {
    const h = track(harness({ devices: 1 }));
    const priv = createPushSender({
      store: {
        targets: async () => [{ ...fakeBrowser().subscription, id: "s" }],
        remove: async () => {},
        touch: async () => {},
      },
      modeOf: async () => "all",
      keys: async () => keys,
      subject: async () => undefined,
      resolve: async () => ["10.0.0.5"],
      fetch: h.service.fetchVia,
      warn: () => {},
    });
    expect(await priv.card("u1", card())).toEqual(["refused"]);
    const noKey = createPushSender({
      store: {
        targets: async () => [{ ...fakeBrowser().subscription, id: "s" }],
        remove: async () => {},
        touch: async () => {},
      },
      modeOf: async () => "all",
      keys: async () => null,
      subject: async () => undefined,
      resolve: publicResolve,
      fetch: h.service.fetchVia,
    });
    expect(await noKey.card("u1", card())).toEqual([]);
    expect(h.service.hits).toHaveLength(0);
  });

  test("a slow push service does not hold the caller, and the request gives up after the timeout", async () => {
    const service = fakePushService({ delayMs: () => 2000 });
    const h = track(harness({ devices: 1, service, mode: "all" }));
    const started = performance.now();
    h.sender.listener("u1", card());
    expect(performance.now() - started).toBeLessThan(20);
    // The timeout is 300 ms in the harness: the push is given up and logged, the subscription kept.
    const outcome = await h.sender.card("u1", card());
    expect(outcome).toEqual(["failed"]);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(h.removed).toEqual([]);
  });
});
