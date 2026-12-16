import { describe, expect, test } from "bun:test";
import { getTableConfig, PgDialect, type PgTable } from "drizzle-orm/pg-core";
import { approvalRule, routineTriggerEvent } from "./features";
import { workspaceRule } from "./workspace-rules";

// Offline contract of the tables added in December 2026: every foreign key is indexed (see the `fk-indexes` migration), and a rule with
// no bot is only allowed for the `own_account` kind. Reads the table definitions; it does not run PostgreSQL.
const dialect = new PgDialect();
const indexes = (table: PgTable) =>
  Object.fromEntries(
    getTableConfig(table).indexes.map(({ config }) => [
      config.name,
      config.columns.map((c) => ("name" in c ? c.name : String(c))),
    ]),
  );
const checks = (table: PgTable) =>
  Object.fromEntries(
    getTableConfig(table).checks.map(({ name, value }) => [
      name,
      dialect.sqlToQuery(value).sql.replace(/\s+/g, " ").trim(),
    ]),
  );

describe("new tables are guarded", () => {
  test("a routine trigger event can be found by the run it started", () => {
    expect(indexes(routineTriggerEvent).routine_trigger_event_run_id_idx).toEqual(["run_id"]);
  });

  test("a workspace rule can be found by the people who wrote and changed it", () => {
    const found = indexes(workspaceRule);
    expect(found.workspace_rule_created_by_user_id_idx).toEqual(["created_by_user_id"]);
    expect(found.workspace_rule_updated_by_user_id_idx).toEqual(["updated_by_user_id"]);
  });

  test("an approval rule with no bot is only an own_account rule", () => {
    expect(checks(approvalRule).approval_rule_bot_check).toBe(
      `"zetta"."approval_rule"."bot_id" is not null or "zetta"."approval_rule"."kind" = 'own_account'`,
    );
  });
});
