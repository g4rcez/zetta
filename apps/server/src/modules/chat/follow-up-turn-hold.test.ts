// A task follow-up turn holds the writes that outside content would hold. Stand-in model. The turn input below is the one the task
// heartbeat passes (content, clientRequestId, notice) and `untrusted: true` is what `noticeTurn` in chat/service.ts adds.
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess, issueBackgroundActor } from "../identity/access";
import { createPlayground } from "../playground/service";
import { createTaskStore } from "../tasks/store";
import { createChatService, quietTurnInput } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const A = `futh-${uuidv7()}`;
const fence = (kind: string, args: object) =>
  `\`\`\`zetta:${kind}\n${JSON.stringify(args)}\n\`\`\``;
const SAVE = (title: string) =>
  fence("playground", {
    action: "create",
    title,
    language: "bash",
    visibility: "team",
    files: [{ path: "main.sh", content: "echo hello\n" }],
  });

suite("a task follow-up turn holds the writes that outside content would hold", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const lookup = async () => ({ isAdmin: false });
  const access = createIdentityAccess(
    {
      api: {
        async getSession({ headers }) {
          const id = headers.get("x-test-user");
          return id ? { user: { id } } : null;
        },
      },
    },
    lookup,
  );
  let script: string[] = [];
  const fakeRun = Object.assign(async () => ({ text: script.shift() ?? "done", stopped: false }), {
    stream: async function* () {
      yield script.shift() ?? "done";
    },
  });
  const playground = createPlayground(db);
  const chat = createChatService(db, {
    run: fakeRun as never,
    playground,
    tasks: createTaskStore(db),
  });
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

  /** One turn started with the given input; returns what the bot left behind. */
  const turn = async (name: string, reply: string, input: (key: string) => object) => {
    const b = (await call("POST", "/api/bots", { name })).json.bot as { id: string };
    await rows("update bot set onboarded = true, harness = 'claude-code' where id = $1", [b.id]);
    const conv = (await call("POST", "/api/conversations", { botId: b.id })).json.conversation
      .id as string;
    script = [reply, "Done."];
    const actor = (await issueBackgroundActor(lookup, A))!;
    const { follow } = await chat.startTurn(actor, conv, input(`follow-${uuidv7()}`) as never);
    for await (const _ of follow()) {
      /* drain */
    }
    const made = await rows(
      "select visibility from playground where owner_user_id = $1 and title = $2",
      [A, name],
    );
    const tasks = await rows("select 1 from task where owner_user_id = $1 and title = $2", [
      A,
      name,
    ]);
    const cards = await rows(
      "select kind from config_proposal where proposed_by_bot_id = $1 and status = 'pending'",
      [b.id],
    );
    return { made, tasks: tasks.length, cards: cards.map((c) => c.kind as string) };
  };
  const followUp = (key: string) =>
    quietTurnInput(
      "Following up: Build the report",
      key,
      "You took on a task and it is not finished. Continue it now.",
    );

  test("in a follow-up turn, a write that would be held after outside content waits for a card", async () => {
    const r = await turn("FollowUp", SAVE("FollowUp"), followUp);
    expect(r.made).toEqual([]);
    expect(r.cards).toContain("bot_action");
  });

  test("in a follow-up turn, a task still applies at once", async () => {
    const r = await turn(
      "FollowUpTask",
      fence("task", { action: "add", title: "FollowUpTask" }),
      followUp,
    );
    expect(r.tasks).toBe(1);
    expect(r.cards).toEqual([]);
  });

  test("control: a turn that carries no outside content applies the same write at once", async () => {
    const r = await turn("PlainTurn", SAVE("PlainTurn"), (key) => ({
      content: "Please save a script",
      clientRequestId: key,
    }));
    expect(r.made).toEqual([{ visibility: "team" }]);
    expect(r.cards).toEqual([]);
  });
});
