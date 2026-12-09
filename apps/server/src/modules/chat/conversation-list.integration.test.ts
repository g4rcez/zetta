import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { conversation, message } from "@zetta/db/schema/chat";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { createIdentityAccess } from "../identity/access";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`pages-a-${uuidv7()}`, `pages-b-${uuidv7()}`];

type Row = {
  id: string;
  botId: string;
  title: string;
  kind: string;
  pinned: boolean;
  favorite: boolean;
  updatedAt: string;
  preview: { text: string; asks?: true } | null;
};
type Page = { items: Row[]; nextCursor: string | null };
type ByBot = Record<string, { activeAt: string; latest: Row; asking?: Row; newest?: Row }>;

suite("the conversation list, a page at a time", () => {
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
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: {
      access,
      chat: createChatService(db, { run: (async () => ({ text: "", stopped: false })) as never }),
    },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const call = (as: string, method: string, path: string, body?: unknown) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "x-test-user": as,
          origin: "http://web.test",
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  const get = async <T>(path: string, as = ids[0]!) =>
    (await (await call(as, "GET", path)).json()) as T;
  const walk = async (query: string) => {
    const items: Row[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = await get<Page>(
        `/api/conversations?limit=50&${query}${cursor ? `&cursor=${cursor}` : ""}`,
      );
      expect(page.items.length).toBeLessThanOrEqual(50);
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  };

  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
  let big: string;
  let small: string;
  const seeded: { id: string; pinned: boolean; favorite: boolean; updatedAt: Date }[] = [];
  /** Old chats nobody pinned: far past the first page of the list. */
  let askingId: string;
  let findId: string;
  let inboundId: string;

  const chat = async (botId: string, over: Partial<typeof conversation.$inferInsert> = {}) => {
    const row = {
      id: uuidv7(),
      ownerUserId: ids[0]!,
      botId,
      title: "Chat",
      pinned: false,
      favorite: false,
      updatedAt: at(500),
      ...over,
    };
    await db.insert(conversation).values(row);
    return row;
  };
  const say = (conversationId: string, seq: number, role: "user" | "assistant", content: string) =>
    db.insert(message).values({ conversationId, ownerUserId: ids[0]!, seq, role, content });

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values(
      ids.map((id) => ({
        id,
        name: id,
        email: `${id}@t.test`,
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
    const makeBot = async (name: string) =>
      (
        (await (await call(ids[0]!, "POST", "/api/bots", { name })).json()) as {
          bot: { id: string };
        }
      ).bot.id;
    big = await makeBot("Busy");
    small = await makeBot("Quiet");

    // 60 pinned and old (more than a page of them), 20 favorites, and 150 written at the very same instant.
    for (let i = 0; i < 60; i++)
      seeded.push(await chat(big, { pinned: true, updatedAt: at(i % 7) }));
    for (let i = 0; i < 20; i++) seeded.push(await chat(big, { favorite: true, updatedAt: at(1) }));
    for (let i = 0; i < 150; i++) seeded.push(await chat(big));
    const asking = await chat(big, { title: "Old question", updatedAt: at(2) });
    askingId = asking.id;
    const find = await chat(big, { title: "Quarterly 100% report", updatedAt: at(3) });
    findId = find.id;
    seeded.push(asking, find);
    await say(askingId, 1, "assistant", '```zetta:ask\n{"questions":[{"question":"Day?"}]}\n```');
    // The quiet bot's chats are all older than everything pinned or recent above them.
    const inbound = await chat(small, {
      kind: "inbound",
      title: "From outside",
      updatedAt: at(5),
    });
    inboundId = inbound.id;
    seeded.push(inbound, await chat(small, { title: "Quiet one", updatedAt: at(4) }));
    await say(inboundId, 1, "user", "hello from outside");
    await chat(small, { title: "Put away", archived: true, updatedAt: at(900) });
    await chat(small, { title: "Room transcript", kind: "discussion", updatedAt: at(901) });
  }, 60_000);
  afterAll(async () => {
    await cleanupTestUsers(db, ids);
  });

  const listed = () =>
    seeded
      .toSorted(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          Number(b.favorite) - Number(a.favorite) ||
          b.updatedAt.getTime() - a.updatedAt.getTime() ||
          b.id.localeCompare(a.id),
      )
      .map((row) => row.id);

  test("every chat past 200 is reached once, pinned then favorite first across the page edges", async () => {
    expect(seeded.length).toBeGreaterThan(200);
    const all = await walk("");
    expect(all.map((c) => c.id)).toEqual(listed());
    // Both are far past the first page.
    expect(listed().indexOf(askingId)).toBeGreaterThan(100);
    expect(listed().indexOf(inboundId)).toBeGreaterThan(50);
  });

  test("a page holds 50 by default and at most 100", async () => {
    const first = await get<Page>("/api/conversations");
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).toBeString();
    expect((await call(ids[0]!, "GET", "/api/conversations?limit=101")).status).toBe(400);
    expect((await call(ids[0]!, "GET", "/api/conversations?sort=sideways")).status).toBe(400);
    expect((await call(ids[0]!, "GET", "/api/conversations?botId=nope")).status).toBe(400);
  });

  test("it keeps the contract, with a filter and in either order", async () => {
    const get = (path: string) => call(ids[0]!, "GET", path);
    expect(await expectPage(get, `/api/conversations?botId=${small}`)).toHaveLength(2);
    expect(await expectPage(get, `/api/conversations?botId=${small}&sort=recent`)).toHaveLength(2);
  });

  test("sort=recent is the latest write alone, and its cursor does not fit the other order", async () => {
    const recent = await walk("sort=recent");
    expect(recent.map((c) => c.id)).toEqual(
      seeded
        .toSorted(
          (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id.localeCompare(a.id),
        )
        .map((row) => row.id),
    );
    const { nextCursor } = await get<Page>("/api/conversations?limit=1");
    expect(
      (await call(ids[0]!, "GET", `/api/conversations?sort=recent&cursor=${nextCursor}`)).status,
    ).toBe(400);
  });

  test("q finds a title that is pages down, and takes % as text", async () => {
    const found = async (q: string) =>
      (await get<Page>(`/api/conversations?q=${encodeURIComponent(q)}`)).items.map((c) => c.id);
    expect(await found("quarterly")).toEqual([findId]);
    expect(await found("100%")).toEqual([findId]);
    expect(await found("%report")).toEqual([]);
    expect(await found("nothing like it")).toEqual([]);
  });

  test("kind and archived narrow the list", async () => {
    const titles = async (query: string) =>
      (await get<Page>(`/api/conversations?botId=${small}&${query}`)).items.map((c) => c.title);
    expect(await titles("kind=chat")).toEqual(["Quiet one"]);
    expect(await titles("archived=true")).toEqual(["Put away"]);
    expect(await titles("archived=true&q=away")).toEqual(["Put away"]);
    expect(await titles("kind=discussion")).toEqual(["Room transcript"]);
  });

  test("each bot's answer comes from all of its chats, not from a page", async () => {
    const { bots } = await get<{ bots: ByBot }>("/api/conversations/bots");
    // The question is pages down, and still the bot says it waits.
    expect(bots[big]!.asking).toMatchObject({ id: askingId, preview: { asks: true } });
    expect(bots[big]!.latest.id).toBe(listed()[0]!);
    expect(bots[big]!.activeAt).toBe(at(500).toISOString());
    expect(bots[big]!.newest!.updatedAt).toBe(at(500).toISOString());
    // Archived chats and room transcripts count for nothing, however new.
    expect(bots[small]!.activeAt).toBe(at(5).toISOString());
    expect(bots[small]!.latest).toMatchObject({
      id: inboundId,
      preview: { text: "hello from outside" },
    });
    expect(bots[small]!.newest!.title).toBe("Quiet one");
    expect(bots[small]!.asking).toBeUndefined();
    expect(await get<{ bots: ByBot }>("/api/conversations/bots", ids[1]!)).toEqual({ bots: {} });
  });

  test("one chat by id says whether the list holds it, for its owner only", async () => {
    const one = async (id: string) =>
      (await get<{ conversation: Row & { listing: string } }>(`/api/conversations/${id}`))
        .conversation;
    expect(await one(askingId)).toMatchObject({ listing: "listed", preview: { asks: true } });
    expect((await call(ids[1]!, "GET", `/api/conversations/${askingId}`)).status).toBe(404);
    await call(ids[0]!, "PATCH", `/api/conversations/${findId}`, { archived: true });
    expect((await one(findId)).listing).toBe("unlisted");
    await call(ids[0]!, "PATCH", `/api/conversations/${findId}`, { archived: false });
    expect((await one(findId)).listing).toBe("listed");
  });
});
