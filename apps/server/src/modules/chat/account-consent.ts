import type { Database } from "@zetta/db";
import { and, desc, eq, isNull, or } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";
import { approvalRule } from "@zetta/db/schema/features";
import type { ActiveActor } from "../identity/access";
import { getPlugin } from "../integrations/plugins/registry";

/**
 * A person's answer to "may a bot someone else owns use my own account at an app?" (docs/decisions/bot-account-use.md).
 *
 * The first time such a bot would use the person's own account, the call waits on a card with four answers: allow once, always for this
 * bot, always for every bot shared with me, or skip. The two "always" answers are kept here, per person, as rows of `approval_rule`
 * with the kind `own_account`: the same table as "Always allow", so a deleted bot takes its answers with it and the answers are revoked,
 * never deleted. A row with no bot covers every bot someone else owns.
 *
 * These rows are read only here. The "Always allow" rules (approval-rules.ts) match by the kind of the card, which is never this kind,
 * so neither store sees the other's rows as its own.
 */
export const OWN_ACCOUNT_KIND = "own_account";

/** How far an answer reaches: this bot, or every bot someone else owns. */
export type ConsentReach = "bot" | "all";

const LABEL: Record<ConsentReach, string> = {
  bot: "Use my own accounts",
  all: "Use my own accounts, for every bot shared with me",
};

export function createAccountConsent(db: Database) {
  const mine = (userId: string) =>
    and(
      eq(approvalRule.ownerUserId, userId),
      eq(approvalRule.kind, OWN_ACCOUNT_KIND),
      eq(approvalRule.status, "active"),
    );
  return {
    /** Whether this person already said this bot may use their own accounts. Never true because of someone else's answer. */
    async allowed(userId: string, botId: string): Promise<boolean> {
      const [row] = await db
        .select({ id: approvalRule.id })
        .from(approvalRule)
        .where(and(mine(userId), or(eq(approvalRule.botId, botId), isNull(approvalRule.botId))))
        .limit(1);
      return Boolean(row);
    },
    /** Keeps an "always" answer from the card the person just approved. Repeating it keeps one row. */
    async remember(userId: string, reach: ConsentReach, botId: string, proposalId?: string) {
      const target = reach === "all" ? null : botId;
      const [existing] = await db
        .select({ id: approvalRule.id })
        .from(approvalRule)
        .where(
          and(mine(userId), target ? eq(approvalRule.botId, target) : isNull(approvalRule.botId)),
        )
        .limit(1);
      if (existing) return existing;
      const [row] = await db
        .insert(approvalRule)
        .values({
          ownerUserId: userId,
          botId: target,
          kind: OWN_ACCOUNT_KIND,
          label: LABEL[reach],
          sourceProposalId: proposalId ?? null,
        })
        .returning({ id: approvalRule.id });
      return row!;
    },
    /** The person's kept answers, newest first, for their preferences. `botName` is null for the answer that covers every bot. */
    async list(userId: string) {
      const rows = await db
        .select({
          id: approvalRule.id,
          botId: approvalRule.botId,
          botName: bot.name,
          createdAt: approvalRule.createdAt,
        })
        .from(approvalRule)
        .leftJoin(bot, eq(bot.id, approvalRule.botId))
        .where(mine(userId))
        .orderBy(desc(approvalRule.createdAt), desc(approvalRule.id));
      return rows.map((r) => ({
        id: r.id,
        reach: (r.botId ? "bot" : "all") as ConsentReach,
        botId: r.botId,
        botName: r.botName,
        createdAt: r.createdAt,
      }));
    },
    /** Forgets one answer: the next use asks again. Only the person's own. */
    async forget(userId: string, id: string) {
      const [row] = await db
        .update(approvalRule)
        .set({ status: "revoked", revokedAt: new Date() })
        .where(and(mine(userId), eq(approvalRule.id, id)))
        .returning({ id: approvalRule.id });
      return row;
    },
  };
}
export type AccountConsent = ReturnType<typeof createAccountConsent>;

/**
 * For a call made outside a chat turn (a workflow step): the app where it would use the person's own account through a bot someone else
 * owns, before they said this bot may. Undefined: the call may go on.
 */
export async function ownAccountToAsk(
  db: Database,
  plugins: {
    accountFor(
      actor: ActiveActor,
      botId: string,
      pluginId: string,
    ): Promise<{ of: string; owner?: string | undefined } | undefined>;
  },
  actor: ActiveActor,
  botId: string,
  pluginId: string,
): Promise<string | undefined> {
  const [who] = await db.select({ owner: bot.ownerUserId }).from(bot).where(eq(bot.id, botId));
  if (!who || who.owner === actor.userId) return undefined;
  const account = await plugins.accountFor(actor, botId, pluginId);
  if (account?.of !== "person" || account.owner !== actor.userId) return undefined;
  if (await createAccountConsent(db).allowed(actor.userId, botId)) return undefined;
  return getPlugin(pluginId)?.name ?? pluginId;
}
