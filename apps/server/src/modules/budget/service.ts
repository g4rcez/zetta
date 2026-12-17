/**
 * Monthly budgets for bots (plans/032): an owner sets a cap in US dollars for one bot; the bot's runs stop when it is spent and the
 * owner is warned before that. The money is what Claude Code reports for a run (`total_cost_usd`); the other engines report none, so
 * their runs cannot be counted or stopped by it, and the settings page says so. On a subscription account the number is notional.
 */
import { topics } from "@zetta/core/live-topics";
import type { Database } from "@zetta/db";
import { and, eq, sql } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";
import { BUDGET_ON_LIMIT, botBudget, botSpend, type BudgetOnLimit } from "@zetta/db/schema/budgets";
import { attentionItem } from "@zetta/db/schema/features";
import { events } from "../events/bus";
import { audit } from "../features/audit";
import { closeAttentionKey, raiseAttention } from "../features/attention";
import { AccessError, type ActiveActor } from "../identity/access";
import { HarnessError, type BudgetGate } from "../chat/harness";

export const MICRO_PER_USD = 1_000_000;
/** The most a monthly budget may be: a typo of a zero too many is refused, not saved. */
export const MAX_BUDGET_USD = 100_000;

export class BudgetError extends Error {
  constructor(
    readonly code: "BAD_INPUT" | "NOT_SET",
    message: string,
  ) {
    super(message);
  }
}

/** The month a moment belongs to, in UTC: `2026-12`. A budget starts over at its first instant. */
export const periodOf = (d: Date) => d.toISOString().slice(0, 7);

/** The next whole US dollar at or above `micro`, in micro-dollars. */
const wholeDollar = (micro: number) => Math.ceil(micro / MICRO_PER_USD) * MICRO_PER_USD;
/** What "raise the limit by half" gives: a half more, to a whole dollar. */
export const raisedLimit = (micro: number) => wholeDollar(micro * 1.5);

const cardKey = (botId: string, period: string, kind: "warn" | "reached") =>
  `budget:${botId}:${period}:${kind}`;

export type BudgetView = {
  botId: string;
  period: string;
  /** Null: no budget. */
  monthlyLimitUsd: number | null;
  warnAtPercent: number;
  onLimit: BudgetOnLimit;
  spentUsd: number;
  /** Whether this bot's engine reports a cost. When not, the budget cannot count or stop its runs. */
  counted: boolean;
};

const usd = (micro: number) => Math.round(micro) / MICRO_PER_USD;

