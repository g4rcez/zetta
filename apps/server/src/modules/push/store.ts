import { PUSH_LIMITS, type PushSubscriptionInput } from "@zetta/core/push";
import type { Database } from "@zetta/db";
import { and, desc, eq, inArray, isNull, sql } from "@zetta/db/query";
import { pushSubscription } from "@zetta/db/schema/push";

/** What a person sees of one of their devices: never the endpoint or the keys (whoever holds them can push to it). */
export type PushDevice = { id: string; userAgent: string; createdAt: number; lastUsedAt: number };
/** What only the sender reads. */
export type PushTarget = { id: string; endpoint: string; p256dh: string; auth: string };

/** The rows of `push_subscription`. Every function is scoped to one person except `remove` and `touch`, which the sender calls by id. */
export function createPushStore(db: Database) {
  return {
    /**
     * Saves a checked subscription. The endpoint is unique: a device subscribed again by another person moves to that person and is
     * usable again. Beyond `PUSH_LIMITS.perUser`, the oldest devices of the person are dropped.
     */
    async save(userId: string, v: Required<PushSubscriptionInput>) {
      const now = new Date();
      const [row] = await db
        .insert(pushSubscription)
        .values({ userId, ...v, lastUsedAt: now })
        .onConflictDoUpdate({
          target: pushSubscription.endpoint,
          set: {
            userId,
            p256dh: v.p256dh,
            auth: v.auth,
            userAgent: v.userAgent,
            lastUsedAt: now,
            failedAt: null,
          },
        })
        .returning({ id: pushSubscription.id });
      const kept = await db
        .select({ id: pushSubscription.id })
        .from(pushSubscription)
        .where(eq(pushSubscription.userId, userId))
        .orderBy(desc(pushSubscription.lastUsedAt), desc(pushSubscription.id));
      const extra = kept.slice(PUSH_LIMITS.perUser).map((r) => r.id);
      if (extra.length)
        await db.delete(pushSubscription).where(inArray(pushSubscription.id, extra));
      return row!.id;
    },
    async list(userId: string): Promise<PushDevice[]> {
      const rows = await db
        .select({
          id: pushSubscription.id,
          userAgent: pushSubscription.userAgent,
          createdAt: pushSubscription.createdAt,
          lastUsedAt: pushSubscription.lastUsedAt,
        })
        .from(pushSubscription)
        .where(and(eq(pushSubscription.userId, userId), isNull(pushSubscription.failedAt)))
        .orderBy(desc(pushSubscription.lastUsedAt));
      return rows.map((r) => ({
        id: r.id,
        userAgent: r.userAgent,
        createdAt: r.createdAt.getTime(),
        lastUsedAt: r.lastUsedAt.getTime(),
      }));
    },
    /** The person's devices a push can go to. */
    async targets(userId: string): Promise<PushTarget[]> {
      return db
        .select({
          id: pushSubscription.id,
          endpoint: pushSubscription.endpoint,
          p256dh: pushSubscription.p256dh,
          auth: pushSubscription.auth,
        })
        .from(pushSubscription)
        .where(and(eq(pushSubscription.userId, userId), isNull(pushSubscription.failedAt)));
    },
    /** Removes one of the person's devices, by id or by the endpoint their browser knows. True when one was removed. */
    async unsubscribe(userId: string, by: { id: string } | { endpoint: string }) {
      const rows = await db
        .delete(pushSubscription)
        .where(
          and(
            eq(pushSubscription.userId, userId),
            "id" in by
              ? eq(pushSubscription.id, by.id)
              : eq(pushSubscription.endpoint, by.endpoint),
          ),
        )
        .returning({ id: pushSubscription.id });
      return rows.length > 0;
    },
    /** The push service said the subscription is gone (404, 410): it is deleted. */
    async remove(id: string) {
      await db.delete(pushSubscription).where(eq(pushSubscription.id, id));
    },
    async touch(id: string) {
      await db
        .update(pushSubscription)
        .set({ lastUsedAt: sql`now()` })
        .where(eq(pushSubscription.id, id));
    },
  };
}
export type PushStore = ReturnType<typeof createPushStore>;
