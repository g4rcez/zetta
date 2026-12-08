import { SESSION_ONLINE_SECONDS } from "@zetta/core/session-client";
import type { Database } from "@zetta/db";
import { and, eq, gt } from "@zetta/db/query";
import { session } from "@zetta/db/schema/auth";

/**
 * Whether a sign-in session is online now: the live channel (`/api/events`) is open for it. Kept in the `session` row (`last_active_at`),
 * not in memory, so any server instance can answer for a session another one holds, and a restart does not make everyone look offline.
 */
export type SessionPresence = {
  /**
   * Marks the session active now. `alive` is false when the session is gone or expired (signed out, revoked from another device), so the
   * stream that asked can close. `cameOnline` is true when it was not online a moment ago: the person's other devices should look again.
   */
  touch(userId: string, sessionId: string): Promise<{ alive: boolean; cameOnline: boolean }>;
};

/** Whether a session that was last active at `lastActiveAt` counts as online at `now`. */
export function isOnline(lastActiveAt: Date | null | undefined, now: Date): boolean {
  return !!lastActiveAt && now.getTime() - lastActiveAt.getTime() < SESSION_ONLINE_SECONDS * 1000;
}

export function createSessionPresence(
  db: Database,
  clock: () => Date = () => new Date(),
): SessionPresence {
  return {
    async touch(userId, sessionId) {
      const now = clock();
      // Only the person's own, unexpired session: a stale id or somebody else's never gets a row written.
      const [row] = await db
        .select({ lastActiveAt: session.lastActiveAt })
        .from(session)
        .where(
          and(eq(session.id, sessionId), eq(session.userId, userId), gt(session.expiresAt, now)),
        );
      if (!row) return { alive: false, cameOnline: false };
      await db
        .update(session)
        // `updatedAt` stays as it is: Better Auth owns it, and `$onUpdate` would move it on every heartbeat.
        .set({ lastActiveAt: now, updatedAt: session.updatedAt })
        .where(eq(session.id, sessionId));
      return { alive: true, cameOnline: !isOnline(row.lastActiveAt, now) };
    },
  };
}
