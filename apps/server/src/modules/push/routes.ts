import { checkPushSubscription } from "@zetta/core/push";
import { resolvedAddressIssue } from "@zetta/core/model-server";
import { Elysia } from "elysia";
import { z } from "zod";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { accessFail, createGuardedRoute, fail } from "../http-response";
import type { PushKeys } from "./keys";
import { PUSH_BODY_MAX, PUSH_TITLE_MAX, type PushSender } from "./sender";
import type { PushStore } from "./store";

export type PushServices = {
  access: Pick<ReturnType<typeof createIdentityAccess>, "requireActive">;
  store: Pick<PushStore, "save" | "list" | "unsubscribe">;
  keys: Pick<PushKeys, "publicKey" | "state">;
  sender: Pick<PushSender, "test">;
  resolve: (host: string) => Promise<string[]>;
};

class BadRequest extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const subscription = z.object({
  endpoint: z.string().max(4096),
  p256dh: z.string().max(512),
  auth: z.string().max(512),
  userAgent: z.string().max(1000).optional(),
});
const TEST_EVERY_MS = 10_000;
const testText = z.object({
  title: z.string().trim().min(1).max(PUSH_TITLE_MAX).optional(),
  body: z.string().trim().max(PUSH_BODY_MAX).optional(),
});

/**
 * Web Push for the signed-in person (Preferences > Notifications): the server's public key, their devices, subscribe, unsubscribe and a
 * test push. No route returns a subscription's endpoint or keys.
 */
export function createPushRoutes(s: PushServices, trustedOrigins: readonly string[]): Elysia {
  const lastTest = new Map<string, number>();
  function mapError(e: unknown) {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof BadRequest)
      return fail(400, e.code, "This browser's subscription cannot be used.");
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  }
  const g = createGuardedRoute({ access: s.access, trustedOrigins, mapError });
  const routes = new Elysia({ prefix: "/api", normalize: false })
    .get(
      "/push",
      g(async (c) => ({
        publicKey: await s.keys.publicKey(),
        keyState: await s.keys.state(),
        devices: await s.store.list(c.actor.userId),
      })),
    )
    .post(
      "/push/subscriptions",
      g(async (c) => {
        const checked = checkPushSubscription(subscription.parse(c.body));
        if (!checked.ok) throw new BadRequest(checked.issue.toUpperCase());
        // A push service is always public: a name that resolves to a private or local address is refused, whatever the network setting.
        const ips = await s.resolve(new URL(checked.value.endpoint).hostname).catch(() => []);
        if (resolvedAddressIssue(ips, { allowLocal: false }))
          throw new BadRequest("ENDPOINT_FORBIDDEN_HOST");
        return { id: await s.store.save(c.actor.userId, checked.value) };
      }),
    )
    .delete(
      "/push/subscriptions",
      g(async (c) => {
        const { endpoint } = z.object({ endpoint: z.string().min(1).max(4096) }).parse(c.body);
        return { removed: await s.store.unsubscribe(c.actor.userId, { endpoint }) };
      }),
    )
    .delete(
      "/push/subscriptions/:id",
      g(async (c) => {
        const id = z.uuid().parse(c.params.id);
        return { removed: await s.store.unsubscribe(c.actor.userId, { id }) };
      }),
    )
    .post(
      "/push/test",
      g(async (c) => {
        const now = Date.now();
        if (now - (lastTest.get(c.actor.userId) ?? 0) < TEST_EVERY_MS)
          return { sent: 0, failed: 0, waited: true };
        // The web app sends the words in the person's language; plain text, cut short like any push.
        const text = testText.parse(c.body ?? {});
        lastTest.set(c.actor.userId, now);
        const outcomes = await s.sender.test(c.actor.userId, {
          title: text.title ?? "Zetta",
          body: text.body ?? "",
          url: "/preferences#notifications",
          tag: "push-test",
        });
        return {
          sent: outcomes.filter((o) => o === "sent").length,
          failed: outcomes.filter((o) => o !== "sent").length,
          waited: false,
        };
      }),
    );
  // The app mounts it like any plugin: its route types are not part of the app's.
  return routes as unknown as Elysia;
}
