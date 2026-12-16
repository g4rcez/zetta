import type { AccountUse } from "../../integrations/account-use";
import { ACCOUNT_USE_ERRORS } from "../../integrations/account-use-store";
import { AccessError } from "../../identity/access";
import { eq } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";
import { pick } from "./resolve";
import type { ChiefArgs } from "./schemas";
import type { Applied, ApplyCtx, ChiefCtx, DiffLine, Outcome } from "./types";

/** How a card names each choice, said to the person who owns the bot. */
const LABEL: Record<AccountUse, string> = {
  each_person: "each person's own account",
  owner: "your own account, lent to everyone who uses the bot",
  team: "the workspace's shared account",
};

/** Said when the person is not the bot's owner: the route refuses them too (account-use-store.ts, ACCESS_DENIED). */
export const notOwnerRefusal = (name: string) =>
  `${name} is not the user's bot: only its owner chooses whose account it uses for each app. The bot's page refuses anyone else too.`;

/**
 * Whose account at each app a bot uses for the people it is shared with (integrations/account-use-store.ts, docs/decisions/bot-account-use.md).
 * `list` reads for any bot the person can see. `set` is a card with before and after, for the bot's owner only, never remembered: lending
 * the owner's mail or calendar to teammates is a decision about one bot and one app each time.
 */
export async function runAccountUse(ctx: ChiefCtx, a: ChiefArgs<"account_use">): Promise<Outcome> {
  const service = ctx.deps.mcp?.accountUse;
  if (!service) return { error: "apps are not available on this server." };
  const found = pick(await ctx.deps.chat.listBots(ctx.actor), a.bot, (b) => b.name, "bot");
  if ("error" in found) return found;
  const target = found.hit;
  const apps = await service.list(ctx.actor, target.id);
  if (a.action === "list")
    return {
      read: `account_use.list ${target.name}:\n${JSON.stringify(
        apps.map((p) => ({
          app: p.id,
          name: p.name,
          use: p.use,
          choices: p.choices,
          personalData: p.personal || undefined,
          canChange: p.editable,
        })),
      )}`,
    };

  const [row] = await ctx.deps.db
    .select({ ownerUserId: bot.ownerUserId })
    .from(bot)
    .where(eq(bot.id, target.id));
  if (row?.ownerUserId !== ctx.actor.userId) return { error: notOwnerRefusal(target.name) };
  const app = pick(apps, a.app, (p) => p.name, "app");
  if ("error" in app)
    return { error: `${target.name} does not use "${a.app}". Use an app from account_use list.` };
  const p = app.hit;
  if (p.use === a.use)
    return { error: `${target.name} already uses ${LABEL[a.use]} for ${p.name}.` };
  if (!p.choices.includes(a.use) || p.choices.length < 2)
    return {
      error:
        p.choices.length < 2
          ? ACCOUNT_USE_ERRORS.NO_CHOICE[1]
          : a.use === "owner"
            ? ACCOUNT_USE_ERRORS.NO_OWN_ACCOUNT[1]
            : ACCOUNT_USE_ERRORS.NO_TEAM_ACCOUNT[1],
    };
  const diff: DiffLine[] = [
    { field: "bot", from: null, to: target.name },
    { field: `${p.name} account`, from: LABEL[p.use], to: LABEL[a.use] },
  ];
  if (a.use === "owner" && p.personal)
    diff.push({
      field: "warning",
      from: null,
      to: `everyone who uses ${target.name} will read and act on your own ${p.name} (mail, calendar, files or contacts)`,
    });
  return {
    plan: {
      title: `Change whose ${p.name} account ${target.name} uses`,
      diff,
      patch: {
        tool: "account_use",
        op: "set",
        botId: target.id,
        app: p.id,
        from: p.use,
        use: a.use,
      },
    },
  };
}

export async function applyAccountUse(ctx: ApplyCtx, p: Record<string, unknown>): Promise<Applied> {
  const service = ctx.deps.mcp?.accountUse;
  if (!service) throw new Error("apps are not available on this server.");
  const v = p as { op: string; botId: string; app: string; from: AccountUse; use: AccountUse };
  if (v.op !== "set") throw new Error(`unknown account use change ${v.op}`);
  // The choice moved since the card was made: the card is stale, like a form that lost a race.
  const now = (await service.list(ctx.actor, v.botId)).find((x) => x.id === v.app);
  if (!now || now.use !== v.from) throw new AccessError("NOT_FOUND");
  // The store checks again that the person owns the bot and that the choice exists.
  await service.set(ctx.actor, v.botId, v.app, v.use);
}