export function createBudgets(db: Database, deps: { now?: () => Date } = {}) {
  const now = deps.now ?? (() => new Date());
  const changed = (owner: string) => events.publish([owner], topics.budgets);

  /** A bot the actor owns, or any bot of the workspace for an administrator. */
  async function editable(a: ActiveActor, botId: string) {
    const [row] = await db
      .select({ id: bot.id, name: bot.name, owner: bot.ownerUserId, harness: bot.harness })
      .from(bot)
      .where(and(eq(bot.id, botId), eq(bot.archived, false)));
    if (!row || (row.owner !== a.userId && !a.isAdmin)) throw new AccessError("NOT_FOUND");
    return row;
  }

  async function spentIn(botId: string, period: string) {
    const [row] = await db
      .select({ spent: botSpend.spentMicroUsd })
      .from(botSpend)
      .where(and(eq(botSpend.botId, botId), eq(botSpend.period, period)));
    return row?.spent ?? 0;
  }

  /** One card for each bot, month and kind: a card the owner has answered is not raised again in the same month. */
  async function tell(
    botId: string,
    period: string,
    kind: "warn" | "reached",
    spent: number,
    limit: number,
  ) {
    const [b] = await db
      .select({ name: bot.name, owner: bot.ownerUserId })
      .from(bot)
      .where(eq(bot.id, botId));
    if (!b) return;
    const key = cardKey(botId, period, kind);
    const [had] = await db
      .select({ id: attentionItem.id })
      .from(attentionItem)
      .where(and(eq(attentionItem.ownerUserId, b.owner), eq(attentionItem.sourceKey, key)));
    if (had) return;
    await raiseAttention(db, b.owner, {
      kind: kind === "warn" ? "budget_warning" : "budget_reached",
      title:
        kind === "warn" ? `${b.name} is near its budget` : `${b.name} is paused: budget reached`,
      detail:
        kind === "warn"
          ? `It has spent about $${usd(spent).toFixed(2)} of $${usd(limit).toFixed(2)} this month.`
          : `It has spent $${usd(spent).toFixed(2)} of its $${usd(limit).toFixed(2)} budget this month, so its runs are paused until next month.`,
      nextAction:
        kind === "warn"
          ? "Raise the budget in the bot's settings if it needs more."
          : "Raise the limit, or keep it paused.",
      botId,
      subjectId: botId,
      resultLink: `/bots/${botId}/settings`,
      source: "manual",
      sourceKey: key,
    });
  }

  const gate: BudgetGate = {
    /** Throws `budget_exceeded` for a bot that has spent its month with `pause`; answers what is left otherwise. */
    async admit(botId) {
      const [b] = await db.select().from(botBudget).where(eq(botBudget.botId, botId));
      if (!b || b.onLimit !== "pause") return { remainingMicroUsd: null };
      const period = periodOf(now());
      const spent = await spentIn(botId, period);
      const remaining = b.monthlyLimitMicroUsd - spent;
      if (remaining > 0) return { remainingMicroUsd: remaining };
      await tell(botId, period, "reached", spent, b.monthlyLimitMicroUsd).catch(() => undefined);
      throw new HarnessError("budget_exceeded");
    },

    /** Adds a run's cost to its month in one statement, then raises the warning or the limit card the first time each is crossed. */
    async record(botId, costMicroUsd) {
      if (!Number.isFinite(costMicroUsd) || costMicroUsd <= 0) return;
      const period = periodOf(now());
      const [row] = await db
        .insert(botSpend)
        .values({ botId, period, spentMicroUsd: Math.round(costMicroUsd) })
        .onConflictDoUpdate({
          target: [botSpend.botId, botSpend.period],
          set: {
            spentMicroUsd: sql`${botSpend.spentMicroUsd} + ${Math.round(costMicroUsd)}`,
            updatedAt: new Date(),
          },
        })
        .returning({ spent: botSpend.spentMicroUsd });
      const [b] = await db.select().from(botBudget).where(eq(botBudget.botId, botId));
      if (!b || !row) return;
      if (row.spent >= b.monthlyLimitMicroUsd) {
        if (b.onLimit === "pause")
          await tell(botId, period, "reached", row.spent, b.monthlyLimitMicroUsd);
        else await tell(botId, period, "warn", row.spent, b.monthlyLimitMicroUsd);
      } else if (row.spent * 100 >= b.monthlyLimitMicroUsd * b.warnAtPercent)
        await tell(botId, period, "warn", row.spent, b.monthlyLimitMicroUsd);
    },
  };

  const service = {
    gate,

    async get(a: ActiveActor, botId: string): Promise<BudgetView> {
      const b = await editable(a, botId);
      const [row] = await db.select().from(botBudget).where(eq(botBudget.botId, botId));
      const period = periodOf(now());
      return {
        botId,
        period,
        monthlyLimitUsd: row ? usd(row.monthlyLimitMicroUsd) : null,
        warnAtPercent: row?.warnAtPercent ?? 80,
        onLimit: row?.onLimit ?? "pause",
        spentUsd: usd(await spentIn(botId, period)),
        counted: b.harness === "claude-code",
      };
    },

    async set(
      a: ActiveActor,
      botId: string,
      v: {
        monthlyLimitUsd: number;
        warnAtPercent?: number | undefined;
        onLimit?: BudgetOnLimit | undefined;
      },
    ) {
      const b = await editable(a, botId);
      const limit = Math.round(v.monthlyLimitUsd * MICRO_PER_USD);
      const warn = v.warnAtPercent ?? 80;
      const onLimit = v.onLimit ?? "pause";
      if (
        !Number.isFinite(v.monthlyLimitUsd) ||
        v.monthlyLimitUsd < 0.01 ||
        v.monthlyLimitUsd > MAX_BUDGET_USD
      )
        throw new BudgetError(
          "BAD_INPUT",
          `A budget is between $0.01 and $${MAX_BUDGET_USD.toLocaleString("en-US")} a month.`,
        );
      if (!Number.isInteger(warn) || warn < 1 || warn > 100)
        throw new BudgetError("BAD_INPUT", "The warning is a percent between 1 and 100.");
      if (!BUDGET_ON_LIMIT.includes(onLimit))
        throw new BudgetError("BAD_INPUT", "That is not a choice.");
      await db
        .insert(botBudget)
        .values({
          botId,
          monthlyLimitMicroUsd: limit,
          warnAtPercent: warn,
          onLimit,
          updatedByUserId: a.userId,
        })
        .onConflictDoUpdate({
          target: botBudget.botId,
          set: {
            monthlyLimitMicroUsd: limit,
            warnAtPercent: warn,
            onLimit,
            updatedByUserId: a.userId,
            updatedAt: new Date(),
          },
        });
      // A limit raised above what is spent lets the bot run again, so the card that said it was paused is closed.
      const period = periodOf(now());
      if ((await spentIn(botId, period)) < limit)
        await closeAttentionKey(db, b.owner, cardKey(botId, period, "reached"), "resolved");
      await audit(db, a.userId, { kind: "tool_call", outcome: "ok", botId, detail: "budget_set" });
      changed(b.owner);
      return service.get(a, botId);
    },

    /** No budget any more. */
    async clear(a: ActiveActor, botId: string) {
      const b = await editable(a, botId);
      await db.delete(botBudget).where(eq(botBudget.botId, botId));
      const period = periodOf(now());
      await closeAttentionKey(db, b.owner, cardKey(botId, period, "reached"), "resolved");
      await closeAttentionKey(db, b.owner, cardKey(botId, period, "warn"), "resolved");
      await audit(db, a.userId, {
        kind: "tool_call",
        outcome: "ok",
        botId,
        detail: "budget_cleared",
      });
      changed(b.owner);
      return service.get(a, botId);
    },

    /** The card's "raise the limit by half": a half more, to a whole dollar. */
    async raise(a: ActiveActor, botId: string) {
      await editable(a, botId);
      const [row] = await db.select().from(botBudget).where(eq(botBudget.botId, botId));
      if (!row) throw new BudgetError("NOT_SET", "This bot has no budget.");
      return service.set(a, botId, {
        monthlyLimitUsd: raisedLimit(row.monthlyLimitMicroUsd) / MICRO_PER_USD,
        warnAtPercent: row.warnAtPercent,
        onLimit: row.onLimit,
      });
    },

    /** Whether the bot is paused by its budget right now: for its status line. */
    async pausedNow(botId: string): Promise<boolean> {
      const [b] = await db.select().from(botBudget).where(eq(botBudget.botId, botId));
      if (!b || b.onLimit !== "pause") return false;
      return (await spentIn(botId, periodOf(now()))) >= b.monthlyLimitMicroUsd;
    },
  };
  return service;
}

export type Budgets = ReturnType<typeof createBudgets>;
