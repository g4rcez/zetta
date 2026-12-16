// The workspace rules for Claude Code's own tools against a real database: the endpoint as the app serves it, the audit row that names
// the rule, a rule added while the server runs, and what the chat service says started each turn.
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";

import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess } from "../identity/access";
import { createChatService } from "../chat/service";
import { createEngineRunGuard } from "./engine-hook";
import { runStarterOf } from "./run-guard";
import { createWorkspaceRules } from "./store";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite =
  url && (url.endsWith("/zetta_test") || process.env.ZETTA_TEST_DB === "embedded")
    ? describe
    : describe.skip;
const tag = uuidv7().slice(-8);
const ADMIN = `hook-admin-${tag}`;
const USER = `hook-member-${tag}`;

suite("the engine hook against a real database", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const rules = createWorkspaceRules(db);
  const guard = createEngineRunGuard(db, rules.gate, () => "http://localhost/api/run-tools/rules");
  const access = createIdentityAccess(
    {
      api: {
        async getSession({ headers }) {
          const id = headers.get("x-test-user");
          return id ? { user: { id } } : null;
        },
      },
    },
    async (id) => ({ isAdmin: id === ADMIN }),
  );
  const starters: string[] = [];
  const chat = createChatService(db, {
    run: Object.assign(async () => ({ text: "done", stopped: false }), {
      stream: async function* (t: { signal?: AbortSignal }) {
        starters.push(runStarterOf(t.signal));
        yield "done";
      },
    }) as never,
    workspaceRules: rules.gate,
  });
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const admin = () => access.requireActive(new Headers({ "x-test-user": ADMIN }));
  const person = () => access.requireActive(new Headers({ "x-test-user": USER }));
  const call = async (path: string, body: unknown) => {
    const r = await app.handle(
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: {
          "x-test-user": USER,
          origin: "http://web.test",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
    return (await r.json()) as any;
  };
  const hook = async (token: string, command: string) => {
    const r = await app.handle(
      new Request("http://localhost/api/run-tools/rules", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ tool: "Bash", input: { command }, paths: [] }),
      }),
    );
    return { status: r.status, json: (await r.json()) as any };
  };
  const clear = () => db.$client.query("delete from workspace_rule").then(() => rules.invalidate());

  beforeAll(async () => {
    const now = new Date();
    for (const id of [ADMIN, USER]) {
      await db.insert(user).values({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      });
      await db
        .insert(membership)
        .values({ userId: id, status: "active" as const, joinedAt: now, updatedAt: now });
    }
    await clear();
  });
  afterAll(async () => {
    await clear();
    await db.$client.query("delete from audit_event where owner_user_id = any($1)", [
      [ADMIN, USER],
    ]);
    await cleanupTestUsers(db, [ADMIN, USER]);
  });

  test("a rule made in Studio refuses the call and the audit row names it", async () => {
    const bot = (await call("/api/bots", { name: "Hooked" })).bot as { id: string };
    const run = {
      botId: bot.id,
      userId: USER,
      startedBy: "person" as const,
      computer: false,
    };
    expect(await guard(run)).toBeUndefined();
    const made = await rules.create(await admin(), {
      effect: "forbid",
      description: "No removing files",
      condition: { fact: "command", op: "equals", value: "rm" },
    });
    const opened = (await guard(run))!;
    expect((await hook(opened.token, "ls")).json).toEqual({ decision: "allow" });
    const refused = await hook(opened.token, "rm -rf build");
    expect(refused.json).toMatchObject({ decision: "deny" });
    expect(refused.json.reason).toContain("No removing files");
    const rows = await db.$client.query(
      "select outcome, rule_id, rule_description, detail, bot_id from audit_event where kind = 'workspace_rule' and owner_user_id = $1",
      [USER],
    );
    expect(rows.rows).toEqual([
      {
        outcome: "denied",
        rule_id: made.id,
        rule_description: "No removing files",
        detail: "engine:bash",
        bot_id: bot.id,
      },
    ]);
    opened.revoke();
    expect((await hook(opened.token, "ls")).status).toBe(401);
    await clear();
  });

  test("a turn tells the harness what started it", async () => {
    const bot = (await call("/api/bots", { name: "Starter" })).bot as { id: string };
    await db.$client.query("update bot set onboarded = true where id = $1", [bot.id]);
    const conv = (await call("/api/conversations", { botId: bot.id })).conversation.id as string;
    const turn = async (content: string, extra: Record<string, unknown> = {}) => {
      const { follow } = await chat.startTurn(await person(), conv, { content, ...extra } as never);
      for await (const _ of follow()) {
        /* drain */
      }
    };
    await turn("hello");
    await turn("weekly", { history: "previous_turn", startedFrom: "routine" });
    expect(starters).toEqual(["person", "routine"]);
  });
});
