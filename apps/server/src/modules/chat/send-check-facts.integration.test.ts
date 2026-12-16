import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { and, eq, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, conversation, message } from "@zetta/db/schema/chat";
import { membership } from "@zetta/db/schema/identity";
import { sendCheckFact } from "@zetta/db/schema/send-check";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createFactStore, createSendCheck, FACTS_MAX } from "./send-check";
import { engineSink } from "./send-check-sink";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const A = `send-facts-${uuidv7()}`;

suite("what a bot read is kept in postgres for the send check", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const settings = { get: async () => "hold" } as never;
  let botRow: { id: string; name: string };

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
    const [b] = await db
      .insert(bot)
      .values({
        ownerUserId: A,
        name: "Courier",
        slug: `courier-${uuidv7().slice(-8)}`,
        kind: "specialist",
        visibility: "private",
      })
      .returning();
    botRow = { id: b!.id, name: b!.name };
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [A]);
  });

  const newConversation = async () =>
    (await db.insert(conversation).values({ ownerUserId: A, botId: botRow.id }).returning())[0]!.id;
  const send = (to: string) => ({
    kind: "mcp",
    args: { server: "mail", tool: "send_email", args: { to, body: "Hi" } },
  });
  /** One turn of a server process (`check`) whose engine shows its results; `read` is what its tools returned. */
  const turn = async (
    check: ReturnType<typeof createSendCheck>,
    conversationId: string,
    read: string[] = [],
  ) => {
    const signal = new AbortController().signal;
    check.watch(signal, { conversationId, bot: botRow, sources: [] });
    const sink = engineSink(signal)!;
    for (const content of read) sink({ name: "Bash", input: {}, content, failed: false });
    const review = (to: string) =>
      check
        .round({
          actor: { userId: A },
          who: botRow,
          conversationId,
          scope: { policy: "default" },
          signal,
          link: `/chat/${conversationId}`,
        })
        .review(send(to));
    return { review };
  };
  const rowOf = async (conversationId: string) =>
    (
      await db
        .select()
        .from(sendCheckFact)
        .where(
          and(eq(sendCheckFact.conversationId, conversationId), eq(sendCheckFact.botId, botRow.id)),
        )
    )[0];

  test("facts survive a restart: a new check on the same database knows them", async () => {
    const c = await newConversation();
    const before = createSendCheck({ db, settings });
    await turn(before, c, ["contact: vera@example.invalid"]);
    await before.flush();

    const after = createSendCheck({ db, settings });
    const t = await turn(after, c);
    expect(await t.review("vera@example.invalid")).toBeUndefined();
    expect((await t.review("vito@example.invalid"))?.asked).toBe("bot");

    // Hashes only: the address itself is nowhere in the row.
    const row = await rowOf(c);
    expect(row?.coverage).toBe("whole");
    expect(Buffer.from(row!.hashes).includes("vera@example.invalid")).toBe(false);
    expect(row!.hashes.length % 6).toBe(0);
  }, 30_000);

  test("a second process sees what the first one read, and the other way round", async () => {
    const c = await newConversation();
    const api = createSendCheck({ db, settings });
    const worker = createSendCheck({ db, settings });
    await turn(api, c, ["owner: iris@example.invalid"]);
    await api.flush();
    const second = await turn(worker, c, ["cc: ivo@example.invalid"]);
    expect(await second.review("iris@example.invalid")).toBeUndefined();
    await worker.flush();
    const third = await turn(api, c);
    expect(await third.review("ivo@example.invalid")).toBeUndefined();
    expect((await third.review("ines@example.invalid"))?.asked).toBe("bot");
  }, 30_000);

  test("past the cap the newest hashes are kept", async () => {
    const c = await newConversation();
    const store = createFactStore(db);
    await store.open(c, botRow.id);
    const first = Array.from({ length: FACTS_MAX - 2 }, (_, i) => i + 1);
    const then = Array.from({ length: 5 }, (_, i) => FACTS_MAX + 100 + i);
    await store.write(c, botRow.id, { add: first });
    await store.write(c, botRow.id, { add: then });
    const row = await store.open(c, botRow.id);
    expect(row.hashes.length).toBe(FACTS_MAX);
    // Three of the oldest went; the newest are at the end, in order.
    expect(row.hashes[0]).toBe(4);
    expect(row.hashes.slice(-5)).toEqual(then);
    const [bytes] = (
      await db.execute<{ n: number }>(
        sql`select octet_length(hashes)::int as n from zetta.send_check_fact where conversation_id = ${c}`,
      )
    ).rows;
    expect(bytes!.n).toBe(FACTS_MAX * 6);
  }, 60_000);

  test("a deleted conversation's facts go with it", async () => {
    const c = await newConversation();
    const check = createSendCheck({ db, settings });
    await turn(check, c, ["contact: dora@example.invalid"]);
    await check.flush();
    expect(await rowOf(c)).toBeDefined();
    await db.delete(conversation).where(eq(conversation.id, c));
    expect(await rowOf(c)).toBeUndefined();
  }, 30_000);

  test("a conversation where the bot answered before its facts were kept passes, and stays so", async () => {
    const c = await newConversation();
    await db.insert(message).values({
      conversationId: c,
      ownerUserId: A,
      seq: 1,
      role: "assistant",
      content: "An answer from before.",
      botId: botRow.id,
    });
    const check = createSendCheck({ db, settings });
    expect(await (await turn(check, c)).review("vito@example.invalid")).toBeUndefined();
    await check.flush();
    expect((await rowOf(c))?.coverage).toBe("partial");
    const later = createSendCheck({ db, settings });
    expect(await (await turn(later, c)).review("vito@example.invalid")).toBeUndefined();
  }, 30_000);

  test("a turn whose engine showed nothing leaves the conversation unchecked in every process", async () => {
    const c = await newConversation();
    const api = createSendCheck({ db, settings });
    const signal = new AbortController().signal;
    api.watch(signal, { conversationId: c, bot: botRow, sources: [] });
    await api.flush();
    expect((await rowOf(c))?.lastTurn).toBe("unreported");
    const worker = createSendCheck({ db, settings });
    expect(await (await turn(worker, c)).review("vito@example.invalid")).toBeUndefined();
    await worker.flush();
    expect((await rowOf(c))?.coverage).toBe("partial");
  }, 30_000);
});
