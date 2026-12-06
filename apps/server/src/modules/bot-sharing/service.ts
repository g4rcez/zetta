// Who a bot is shared with (docs/decisions/bot-sharing.md): its visibility and, for `people`, the list. The owner changes both, and so do the
// administrators of the workspace, for a bot that is not private (a private bot stays closed to everyone but its owner).
import { topics } from "@zetta/core/live-topics";
import type { Database } from "@zetta/db";
import { and, eq, inArray, notInArray, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, botRevision, botShare } from "@zetta/db/schema/chat";
import { membership } from "@zetta/db/schema/identity";
import { workspaceMember } from "@zetta/db/schema/workspaces";
import { snapshotBotConfig } from "../bots/bot-revision";
import { canSeeBot } from "../chat/bot-visibility";
import { events } from "../events/bus";
import { audit } from "../features/audit";
import { AccessError, type ActiveActor } from "../identity/access";
import { keyset, type PageInput } from "../pagination";

export const SHARING_VISIBILITIES = ["private", "people", "team"] as const;
export type SharingVisibility = (typeof SHARING_VISIBILITIES)[number];
/** The most people one bot is shared with. */
export const SHARE_LIMIT = 100;

export const SHARING_ERRORS = {
  CONFLICT: [409, "The bot changed since you opened it. Reload and try again."],
  INVALID: [400, "Check the details and try again."],
} as const;

export class SharingError extends Error {
  constructor(
    public readonly code: keyof typeof SHARING_ERRORS,
    public readonly detail?: string,
  ) {
    super(detail ?? SHARING_ERRORS[code][1]);
  }
}

type Reader = Pick<Database, "select">;
type Lines = {
  lines(ids: readonly string[]): Promise<Map<string, { avatar: unknown; title: string }>>;
};

/** A share row of someone who was removed from the workspace: it is still in the table, but it opens nothing and is not shown. */
const leftBehind = sql`exists (select 1 from ${workspaceMember} where ${workspaceMember.workspaceId} = ${botShare.workspaceId} and ${workspaceMember.userId} = ${botShare.userId} and ${workspaceMember.status} = 'removed')`;

export function createBotSharing(db: Database, deps: { people?: Lines } = {}) {
  /**
   * The bot the actor may manage the sharing of. Its owner always may. An administrator may when the bot is not private. Anyone else who can
   * see the bot is told they may not; anyone who cannot is told it is not there.
   */
  async function managed(tx: Reader, actor: ActiveActor, botId: string, lock = false) {
    const query = tx
      .select()
      .from(bot)
      .where(and(eq(bot.id, botId), eq(bot.archived, false)));
    const [b] = await (lock ? query.for("update") : query);
    if (!b) throw new AccessError("NOT_FOUND");
    if (b.ownerUserId === actor.userId) return b;
    if (actor.isAdmin && b.visibility !== "private") return b;
    throw new AccessError((await canSeeBot(tx, actor.userId, b)) ? "ACCESS_DENIED" : "NOT_FOUND");
  }

  return {
    /** The visibility and one page of the people a bot is shared with, by name. */
    async read(actor: ActiveActor, botId: string, input: PageInput = {}) {
      const b = await managed(db, actor, botId);
      const k = keyset(
        [
          { expr: user.name, type: "text" },
          { expr: user.id, type: "text" },
        ],
        "asc",
        input,
      );
      const page = k.page(
        await db
          .select({ userId: botShare.userId, name: user.name, cursorKey: k.key })
          .from(botShare)
          .innerJoin(user, eq(user.id, botShare.userId))
          .where(and(eq(botShare.botId, b.id), sql`not ${leftBehind}`, k.after))
          .orderBy(...k.orderBy)
          .limit(k.limit),
      );
      const lines = await deps.people?.lines(page.items.map((p) => p.userId));
      return {
        visibility: b.visibility,
        version: b.version,
        people: {
          items: page.items.map((p) => ({
            userId: p.userId,
            name: p.name,
            avatar: lines?.get(p.userId)?.avatar ?? null,
            title: lines?.get(p.userId)?.title ?? "",
          })),
          nextCursor: page.nextCursor,
        },
      };
    },

    /**
     * Sets who the bot is shared with. `people` takes the whole list: people not on it lose the bot, people new on it gain it, the rest keep
     * the row they have. `private` and `team` delete the list. A Chief is always private.
     */
    async set(
      actor: ActiveActor,
      botId: string,
      input: {
        expectedVersion: number;
        visibility: SharingVisibility;
        userIds?: readonly string[];
      },
    ) {
      const outcome = await db.transaction(async (tx) => {
        const b = await managed(tx, actor, botId, true);
        if (b.kind === "chief") throw new SharingError("INVALID", "A Chief is always private.");
        if (b.version !== input.expectedVersion) throw new SharingError("CONFLICT");
        const ids =
          input.visibility === "people"
            ? [...new Set(input.userIds ?? [])].filter((id) => id !== b.ownerUserId)
            : [];
        if (input.visibility === "people") {
          if (!ids.length) throw new SharingError("INVALID", "Pick at least one person.");
          if (ids.length > SHARE_LIMIT)
            throw new SharingError(
              "INVALID",
              `A bot is shared with at most ${SHARE_LIMIT} people.`,
            );
          const found = await tx
            .select({ id: workspaceMember.userId })
            .from(workspaceMember)
            .innerJoin(membership, eq(membership.userId, workspaceMember.userId))
            .where(
              and(
                eq(workspaceMember.workspaceId, b.workspaceId),
                eq(workspaceMember.status, "active"),
                eq(membership.status, "active"),
                inArray(workspaceMember.userId, ids),
              ),
            );
          if (found.length !== ids.length)
            throw new SharingError(
              "INVALID",
              "Everyone on the list must be a member of this workspace.",
            );
        } else if (input.userIds?.length) {
          throw new SharingError("INVALID", "Only a bot shared with some people has a list.");
        }
        const [row] = await tx
          .update(bot)
          .set({
            visibility: input.visibility,
            version: sql`${bot.version} + 1`,
            updatedAt: new Date(),
          })
          .where(and(eq(bot.id, b.id), eq(bot.version, b.version)))
          .returning();
        if (!row) throw new SharingError("CONFLICT");
        const before = await tx
          .select({ id: botShare.userId })
          .from(botShare)
          .where(eq(botShare.botId, b.id));
        await tx
          .delete(botShare)
          .where(
            ids.length
              ? and(eq(botShare.botId, b.id), notInArray(botShare.userId, ids))
              : eq(botShare.botId, b.id),
          );
        if (ids.length)
          await tx
            .insert(botShare)
            .values(
              ids.map((userId) => ({
                botId: b.id,
                userId,
                grantedByUserId: actor.userId,
                workspaceId: b.workspaceId,
              })),
            )
            .onConflictDoNothing();
        await tx
          .insert(botRevision)
          .values({
            botId: b.id,
            version: row.version,
            config: snapshotBotConfig(row),
            changedByUserId: actor.userId,
          })
          .onConflictDoNothing();
        return { row, touched: [...new Set([...before.map((p) => p.id), ...ids])] };
      });
      await audit(db, actor.userId, {
        kind: "workspace",
        outcome: "ok",
        botId,
        detail: `bot-share:${input.visibility}`,
      });
      // Whoever gained or lost the bot sees its list change without a reload.
      events.publish(
        [...new Set([actor.userId, outcome.row.ownerUserId, ...outcome.touched])],
        topics.bots,
      );
      return { visibility: outcome.row.visibility, version: outcome.row.version };
    },
  };
}
export type BotSharing = ReturnType<typeof createBotSharing>;
