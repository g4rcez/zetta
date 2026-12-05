import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { goalLoop, message } from "@zetta/db/schema/chat";
import { configProposal, delegation, messagePin } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { createFeaturesService } from "../features/service";
import { createIdentityAccess } from "../identity/access";
import { createLoopStore } from "./loops";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const A = `pages-${uuidv7()}`;

type Row = {
  id: string;
  seq: number;
  content: string;
  replyCount: number;
  seenBy?: string[];
  reactions: { emoji: string; count: number; mine: boolean }[];
  pollVotes?: Record<string, { count: number; mine: boolean }>;
  hasMore?: boolean;
};
type Page = { items: Row[]; nextCursor: string | null };

suite("pages of a chat against postgres", () => {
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
  const chat = createChatService(
    db,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { loops: createLoopStore(db) },
  );
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    features: { access, features: createFeaturesService(db) },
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
  const get = (path: string) =>
    app.handle(new Request(`http://localhost${path}`, { headers: { "x-test-user": A } }));
  const newChat = async (name: string) => {
    const bot = (await call("POST", "/api/bots", { name })).json.bot.id as string;
    const c = (await call("POST", "/api/conversations", { botId: bot })).json.conversation
      .id as string;
    return { bot, c };
  };
  type Line = {
    role?: "user" | "assistant";
    parentMessageId?: string;
    meta?: unknown;
    content?: string;
  };
  /** Rows written straight to the table, numbered from `from`. */
  const seed = async (c: string, bot: string, from: number, lines: Line[]) => {
    const ids = lines.map(() => uuidv7());
    await db.insert(message).values(
      lines.map((line, i) => ({
        id: ids[i]!,
        conversationId: c,
        ownerUserId: A,
        seq: from + i,
        role: line.role ?? "user",
        content: line.content ?? `line ${from + i}`,
        ...(line.role === "assistant" ? { botId: bot } : {}),
        ...(line.parentMessageId ? { parentMessageId: line.parentMessageId } : {}),
        ...(line.meta ? { meta: line.meta } : {}),
      })),
    );
    return ids;
  };
  const page = async (c: string, query = "") => {
    const r = await call("GET", `/api/conversations/${c}/messages${query}`);
    expect(r.status).toBe(200);
    return r.json as Page;
  };
  const seqs = (rows: Row[]) => rows.map((m) => m.seq);
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);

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
      .values({ userId: A, status: "active", joinedAt: now, updatedAt: now });
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [A]);
  });

  test("250 messages are walked from the newest back with no gap and no repeat", async () => {
    const { bot, c } = await newChat("Long talker");
    await seed(
      c,
      bot,
      1,
      range(1, 250).map(() => ({})),
    );
    const first = await page(c);
    // Oldest first inside the page, and the cursor goes back in time.
    expect(seqs(first.items)).toEqual(range(201, 250));
    let all = first.items;
    let cursor = first.nextCursor;
    while (cursor) {
      const next = await page(c, `?cursor=${cursor}`);
      all = [...next.items, ...all];
      cursor = next.nextCursor;
    }
    expect(seqs(all)).toEqual(range(1, 250));
    expect(all.some((m) => "hasMore" in m)).toBe(false);
    expect((await call("GET", `/api/conversations/${c}/messages?limit=101`)).status).toBe(400);
    expect((await call("GET", `/api/conversations/${c}/messages?cursor=nonsense`)).status).toBe(
      400,
    );
    expect((await page(c, "?limit=100")).items).toHaveLength(100);
  });

  test("messages that arrive between two pages move the newest one only: the older cursor holds", async () => {
    const { bot, c } = await newChat("Busy talker");
    await seed(
      c,
      bot,
      1,
      range(1, 30).map(() => ({})),
    );
    const first = await page(c, "?limit=10");
    await seed(c, bot, 31, [{}, {}, {}]);
    const older = await page(c, `?limit=10&cursor=${first.nextCursor}`);
    expect(seqs(older.items)).toEqual(range(11, 20));
    expect(seqs([...older.items, ...first.items])).toEqual(range(11, 30));
    // Read again from the top, as a live refetch does: both pages follow the new head and still meet.
    const head = await page(c, "?limit=10");
    const next = await page(c, `?limit=10&cursor=${head.nextCursor}`);
    expect(seqs([...next.items, ...head.items])).toEqual(range(14, 33));
  });

  test("the page around an old message starts a few messages before it", async () => {
    const { bot, c } = await newChat("Quoted talker");
    const ids = await seed(
      c,
      bot,
      1,
      range(1, 250).map(() => ({})),
    );
    const around = await page(c, `?around=${ids[99]}`);
    expect(seqs(around.items)).toEqual(range(75, 124));
    expect(seqs((await page(c, `?cursor=${around.nextCursor}`)).items)).toEqual(range(25, 74));
    // At the start of the chat there is nothing older.
    const start = await page(c, `?around=${ids[4]}&limit=100`);
    expect(seqs(start.items)).toEqual(range(1, 100));
    expect(start.nextCursor).toBeNull();
  });

  test("a row reads the same on any page: replies, read marks, reactions and poll votes", async () => {
    const { bot, c } = await newChat("Same talker");
    const [asked] = await seed(c, bot, 1, [{ content: "asked" }]);
    const [, unread] = await seed(c, bot, 2, [
      { role: "assistant", content: "answered" },
      { content: "not answered in the main line" },
    ]);
    await seed(c, bot, 4, [
      { content: "in the thread", parentMessageId: asked! },
      { role: "assistant", content: "thread answer", parentMessageId: asked! },
    ]);
    const [poll] = await seed(c, bot, 6, [
      {
        role: "assistant",
        content: "Lunch?",
        meta: {
          poll: {
            question: "Lunch?",
            options: [
              { id: "a", label: "Pizza" },
              { id: "b", label: "Sushi" },
            ],
            mode: "single",
          },
        },
      },
    ]);
    await call("POST", `/api/messages/${asked}/reactions`, { emoji: "🎉" });
    expect(
      (
        await call("PUT", `/api/conversations/${c}/messages/${poll}/poll/vote`, {
          options: ["a"],
        })
      ).status,
    ).toBe(200);

    // One row a page gives the same rows as one page with everything.
    const rows = await expectPage<Row>(get, `/api/conversations/${c}/messages`, "before");
    expect(seqs(rows)).toEqual(range(1, 6));
    // The first message is on the oldest page: its thread, its read mark and the vote still show with a newer page between.
    const newest = await page(c, "?limit=5");
    const oldest = await page(c, `?limit=5&cursor=${newest.nextCursor}`);
    expect(oldest.items).toHaveLength(1);
    expect(oldest.items[0]).toMatchObject({
      id: asked,
      replyCount: 2,
      seenBy: [bot],
      reactions: [{ emoji: "🎉", count: 1, mine: true }],
    });
    expect(newest.items.find((m) => m.id === poll)?.pollVotes?.a).toMatchObject({ mine: true });
    // The bot answered after the second message of the main line: the poll came after it.
    expect(rows.find((m) => m.id === unread)?.seenBy).toEqual([bot]);

    // An edit of a message of an older page answers it with the same marks as the list.
    const edited = await call("PATCH", `/api/conversations/${c}/messages/${asked}`, {
      content: "asked again",
    });
    expect(edited.status).toBe(200);
    expect(edited.json.message).toMatchObject({
      content: "asked again",
      replyCount: 2,
      seenBy: [bot],
    });
  });

  test("loops, delegations, pins and pending proposals answer pages", async () => {
    const { bot, c } = await newChat("Side talker");
    const [first] = await seed(c, bot, 1, [{}]);
    for (const goal of ["one", "two", "three"])
      await db.insert(goalLoop).values({
        ownerUserId: A,
        conversationId: c,
        botId: bot,
        goal,
        doneWhen: "never",
        status: "done",
      });
    const loops = await expectPage<{ goal: string }>(get, `/api/conversations/${c}/loops`);
    expect(loops.map((l) => l.goal)).toEqual(["three", "two", "one"]);

    for (const reasonCode of ["one", "two"])
      await db.insert(delegation).values({
        ownerUserId: A,
        conversationId: c,
        parentMessageId: first!,
        botId: bot,
        status: "succeeded",
        reasonCode,
      });
    const delegations = await expectPage<{ reasonCode: string }>(
      get,
      `/api/conversations/${c}/delegations`,
    );
    expect(delegations.map((d) => d.reasonCode)).toEqual(["one", "two"]);

    // 50 pins, the most a chat holds: the write answers them all as one page.
    const many = await seed(
      c,
      bot,
      2,
      range(1, 50).map(() => ({})),
    );
    await db
      .insert(messagePin)
      .values(
        many.slice(1).map((messageId) => ({ conversationId: c, messageId, pinnedByUserId: A })),
      );
    const pinned = await call("POST", `/api/conversations/${c}/pins`, { messageId: many[0] });
    expect(pinned.status).toBe(201);
    expect(pinned.json.items).toHaveLength(50);
    expect(pinned.json.nextCursor).toBeNull();
    expect(await expectPage(get, `/api/conversations/${c}/pins`)).toHaveLength(50);

    for (const title of ["one", "two", "three"])
      await db.insert(configProposal).values({
        ownerUserId: A,
        botId: bot,
        kind: "bot_permission",
        baseVersion: 0,
        patch: { title },
        diff: [],
        resultLink: `/chat/${c}`,
      });
    const cards = await expectPage<{ patch: { title: string }; confirm: string }>(
      get,
      "/api/proposals",
    );
    expect(cards.map((p) => p.patch.title)).toEqual(["one", "two", "three"]);
    expect(cards.every((p) => typeof p.confirm === "string")).toBe(true);
    expect(await expectPage(get, `/api/proposals?botId=${bot}&chatId=${c}`)).toHaveLength(3);
    expect(await expectPage(get, `/api/proposals?chatId=${uuidv7()}`)).toHaveLength(0);
  });
});
