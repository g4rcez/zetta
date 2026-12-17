// A condition that says "nothing to do" when there is something means work that never happens, and nobody is told. For each unit,
// every kind of row it works on must make its condition true in that workspace, and in no other.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { uuidv7 } from "@zetta/core/uuid";
import { createDb, tenant } from "@zetta/db";

import { dropTestWorkspaces } from "../test-support/db-cleanup";
import { probe } from "./probe";
import { backgroundUnits, type Services } from "./units";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

type Row = [table: string, values: Record<string, unknown>];
const PAST = new Date(Date.now() - 40 * 86_400_000);
const SOON_PAST = new Date(Date.now() - 60 * 60_000);
const now = () => new Date();
const id = () => uuidv7();
const owner = `tick-${uuidv7().slice(-10)}`;

/** For each unit, the states of the database that give it work. Each state on its own must be seen. */
const WORK: Record<string, Record<string, () => Row[]>> = {
  agenda: {
    "a reminder is due": () => [
      [
        "agenda_item",
        {
          remind_at: SOON_PAST,
          reminded_at: null,
          status: "open",
          archived: false,
          kind: "reminder",
        },
      ],
    ],
    "a calendar sync is due": () => [["agenda_sync", { enabled: true, next_sync_at: SOON_PAST }]],
  },
  knowledge: {
    "a source is due": () => [["knowledge_source", { next_sync_at: SOON_PAST, status: "ready" }]],
  },
  memory: {
    "a page was never cut": () => [["memory_item", { status: "current" }]],
    "a chunk was never embedded": () => {
      const page = id();
      return [
        ["memory_item", { id: page, status: "current" }],
        ["memory_chunk", { page_id: page, embedding: null }],
      ];
    },
  },
  "memory:sources": {
    "a source was not looked at lately": () => {
      const page = id();
      return [
        ["memory_item", { id: page, status: "current" }],
        ["memory_source", { page_id: page, status: "current", kind: "task", checked_at: PAST }],
      ];
    },
  },
  "memory:jobs": {
    "a job waits": () => [["memory_job", { status: "pending", kind: "learn", source: "task" }]],
    "a task was just finished": () => [["task", { status: "done", updated_at: now() }]],
    "a goal loop was just finished": () => [["goal_loop", { status: "done", updated_at: now() }]],
  },
  "skills:review": {
    "a review is due": () => [["skill_review", { status: "pending", run_after: SOON_PAST }]],
  },
  "learning:outcomes": {
    "a reply waits to be judged": () => [
      ["reply_outcome", { message_id: id(), outcome: "pending", created_at: PAST }],
    ],
  },
  "learning:trial": {
    "a lesson is on trial": () => [["bot_lesson", { status: "trial", memory_item_id: id() }]],
  },
  "learning:batch": {
    "a learning bot has a chat that moved": () => [
      ["bot", { archived: false, auto_learn: "auto", harness: "claude-code", kind: "specialist" }],
      ["conversation", { kind: "chat", updated_at: now() }],
    ],
  },
  "learning:forget": {
    "a lesson that could be forgotten": () => [
      ["bot_lesson", { status: "kept", memory_item_id: id(), skill_id: null }],
    ],
  },
  "learning:tidy": {
    "somebody keeps knowledge": () => [["memory_item", { status: "current" }]],
  },
  "workflows:resume": {
    "a wait ran out": () => [
      ["workflow_run", { status: "waiting", pending_proposal_id: null, resume_at: SOON_PAST }],
    ],
    "the approval it waits for was decided": () => {
      const proposal = id();
      return [
        ["config_proposal", { id: proposal, status: "approved" }],
        ["workflow_run", { status: "waiting", pending_proposal_id: proposal }],
      ];
    },
  },
  "chat:summaries": {
    "a summary waits": () => [["conversation_summary", { status: "pending" }]],
  },
  rooms: {
    "a turn is queued": () => [["discussion_turn", { status: "queued" }]],
    "a turn is running": () => [["discussion_turn", { status: "running" }]],
  },
  "rooms:idle": {
    "an open room has gone quiet": () => [
      ["discussion", { status: "open", updated_at: SOON_PAST }],
    ],
  },
  inbound: {
    "a route is due": () => [
      ["inbound_route", { enabled: true, mailbox_id: null, next_poll_at: SOON_PAST }],
    ],
    "an event waits": () => [["inbound_event", { status: "pending" }]],
  },
  "mail:bot-addresses": {
    "this workspace has a mail provider and its key": () => [
      ["workspace_services", { mail_provider: "resend", mail_connection_id: id() }],
    ],
  },
  "phone:numbers": {
    "a number is under review": () => [
      ["phone_number", { status: "pending_review", country: "BR", e164: "+5511900000000" }],
    ],
    "a hold ran out": () => [
      [
        "phone_number",
        { status: "held", held_until: SOON_PAST, country: "BR", e164: "+5511900000001" },
      ],
    ],
  },
  loops: {
    "a loop runs": () => [["goal_loop", { status: "running", retry_at: null }]],
    "a loop's retry is due": () => [["goal_loop", { status: "running", retry_at: SOON_PAST }]],
  },
  "tasks:heartbeat": {
    "a followed task is due": () => [
      [
        "task",
        {
          follow_up: "auto",
          status: "in_progress",
          bot_id: id(),
          conversation_id: id(),
          next_check_at: SOON_PAST,
        },
      ],
    ],
  },
  "work:scan": {
    "a bot's task is in progress and not followed": () => [
      ["task", { assignee: "bot", bot_id: id(), status: "in_progress", follow_up: "off" }],
    ],
    "a person was asked for something": () => [
      ["task", { assignee: "person", assignee_user_id: "someone-else", status: "backlog" }],
    ],
  },
  "chat:queues": { "a message waits": () => [["chat_queue", { status: "pending" }]] },
  "chat:proposals": {
    "an approval ran out": () => [
      ["config_proposal", { status: "pending", expires_at: SOON_PAST }],
    ],
  },
  "audit:seal": {
    "events of a day that has closed are not sealed": () => [["audit_event", { created_at: PAST }]],
  },
  "apps:pending": {
    "a call waited too long for approval": () => [
      ["app_call", { status: "pending_approval", created_at: PAST }],
    ],
  },
  "computer:copies": {
    "a bot has code access": () => [
      ["bot", { archived: false, code_access: true, computer_mode: "off" }],
    ],
    "a bot uses a browser": () => [
      ["bot", { archived: false, code_access: false, computer_mode: "browser" }],
    ],
  },
  brief: {
    "somebody has a Chief": () => [
      ["bot", { archived: false, kind: "chief", visibility: "private" }],
    ],
    "somebody was given a Chief": () => [["chief_share", {}]],
  },
  "routines:triggers": {
    "a trigger is due": () => {
      const routine = id();
      return [
        ["routine", { id: routine, paused: false, archived: false }],
        [
          "routine_trigger",
          { routine_id: routine, status: "active", kind: "http", next_poll_at: SOON_PAST },
        ],
      ];
    },
    "an event waits for its check or its burst": () => {
      const trigger = id();
      return [
        ["routine_trigger", { id: trigger, status: "active", kind: "webhook" }],
        ["routine_trigger_event", { trigger_id: trigger, state: "waiting" }],
      ];
    },
  },
};

