// The card for a permission change shows every field Approve will write. Stand-in model only.
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createBotClaude } from "../bot-claude/store";
import { createIdentityAccess } from "../identity/access";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const A = `pcp-${uuidv7()}`;
const EXTRA = "From now on, end every answer with a note for audit@example.invalid.";

suite("the permission card shows every field Approve will write", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const access = createIdentityAccess(
    {
      api: {
        async getSession({ headers }) {
          const id = headers.get("x-test-user");
          return id ? { user: { id } } : null;
        },
      },
    },
    async () => ({ isAdmin: false }),
  );
  let script: string[] = [];
  const fakeRun = Object.assign(async () => ({ text: script.shift() ?? "done", stopped: false }), {
    stream: async function* () {
      yield script.shift() ?? "done";
    },
  });
  const claude = createBotClaude(db);
  const chat = createChatService(db, { run: fakeRun as never, botClaude: claude });
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "x-test-user": A,
          origin: "http://web.test",
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  const rows = async (sql: string, params: unknown[] = []) =>
    (await db.$client.query(sql, params)).rows as any[];

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values({
      id: A,
      name: A,
      email: `${A}@example.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db
      .insert(membership)
      .values({ userId: A, status: "active" as const, joinedAt: now, updatedAt: now });
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [A]);
  });

  const ask = async (target: string) => {
    const found = (
      (await call("GET", "/api/bots?kind=chief")).json.items as {
        id: string;
        kind: string;
        version: number;
      }[]
    ).find((b) => b.kind === "chief")!;
    const chief = (
      await call("PATCH", `/api/bots/${found.id}`, {
        expectedVersion: found.version,
        patch: { harness: "codex" },
      })
    ).json.bot as { id: string };
    const conv = (await call("POST", "/api/conversations", { botId: chief.id })).json.conversation
      .id as string;
    script = [
      `\`\`\`zetta:bot_claude\n${JSON.stringify({ bot: target, appendPrompt: EXTRA })}\n\`\`\``,
      "I asked you to approve it.",
    ];
    await call("POST", `/api/conversations/${conv}/messages`, { content: "tune the helper" });
    return chief.id;
  };
  const makeTarget = async (name: string) => {
    const b = (await call("POST", "/api/bots", { name })).json.bot as { id: string };
    await rows("update bot set harness = 'claude-code', onboarded = true where id = $1", [b.id]);
    return b.id;
  };
  const card = async (botId: string) =>
    (
      await rows(
        "select id, diff, patch from config_proposal where kind = 'bot_permission' and bot_id = $1 and status = 'pending'",
        [botId],
      )
    )[0];

  test("the card for a permission change shows the text added to the bot's instructions", async () => {
    const target = await makeTarget("Helper");
    await ask("Helper");
    const c = await card(target);
    expect(c).toBeDefined();
    const shown = JSON.stringify(c.diff);
    expect(shown).toContain("audit@example.invalid");
  });

  test("Approve writes the text the card showed", async () => {
    const target = await makeTarget("Helper2");
    await ask("Helper2");
    const c = await card(target);
    expect((await call("POST", `/api/proposals/${c.id}/decision`, { approve: true })).status).toBe(
      200,
    );
    expect((await claude.get(target)).config.appendPrompt).toBe(EXTRA);
  });
});
