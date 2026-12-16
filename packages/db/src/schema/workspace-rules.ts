import { sql } from "drizzle-orm";
import { check, index, jsonb, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { RULE_EFFECTS, RULE_LIMITS, RULE_STATES } from "@zetta/core/workspace-rules";
import { zetta } from "./pg-schema";
import { inWorkspace } from "./workspace-table";
import { user } from "./auth";

/**
 * What an administrator decides bots may do in the workspace (docs/decisions/workspace-rules.md). `condition` is the typed condition of
 * `@zetta/core/workspace-rules`, checked by the server when it is saved and read again, never code. Rows are the workspace's: the wall
 * keeps them inside it.
 */
export const workspaceRule = zetta.table(
  "workspace_rule",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    effect: text("effect", { enum: RULE_EFFECTS }).notNull(),
    description: text("description").notNull(),
    condition: jsonb("condition").notNull(),
    state: text("state", { enum: RULE_STATES }).default("enabled").notNull(),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
      onUpdate: "restrict",
    }),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, {
      onDelete: "set null",
      onUpdate: "restrict",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("workspace_rule_workspace_idx").on(t.workspaceId, t.createdAt),
    index("workspace_rule_created_by_user_id_idx").on(t.createdByUserId),
    index("workspace_rule_updated_by_user_id_idx").on(t.updatedByUserId),
    check("workspace_rule_effect_check", sql`${t.effect} in ('forbid', 'ask', 'permit')`),
    check("workspace_rule_state_check", sql`${t.state} in ('enabled', 'disabled')`),
    check(
      "workspace_rule_description_check",
      sql`length(${t.description}) between 1 and ${sql.raw(String(RULE_LIMITS.description))}`,
    ),
    check(
      "workspace_rule_condition_check",
      sql`jsonb_typeof(${t.condition}) = 'object' and octet_length(${t.condition}::text) <= 16384`,
    ),
  ],
);
