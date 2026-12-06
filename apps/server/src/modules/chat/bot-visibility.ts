// Who may see and use a bot (docs/decisions/bot-sharing.md). One rule, so a new way to share a bot reaches every place that lists or
// loads one: the owner, everyone in the workspace when it is `team`, and the people on its list when it is `people`.
// A bot shared as someone's Chief (`chief_share`) is a separate path (workspaces/chief.ts) that the callers that need it add themselves.
import type { Database } from "@zetta/db";
import { and, eq, inArray, notInArray, or, type SQL } from "@zetta/db/query";
import { bot, botShare } from "@zetta/db/schema/chat";
import { workspaceMember } from "@zetta/db/schema/workspaces";

type Reader = Pick<Database, "select">;

/**
 * The ids of the bots shared with this person, as a subquery for `inArray(bot.id, ...)`. A share in a workspace the person was removed
 * from opens nothing, even if the row was left behind. (A person with no workspace rows at all, old data, keeps their shares: the
 * guard is on a removal, not on a missing row.)
 */
export const sharedBotIds = (db: Reader, userId: string) =>
  db
    .select({ id: botShare.botId })
    .from(botShare)
    .where(
      and(
        eq(botShare.userId, userId),
        notInArray(
          botShare.workspaceId,
          db
            .select({ id: workspaceMember.workspaceId })
            .from(workspaceMember)
            .where(and(eq(workspaceMember.userId, userId), eq(workspaceMember.status, "removed"))),
        ),
      ),
    );

/** The bots this person owns, the team's, and the ones shared with them by name. */
export const botVisibleTo = (db: Reader, userId: string): SQL =>
  or(
    eq(bot.ownerUserId, userId),
    eq(bot.visibility, "team"),
    and(eq(bot.visibility, "people"), inArray(bot.id, sharedBotIds(db, userId))),
  )!;

type Loaded = { id: string; ownerUserId: string; visibility: "private" | "people" | "team" };

/** `botVisibleTo` for a bot that is already loaded. Reads the share list only when the bot is `people` and someone else's. */
export async function canSeeBot(db: Reader, userId: string, row: Loaded): Promise<boolean> {
  return (await filterVisibleBots(db, userId, [row])).length > 0;
}

/** The subset of loaded bots this person may see, with one read of the share list for all of them. */
export async function filterVisibleBots<T extends Loaded>(
  db: Reader,
  userId: string,
  rows: readonly T[],
): Promise<T[]> {
  const needsList = rows.some((r) => r.visibility === "people" && r.ownerUserId !== userId);
  const shared = needsList ? new Set((await sharedBotIds(db, userId)).map((r) => r.id)) : undefined;
  return rows.filter(
    (r) =>
      r.ownerUserId === userId ||
      r.visibility === "team" ||
      (r.visibility === "people" && shared?.has(r.id) === true),
  );
}
