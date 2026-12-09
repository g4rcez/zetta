import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createMemoryJobs } from "./jobs";
import { createMemory } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`sbmj-a-${uuidv7()}`, `sbmj-b-${uuidv7()}`];
const [A, B] = ids as [string, string];

const SAVE =
  '```zetta:memory\n{"action":"write","slug":"billing-rule","title":"Billing rule","howto":"pay rule","tags":["rule"],"content":"Pay invoices from Settings > Billing."}\n```';

suite("a learning job writes the asker's memory only through a bot the asker owns", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const memory = createMemory(db);
  const q = (sql: string, params: unknown[] = []) => db.$client.query(sql, params);
  const turns: { botId: string }[] = [];
  const jobs = createMemoryJobs(db, {
    memory,
    lookup: async () => ({ isAdmin: false }),
    run: async (t) => {
      turns.push({ botId: t.bot.id });
      return { text: SAVE, stopped: false };
    },
  });

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values(
      ids.map((id) => ({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await db
      .insert(membership)
      .values(
        ids.map((userId) => ({ userId, status: "active" as const, joinedAt: now, updatedAt: now })),
      );
  });
  afterAll(async () => {
    await cleanupTestUsers(db, ids);
  });

  /** A finished task with a short chat, done with `botId`, in the chat of A. Runs three ticks so the job is queued and picked up. */
  const finishWork = async (botId: string) => {
    const chatId = (
      await q(
        "insert into conversation (owner_user_id, bot_id, title) values ($1, $2, 'Billing help') returning id",
        [A, botId],
      )
    ).rows[0].id as string;
    await q(
      "insert into message (conversation_id, owner_user_id, seq, role, content) values ($1, $2, 1, 'user', 'How do I pay this invoice?'), ($1, $2, 2, 'assistant', 'Pay it from Settings > Billing.')",
      [chatId, A],
    );
    await q(
      "insert into task (owner_user_id, title, status, bot_id, conversation_id) values ($1, 'Pay the invoice', 'done', $2, $3)",
      [A, botId, chatId],
    );
    const t0 = Date.now();
    await jobs.tick(new Date(t0));
    await jobs.tick(new Date(t0 + 3 * 60_000));
    await jobs.tick(new Date(t0 + 6 * 60_000));
    return chatId;
  };
  const newBot = async (owner: string, visibility: "private" | "team") =>
    (
      await q(
        "insert into bot (owner_user_id, kind, visibility, name, slug, harness, instructions) values ($1, 'specialist', $2, 'Helper', $3, 'claude-code', 'instructions') returning id",
        [owner, visibility, `helper-${uuidv7().slice(-8)}`],
      )
    ).rows[0].id as string;
  const memoryOf = async (owner: string) =>
    (await q("select slug, updated_by from memory_item where owner_user_id = $1", [owner])).rows;

  test("work finished with a bot someone else owns is skipped and writes nothing", async () => {
    const theirs = await newBot(B, "team");
    await finishWork(theirs);
    expect(turns.filter((t) => t.botId === theirs)).toEqual([]);
    expect(await memoryOf(A)).toEqual([]);
    const job = (await q("select status, result from memory_job where bot_id = $1", [theirs])).rows;
    expect(job).toEqual([{ status: "skipped", result: "BOT_NOT_OWNED" }]);
  });

  test("control: work finished with the asker's own bot is still learned", async () => {
    const mine = await newBot(A, "private");
    await finishWork(mine);
    expect(turns.filter((t) => t.botId === mine).length).toBe(1);
    expect((await memoryOf(A)).map((r: { slug: string }) => r.slug)).toEqual(["billing-rule"]);
  });
});