const units = backgroundUnits({} as Services);

suite("what each background unit takes for work", () => {
  const config = { DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never;
  const db = createDb(config);
  const login = createDb(config, { wall: "off" });
  const [A, B] = [uuidv7(), uuidv7()];
  type Client = { query: (sql: string, values?: unknown[]) => Promise<{ rows: any[] }> };
  let client: Client & { release: () => void };
  const touched = new Set<string>();

  /** Inserts a row of `table` in workspace A, filling every column the database insists on. References are not checked. */
  async function insert([table, values]: Row) {
    const { rows: columns } = await client.query(
      `select column_name as name, udt_name as type, is_nullable = 'NO' and column_default is null as needed
         from information_schema.columns where table_schema = 'zetta' and table_name = $1 and is_generated = 'NEVER'`,
      [table],
    );
    const row: Record<string, unknown> = {};
    for (const c of columns) {
      if (c.name === "workspace_id") row[c.name] = A;
      else if (c.name === "owner_user_id") row[c.name] = owner;
      else if (c.name in values) row[c.name] = values[c.name];
      else if (!c.needed) continue;
      else if (c.type === "uuid") row[c.name] = id();
      else if (c.type === "text") row[c.name] = `x-${uuidv7().slice(-10)}`;
      else if (c.type.startsWith("int")) row[c.name] = 1;
      else if (c.type === "bool") row[c.name] = false;
      else if (c.type === "timestamptz") row[c.name] = now();
      else if (c.type === "jsonb") row[c.name] = "{}";
      else if (c.type.startsWith("_")) row[c.name] = [];
      else if (c.type === "bytea") row[c.name] = Buffer.alloc(32);
    }
    for (const name of Object.keys(values))
      if (!(name in row)) throw new Error(`${table} has no column ${name}`);
    const names = Object.keys(row);
    await client.query(
      `insert into ${table} (${names.join(",")}) values (${names.map((_, i) => `$${i + 1}`).join(",")})`,
      names.map((n) => row[n]),
    );
    touched.add(table);
  }
  async function clear() {
    for (const table of touched)
      await client.query(`delete from ${table} where workspace_id = $1`, [A]);
    touched.clear();
  }
  const found = (workspaceId: string) =>
    tenant.run(workspaceId, async () => [...(await probe(db, units, new Date()))]);

  beforeAll(async () => {
    client = (await login.$client.connect()) as never;
    // Rows stand alone here: only the columns a condition reads matter.
    await client.query("set session_replication_role = replica");
    await client.query(
      "insert into workspace (id, slug, name) values ($1, $2, 'A'), ($3, $4, 'B')",
      [A, `tick-a-${owner}`, B, `tick-b-${owner}`],
    );
  });
  afterAll(async () => {
    await clear();
    await client.query("set session_replication_role = origin");
    client.release();
    await dropTestWorkspaces(login, [A, B]);
    await db.$client.end();
    await login.$client.end();
  });

  test("every unit with a condition has its states here", () => {
    expect(Object.keys(WORK).sort()).toEqual(
      units
        .filter((u) => u.work)
        .map((u) => u.name)
        .sort(),
    );
  });

  test("a workspace with nothing in it has work for no one", async () => {
    expect(await found(A)).toEqual([]);
  });

  for (const [unit, states] of Object.entries(WORK))
    for (const [state, rows] of Object.entries(states))
      test(`${unit}: ${state}`, async () => {
        try {
          for (const row of rows()) await insert(row);
          expect(await found(A)).toContain(unit);
          expect(await found(B)).not.toContain(unit);
        } finally {
          await clear();
        }
      });
});
