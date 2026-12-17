import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { zetta } from "./pg-schema";
import { inWorkspace } from "./workspace-table";

import { user } from "./auth";
import { bot } from "./chat";

/** What happens when a bot has spent its month's budget: `pause` stops its runs until the next month; `warn` only tells the owner. */
export const BUDGET_ON_LIMIT = ["pause", "warn"] as const;
export type BudgetOnLimit = (typeof BUDGET_ON_LIMIT)[number];

/**
 * A bot's monthly budget, in millionths of a US dollar. One row per bot; no row, no budget. Spend comes from what Claude Code reports
 * for a run; other engines report no cost, so their runs are not counted and the cap cannot stop them (the page says so).
 */
export const botBudget = zetta.table(
  "bot_budget",
  {
    workspaceId: inWorkspace(),
    botId: uuid("bot_id")
      .primaryKey()
      .references(() => bot.id, { onDelete: "cascade", onUpdate: "restrict" }),
    monthlyLimitMicroUsd: bigint("monthly_limit_micro_usd", { mode: "number" }).notNull(),
    /** The share of the limit at which the owner is warned, 1 to 100. */
    warnAtPercent: integer("warn_at_percent").default(80).notNull(),
    onLimit: text("on_limit", { enum: BUDGET_ON_LIMIT }).default("pause").notNull(),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, {
      onDelete: "set null",
      onUpdate: "restrict",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("bot_budget_updated_by_user_id_idx").on(t.updatedByUserId),
    check("bot_budget_limit_check", sql`${t.monthlyLimitMicroUsd} > 0`),
    check("bot_budget_warn_check", sql`${t.warnAtPercent} between 1 and 100`),
    check("bot_budget_on_limit_check", sql`${t.onLimit} in ('pause', 'warn')`),
  ],
);

/** What a bot has spent in one month (`YYYY-MM`, UTC), added to by one atomic upsert after each run that reported a cost. */
export const botSpend = zetta.table(
  "bot_spend",
  {
    workspaceId: inWorkspace(),
    botId: uuid("bot_id")
      .notNull()
      .references(() => bot.id, { onDelete: "cascade", onUpdate: "restrict" }),
    period: text("period").notNull(),
    spentMicroUsd: bigint("spent_micro_usd", { mode: "number" }).default(0).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.botId, t.period] }),
    check("bot_spend_period_check", sql`${t.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check("bot_spend_spent_check", sql`${t.spentMicroUsd} >= 0`),
  ],
);
