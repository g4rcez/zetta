// Web Push on a real database: subscriptions (save, move, cap, prune), the VAPID pair made once and read through the sealed connection,
// and a raised card reaching a fake push service through `onNowAttention`, the way services.ts wires it.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { PUSH_LIMITS } from "@zetta/core/push";
import { uuidv7 } from "@zetta/core/uuid";
import { waitFor } from "@zetta/core/wait-for";
import { createDb } from "@zetta/db";
import { eq, inArray } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { connection } from "@zetta/db/schema/connections";
import { attentionItem } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { installationSettings } from "@zetta/db/schema/installation";
import { userPreference } from "@zetta/db/schema/preferences";
import { pushSubscription } from "@zetta/db/schema/push";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createInstallationKeyReader } from "../connections/installation-key";
import { createConnectionsService, PROVIDERS } from "../connections/service";
import { createConnectionStore } from "../connections/store";
import { onNowAttention, raiseAttention } from "../features/attention";
import { createMembershipLookup, issueBackgroundActor } from "../identity/access";
import { createPushReader } from "../installation/push";
import { claimPushKeys } from "../installation/push-keys";
import { createInstallationService } from "../installation/service";
import { pushModesFor } from "../preferences/push-mode";
import { createPushKeys } from "./keys";
import { createPushSender } from "./sender";
import { createPushStore } from "./store";
import { decryptPush, fakeBrowser, fakePushService, publicResolve } from "./testing";
import { generateVapidKeys } from "./web-push";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite =
  url && (url.endsWith("/zetta_test") || process.env.ZETTA_TEST_DB === "embedded")
    ? describe
    : describe.skip;
const A = `push-a-${uuidv7().slice(-8)}`;
const B = `push-b-${uuidv7().slice(-8)}`;
// The same key as every suite that opens the connection store: they share one database, and a store opens with one key only.
const KEY = Buffer.alloc(32, 7).toString("base64");

