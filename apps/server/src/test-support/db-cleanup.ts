import type { Database } from "@zetta/db";

/**
 * Runs the statements of a cleanup as the login, not as the app's role (packages/db/src/index.ts): the wall between workspaces would hide
 * the rows a test made in another workspace than the one the cleanup runs for. One transaction: `set local role none` ends with it, so
 * the connection goes back to the pool as the app's role. Test databases only, where the login is a superuser.
 */
type Query = (
  sql: string,
  values?: unknown[],
) => Promise<{ rowCount: number | null; rows: Record<string, unknown>[] }>;

async function asLogin(db: Database, work: (query: Query) => Promise<void>) {
  const client = await db.$client.connect();
  try {
    await client.query("begin");
    await client.query("set local role none");
    await work((sql, values) => client.query(sql, values));
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Empties the company chart: seats that nobody reports to first (a seat cannot be deleted while another one reports to it), then the chart.
 * A chart left behind would add its text to the prompt of every later test, so a test that draws one calls this when it is done.
 */
export async function resetOrgChart(db: Database) {
  await asLogin(db, async (query) => {
    for (let i = 0; i < 20; i++) {
      const r = await query(
        "delete from org_position p where not exists (select 1 from org_position c where c.parent_id = p.id)",
      );
      if (!r.rowCount) break;
    }
    await query("delete from org_chart");
  });
}

/** The foreign key codes: a row still points at what is being deleted. */
const REFERENCED = ["23001", "23503"];

/**
 * Deletes everything owned by the given synthetic test users, in foreign-key-safe order. Test databases only. A turn answers before its
 * last rows are written (the audit trail, what the bot learned), so a cleanup right after it can find a row that was not there a moment
 * ago: the whole cleanup is one transaction, and it is done again.
 */
export async function cleanupTestUsers(db: Database, ids: string[]) {
  for (let attempt = 1; ; attempt++)
    try {
      return await asLogin(db, (query) => cleanup(query, ids));
    } catch (error) {
      if (attempt === 5 || !REFERENCED.includes((error as { code?: string }).code ?? ""))
        throw error;
      await Bun.sleep(attempt * 50);
    }
}

async function cleanup(query: Query, ids: string[]) {
  const q = (sql: string) => query(sql, [ids]);
  await q("delete from drive_share where user_id = any($1)");
  await q(
    "delete from memory_suggestion where author_user_id = any($1) or page_owner_user_id = any($1)",
  );
  // The company chart: a seat held by a test user or bot, or linked to a test team, goes back to open.
  await q(
    "update org_position set seat = 'open', user_id = null, bot_id = null where user_id = any($1) or bot_id in (select id from bot where owner_user_id = any($1))",
  );
  await q(
    "update org_position set team_id = null where team_id in (select id from team where owner_user_id = any($1))",
  );
  await q("update org_chart set updated_by_user_id = null where updated_by_user_id = any($1)");
  // Members, and the project links of tasks and rooms, go with the project (cascade / set null).
  await q("delete from project where owner_user_id = any($1)");
  for (const t of [
    "item_use",
    "reply_outcome",
    "learning_finding",
    "bot_lesson",
    "learning_run",
    "learning_policy",
    "memory_job",
    "memory_source",
    "memory_revision",
    "memory_item",
    "knowledge_doc",
    "knowledge_source",
    "audit_event",
    "voice_call",
    "phone_number",
    "reaction",
    "attachment",
    "delegation",
    "routine_trigger_event",
    "routine_run",
    "routine_trigger",
    "workflow_run",
    "snapshot",
    "config_proposal",
    "hook",
    "decision_config",
    "bot_connection",
    "connection_user_key",
    "browser_profile",
    "computer_vm",
    "source",
    // A portal shows a review, and a file a review points at cannot go before the review (versions and notes go with it).
    "portal",
    "review",
    // A file in the drive holds its artifact (the shares and the folders under a node go with it).
    "drive_node",
    "artifact",
  ])
    await q(`delete from ${t} where owner_user_id = any($1)`);
  await q("delete from routine where owner_user_id = any($1)");
  await q(
    "delete from workflow_version where workflow_id in (select id from workflow where owner_user_id = any($1))",
  );
  await q("delete from workflow where owner_user_id = any($1)");
  await q(
    "delete from discussion_member where discussion_id in (select id from discussion where owner_user_id = any($1))",
  );
  for (const t of [
    "turn_step",
    "discussion_turn",
    "discussion",
    "inbound_event",
    "inbound_thread",
    "inbound_route",
    "bot_peer",
  ])
    await q(`delete from ${t} where owner_user_id = any($1)`);
  // A mailbox goes after what points at it: its stored mail and the routes above.
  await q(
    "delete from mailbox_message where mailbox_id in (select id from mailbox where owner_user_id = any($1))",
  );
  await q("delete from mailbox where owner_user_id = any($1)");
  for (const t of [
    "task",
    "agenda_item",
    "agenda_sync",
    "attention_item",
    "goal_loop",
    "message",
    "conversation",
  ])
    await q(`delete from ${t} where owner_user_id = any($1)`);
  await q(
    "delete from bot_claude_asset where bot_id in (select id from bot where owner_user_id = any($1))",
  );
  await q(
    "delete from bot_claude_config where bot_id in (select id from bot where owner_user_id = any($1))",
  );
  await q(
    "delete from bot_revision where bot_id in (select id from bot where owner_user_id = any($1))",
  );
  await q(
    "delete from team_person where user_id = any($1) or team_id in (select id from team where owner_user_id = any($1))",
  );
  await q(
    "delete from team_member where team_id in (select id from team where owner_user_id = any($1))",
  );
  await q("delete from team where owner_user_id = any($1)");
  await q("delete from team_role where owner_user_id = any($1)");
  await q(
    "delete from skill_revision where skill_id in (select id from skill where owner_user_id = any($1)) or saved_by_user_id = any($1)",
  );
  await q(
    "delete from skill_use where bot_id in (select id from bot where owner_user_id = any($1)) or skill_id in (select id from skill where owner_user_id = any($1))",
  );
  await q(
    "delete from bot_skill where bot_id in (select id from bot where owner_user_id = any($1)) or skill_id in (select id from skill where owner_user_id = any($1))",
  );
  // Apps: the calls, then the grants, then the versions the apps point to, then the apps (a team app may hold calls by another test user).
  const apps = "select id from app where owner_user_id = any($1)";
  await q(`delete from app_record where user_id = any($1) or app_id in (${apps})`);
  await q(`delete from app_call where actor_user_id = any($1) or app_id in (${apps})`);
  await q(
    `delete from bot_app where bot_id in (select id from bot where owner_user_id = any($1)) or app_id in (${apps})`,
  );
  await q("update app set active_version_id = null where owner_user_id = any($1)");
  await q(`delete from app_version where app_id in (${apps}) or published_by_user_id = any($1)`);
  await q("delete from app where owner_user_id = any($1)");
  // A team playground may hold runs by another test user, so runs go by playground or actor.
  const mine = "select id from playground where owner_user_id = any($1)";
  const runs = `select id from playground_run where actor_user_id = any($1) or playground_id in (${mine})`;
  await q(`delete from playground_run_output where run_id in (${runs})`);
  await q(`delete from playground_run where id in (${runs})`);
  await q(`delete from playground_file where playground_id in (${mine})`);
  await q("delete from playground where owner_user_id = any($1)");
  await q("delete from task where assignee_user_id = any($1)");
  await q("delete from approval_rule where owner_user_id = any($1)");
  await q("delete from skill_review where owner_user_id = any($1)");
  await q("delete from bot where owner_user_id = any($1)");
  await q(
    "delete from skill_file where skill_id in (select id from skill where owner_user_id = any($1))",
  );
  await q("delete from skill where owner_user_id = any($1)");
  // After the bots: a bot may point to a style that another test user owns.
  await q("delete from output_style where owner_user_id = any($1)");
  await q("delete from folder where owner_user_id = any($1)");
  await q("delete from connection where owner_user_id = any($1)");
  // The workspace side of a person: a Chief someone shared with them or that they shared, the extras of their invitations, their place.
  await q("delete from chief_share where user_id = any($1) or granted_by_user_id = any($1)");
  await q("delete from bot_share where user_id = any($1) or granted_by_user_id = any($1)");
  // Boards: what a person shared or was given, a file they dropped on someone else's board, then their own boards (their nodes, wires and files go with them).
  await q("delete from canvas_share where user_id = any($1) or granted_by_user_id = any($1)");
  await q("delete from canvas_asset where owner_user_id = any($1)");
  await q("delete from canvas where owner_user_id = any($1)");
  await q(
    "delete from invitation_grant where invitation_id in (select id from invitation where issued_by_user_id = any($1) or intended_user_id = any($1) or consumed_by_user_id = any($1))",
  );
  await q("delete from workspace_member where user_id = any($1)");
  await q("delete from membership where user_id = any($1)");
  await q('delete from "user" where id = any($1)');
}

/**
 * Removes workspaces a test made, with every row in them: the foreign keys are not checked while it runs, so no order is needed. Never the
 * first workspace, which every database has and other tests' rows are in. Test databases only.
 */
export async function dropTestWorkspaces(db: Database, ids: string[]) {
  await asLogin(db, async (query) => {
    const first = await query("select id from workspace order by created_at, id limit 1");
    const keep = first.rows[0]?.id;
    const drop = ids.filter((id) => id !== keep);
    if (!drop.length) return;
    await query("set local session_replication_role = replica");
    const tables = await query(
      "select table_name as name from information_schema.columns where table_schema = 'zetta' and column_name = 'workspace_id'",
    );
    for (const { name } of tables.rows)
      await query(`delete from zetta."${String(name)}" where workspace_id = any($1)`, [drop]);
    await query("delete from workspace where id = any($1)", [drop]);
  });
}
