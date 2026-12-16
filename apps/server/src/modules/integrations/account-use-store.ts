import type { Database } from "@zetta/db";
import { and, asc, eq, inArray } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";
import { botIntegration, mcpServer } from "@zetta/db/schema/features";
import { canSeeBot } from "../chat/bot-visibility";
import { audit } from "../features/audit";
import { AccessError, type ActiveActor } from "../identity/access";
import {
  ACCOUNT_USES,
  accountChoices,
  PERSONAL_DATA_PLUGINS,
  type AccountUse,
} from "./account-use";
import { getPlugin, listPlugins } from "./plugins/registry";

export const ACCOUNT_USE_ERRORS = {
  NOT_USED: [400, "This bot does not use that plugin."],
  NO_CHOICE: [400, "That plugin has no account to choose."],
  NO_OWN_ACCOUNT: [400, "Connect your own account of that plugin to this bot first."],
  NO_TEAM_ACCOUNT: [400, "The workspace has no shared account of that plugin."],
} as const;

export class AccountUseError extends Error {
  constructor(public readonly code: keyof typeof ACCOUNT_USE_ERRORS) {
    super(ACCOUNT_USE_ERRORS[code][1]);
  }
}

/**
 * The plugins that take a choice: the ones Zetta runs itself with an account the person connected. A built-in plugin has no account, and
 * a remote MCP server is handed to the agent's own process, so both stay with what each person bound (`each_person`, not changeable).
 * A password manager is never lent: its logins are one person's.
 */
export const takesAccountUse = (name: string): boolean => {
  const d = getPlugin(name);
  return d?.kind === "native" && !d.builtin && !d.credentials;
};

export type BotAccountUse = {
  /** The plugin's id and name. */
  id: string;
  name: string;
  use: AccountUse;
  /** What the owner may pick now. One entry: there is nothing to choose. */
  choices: AccountUse[];
  /** Mail, calendar, files or contacts: lending the owner's account shows teammates the owner's private data. */
  personal: boolean;
  /** Whether the person reading may change it now: the bot's owner, with more than one choice. */
  editable: boolean;
};

/** The owner's choice of account per plugin of a bot: read by whoever may see the bot, changed by its owner only. */
export function createAccountUse(db: Database) {
  const ownersRows = (botId: string, ownerUserId: string) =>
    db
      .select({ s: mcpServer, i: botIntegration })
      .from(botIntegration)
      .innerJoin(mcpServer, eq(mcpServer.id, botIntegration.serverId))
      .where(and(eq(botIntegration.botId, botId), eq(botIntegration.ownerUserId, ownerUserId)))
      .orderBy(asc(botIntegration.id));
  const seen = async (a: ActiveActor, botId: string) => {
    const [b] = await db
      .select()
      .from(bot)
      .where(and(eq(bot.id, botId), eq(bot.archived, false)));
    if (!b || !(await canSeeBot(db, a.userId, b))) throw new AccessError("NOT_FOUND");
    return b;
  };
  const teamNames = async (names: string[]) =>
    names.length
      ? new Set(
          (
            await db
              .select({ name: mcpServer.name })
              .from(mcpServer)
              .where(and(eq(mcpServer.sharing, "team"), inArray(mcpServer.name, names)))
          ).map((r) => r.name),
        )
      : new Set<string>();

  return {
    /** Per plugin the owner bound to the bot, in catalog order: whose account teammates use, and what the owner may pick. */
    async list(a: ActiveActor, botId: string): Promise<BotAccountUse[]> {
      const b = await seen(a, botId);
      const rows = await ownersRows(b.id, b.ownerUserId);
      const team = await teamNames([...new Set(rows.map((r) => r.s.name))]);
      return listPlugins().flatMap((d) => {
        const mine = rows.filter((r) => r.s.name === d.id);
        if (!mine.length) return [];
        const takes = takesAccountUse(d.id);
        const choices = takes
          ? accountChoices({
              ownBound: mine.some((r) => r.s.sharing === "private"),
              teamExists: team.has(d.id),
            })
          : (["each_person"] as AccountUse[]);
        const set = takes ? mine[0]!.i.accountUse : "each_person";
        // The owner's own account is gone: the bot is back on each person's own, so that is what is shown. A shared account that is
        // gone stays shown, because the bot still refuses to use anything else.
        const use = set === "owner" && !choices.includes("owner") ? "each_person" : set;
        return [
          {
            id: d.id,
            name: d.name,
            use,
            choices: choices.includes(use) ? choices : [...choices, use],
            personal: PERSONAL_DATA_PLUGINS.has(d.id),
            editable: b.ownerUserId === a.userId && choices.length > 1,
          },
        ];
      });
    },

    /** The owner sets whose account everyone else uses for one plugin of the bot. */
    async set(a: ActiveActor, botId: string, plugin: string, use: AccountUse) {
      if (!ACCOUNT_USES.includes(use)) throw new AccountUseError("NO_CHOICE");
      const b = await seen(a, botId);
      // Only the owner: an administrator who manages the sharing never decides whose account is lent.
      if (b.ownerUserId !== a.userId) throw new AccessError("ACCESS_DENIED");
      const rows = (await ownersRows(b.id, b.ownerUserId)).filter((r) => r.s.name === plugin);
      if (!rows.length) throw new AccountUseError("NOT_USED");
      if (!takesAccountUse(plugin)) throw new AccountUseError("NO_CHOICE");
      if (use === "owner" && !rows.some((r) => r.s.sharing === "private"))
        throw new AccountUseError("NO_OWN_ACCOUNT");
      if (use === "team" && !(await teamNames([plugin])).has(plugin))
        throw new AccountUseError("NO_TEAM_ACCOUNT");
      await db
        .update(botIntegration)
        .set({ accountUse: use })
        .where(
          and(
            eq(botIntegration.botId, b.id),
            eq(botIntegration.ownerUserId, b.ownerUserId),
            inArray(
              botIntegration.id,
              rows.map((r) => r.i.id),
            ),
          ),
        );
      await audit(db, a.userId, {
        kind: "connection",
        outcome: "ok",
        botId: b.id,
        subjectId: plugin,
        detail: `account-use:${use}`,
      });
      return { id: plugin, use };
    },
  };
}
export type AccountUseService = ReturnType<typeof createAccountUse>;