suite("web push on a real database", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const store = createPushStore(db);
  const installation = createInstallationService(db);
  const membershipLookup = createMembershipLookup(db);
  let connections: ReturnType<typeof createConnectionsService>;
  const subs = (owner: string) =>
    db.select().from(pushSubscription).where(eq(pushSubscription.userId, owner));
  const setMode = (owner: string, pushMode: "all" | "mentions_and_approvals" | "off") =>
    db
      .insert(userPreference)
      .values({ ownerUserId: owner, pushMode })
      .onConflictDoUpdate({ target: userPreference.ownerUserId, set: { pushMode } });
  const resetKeys = () =>
    db.update(installationSettings).set({ pushPublicKey: null, pushConnectionId: null });

  beforeAll(async () => {
    const cs = await createConnectionStore(db, {
      configuration: { key: KEY, keyId: "v1" },
      allowedProviders: PROVIDERS,
      initializeEmpty: true,
    });
    connections = createConnectionsService(db, cs);
    const now = new Date();
    for (const id of [A, B]) {
      await db.insert(user).values({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      });
      await db
        .insert(membership)
        .values({ userId: id, status: "active", joinedAt: now, updatedAt: now });
    }
  });
  const clear = async () => {
    await db.delete(pushSubscription).where(inArray(pushSubscription.userId, [A, B]));
    await db.delete(attentionItem).where(inArray(attentionItem.ownerUserId, [A, B]));
    await db.delete(userPreference).where(inArray(userPreference.ownerUserId, [A, B]));
  };
  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await resetKeys();
    for (const id of [A, B]) await connections.purgeOwner(id).catch(() => undefined);
    await cleanupTestUsers(db, [A, B]).catch(() => undefined);
    await db.$client.end().catch(() => undefined);
  });

  test("subscriptions: saved per person, moved when another person subscribes the same device, capped, and listed without secrets", async () => {
    const phone = fakeBrowser();
    const id = await store.save(A, { ...phone.subscription, userAgent: "Phone" });
    expect((await store.list(A)).map((d) => d.id)).toEqual([id]);
    expect(Object.keys((await store.list(A))[0]!).sort()).toEqual([
      "createdAt",
      "id",
      "lastUsedAt",
      "userAgent",
    ]);
    // A shared phone that B signs into: the subscription is B's now.
    await store.save(B, { ...phone.subscription, userAgent: "Phone" });
    expect(await store.list(A)).toEqual([]);
    expect(await store.list(B)).toHaveLength(1);
    // Only the owner removes it.
    expect(await store.unsubscribe(A, { endpoint: phone.subscription.endpoint })).toBe(false);
    expect(await store.unsubscribe(B, { endpoint: phone.subscription.endpoint })).toBe(true);

    for (let i = 0; i < PUSH_LIMITS.perUser + 2; i++)
      await store.save(A, { ...fakeBrowser().subscription, userAgent: `D${i}` });
    const kept = await store.list(A);
    expect(kept).toHaveLength(PUSH_LIMITS.perUser);
    expect(kept.map((d) => d.userAgent)).not.toContain("D0");
  });

  test("the VAPID pair is made once, even by two processes at once, and its private key is read back sealed", async () => {
    await resetKeys();
    const keysFor = () => {
      const reader = createPushReader({
        load: () => installation.load(),
        key: createInstallationKeyReader({
          owner: async (id) =>
            (
              await db
                .select({ owner: connection.ownerUserId })
                .from(connection)
                .where(eq(connection.id, id))
            )[0]?.owner,
          actorFor: (u) => issueBackgroundActor(membershipLookup, u),
          connections,
        }),
      });
      return createPushKeys({
        reader,
        seal: async (secret) => {
          const actor = (await issueBackgroundActor(membershipLookup, A))!;
          return (await connections.create(actor, { provider: "push", label: "Push", secret })).id;
        },
        revoke: async (id) => {
          const actor = (await issueBackgroundActor(membershipLookup, A))!;
          const c = (await connections.list(actor)).find((x) => x.id === id)!;
          await connections.revoke(actor, id, c.revision);
        },
        claim: (k) => claimPushKeys(db, k),
      });
    };
    const [one, two] = [keysFor(), keysFor()];
    const [k1, k2] = await Promise.all([one.publicKey(), two.publicKey()]);
    expect(k1).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect(k2).toBe(k1);
    expect(await one.publicKey()).toBe(k1!);
    expect(await one.state()).toBe("set");
    const pair = await two.pair();
    expect(pair?.publicKey).toBe(k1!);
    expect(pair?.privateKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The loser's sealed key was revoked: exactly one push key stays active.
    const actor = (await issueBackgroundActor(membershipLookup, A))!;
    const active = (await connections.list(actor)).filter(
      (c) => c.provider === "push" && c.state === "active",
    );
    expect(active).toHaveLength(1);
    await resetKeys();
    for (const c of active) await connections.revoke(actor, c.id, c.revision);
  });

  describe("a raised card", () => {
    const keys = generateVapidKeys();
    const wire = (service: ReturnType<typeof fakePushService>, timeoutMs = 2000) => {
      const sender = createPushSender({
        store,
        modeOf: async (u) => (await pushModesFor(db, [u])).get(u)!,
        keys: async () => keys,
        subject: async () => undefined,
        resolve: publicResolve,
        fetch: service.fetchVia,
        timeoutMs,
        warn: () => {},
      });
      return onNowAttention(sender.listener);
    };
    const settle = async (service: ReturnType<typeof fakePushService>, n: number) => {
      await waitFor(() => service.hits.length >= n, { timeoutMs: 2000, intervalMs: 20 }).catch(
        () => undefined, // the expects after it say how many arrived
      );
      await Bun.sleep(60); // fixed wait on purpose: a second push that should not come would arrive about now
    };

    test("a `now` card pushes once to each device of its owner, and a `today` card or a repeat pushes nothing", async () => {
      const service = fakePushService();
      const stop = wire(service);
      try {
        const [p, l] = [fakeBrowser(), fakeBrowser()];
        await store.save(A, { ...p.subscription, userAgent: "Phone" });
        await store.save(A, { ...l.subscription, userAgent: "Laptop" });
        await store.save(B, { ...fakeBrowser().subscription, userAgent: "Other" });
        const card = await raiseAttention(db, A, {
          kind: "permission_request",
          title: "Scout asks to run a command",
          sourceKey: "perm:1",
        });
        await raiseAttention(db, A, {
          kind: "permission_request",
          title: "Again",
          sourceKey: "perm:1",
        });
        await raiseAttention(db, A, { kind: "memory_suggestion", title: "A suggestion" });
        await settle(service, 2);
        expect(service.hits).toHaveLength(2);
        const opened = JSON.parse(
          decryptPush(
            service.hits.find((h) => h.path.endsWith(p.subscription.endpoint.split("/").pop()!))!
              .body,
            p.uaPrivate,
            p.auth,
          ),
        );
        expect(opened).toMatchObject({
          title: "Scout asks to run a command",
          url: `/catch-up?item=card:${card.id}`,
        });
      } finally {
        stop();
        service.stop();
      }
    });

    test("a person who turned pushes off gets nothing", async () => {
      const service = fakePushService();
      const stop = wire(service);
      try {
        await setMode(A, "off");
        await store.save(A, { ...fakeBrowser().subscription, userAgent: "Phone" });
        await raiseAttention(db, A, { kind: "permission_request", title: "Asks" });
        await settle(service, 1);
        expect(service.hits).toHaveLength(0);
      } finally {
        stop();
        service.stop();
      }
    });

    test("a 410 deletes the subscription from the database", async () => {
      const service = fakePushService({ status: () => 410 });
      const stop = wire(service);
      try {
        await store.save(A, { ...fakeBrowser().subscription, userAgent: "Old phone" });
        await raiseAttention(db, A, { kind: "routine_failed", title: "Routine failed" });
        await settle(service, 1);
        await waitFor(async () => !(await subs(A)).length, {
          timeoutMs: 1000,
          intervalMs: 20,
        }).catch(
          () => undefined, // the expect below says what is left
        );
        expect(await subs(A)).toEqual([]);
      } finally {
        stop();
        service.stop();
      }
    });

    test("a slow push service does not delay raising the card", async () => {
      const service = fakePushService({ delayMs: () => 3000 });
      const stop = wire(service, 500);
      try {
        await store.save(A, { ...fakeBrowser().subscription, userAgent: "Phone" });
        // A warm-up raise, so the timing below is the raise itself and not the first query of the suite.
        await raiseAttention(db, B, { kind: "manual", title: "warm" });
        const started = performance.now();
        await raiseAttention(db, A, { kind: "permission_request", title: "Asks" });
        expect(performance.now() - started).toBeLessThan(400);
        await settle(service, 1);
        expect(service.hits).toHaveLength(1);
        await Bun.sleep(600); // fixed wait on purpose: the subscription must still be there after the timeout
        // Timed out, not gone: the subscription stays.
        expect(await subs(A)).toHaveLength(1);
      } finally {
        stop();
        service.stop();
      }
    });
  });
});
