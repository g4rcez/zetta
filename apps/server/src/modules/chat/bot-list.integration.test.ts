import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, conversation } from "@zetta/db/schema/chat";
import { membership } from "@zetta/db/schema/identity";
import { chiefShare } from "@zetta/db/schema/workspaces";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { createIdentityAccess } from "../identity/access";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const OWNER = `botlist-a-${uuidv7()}`;
const OTHER = `botlist-b-${uuidv7()}`;
const GUEST = `botlist-c-${uuidv7()}`;
const COUNT = 130;

type Row = {
  id: string;
  name: string;
  kind: string;
  canEdit: boolean;
  instructions: string;
  ownerUserId: string;
};

suite("the bot list against postgres", () => {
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
    chat: { access, chat: createChatService(db, { run: (async () => ({})) as never }) },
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
  const json = async <T>(as: string, path: string) => {
    const res = await call(as, "GET", path);
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };
  const items = async (as: string, path: string) =>
    (await json<{ items: Row[]; nextCursor: string | null }>(as, path)).items;
  const get = (as: string) => (path: string) => call(as, "GET", path);

  // Oldest first: `ids[0]` is the oldest of the seeded bots.
  const ids: string[] = [];
  let privateOfOther = "";
  /** What the owner sees before the seeds: their Chief, made on the first read, and team bots other suites left in this database. */
  let already = 0;
  let teamOfOther = "";
  const pad = (n: number) => String(n).padStart(3, "0");
  const row = (
    owner: string,
    name: string,
    at: number,
    extra: Partial<typeof bot.$inferInsert> = {},
  ) => ({
    ownerUserId: owner,
    name,
    slug: `bl-${uuidv7().slice(-12)}`,
    kind: "specialist" as const,
    visibility: "private" as const,
    createdAt: new Date(Date.UTC(2020, 0, 1) + at * 60_000),
    ...extra,
  });

  beforeAll(async () => {
    const now = new Date();
    const people = [OWNER, OTHER, GUEST];
    await db.insert(user).values(
      people.map((id) => ({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await db.insert(membership).values(
      people.map((userId) => ({
        userId,
        status: "active" as const,
        joinedAt: now,
        updatedAt: now,
      })),
    );
    already = (await json<{ total: number }>(OWNER, "/api/bots/summary")).total;
    const made = await db
      .insert(bot)
      .values(
        Array.from({ length: COUNT }, (_, i) =>
          row(OWNER, i === COUNT - 1 ? "Night Owl" : `Seed ${pad(i + 1)}`, i, {
            description: i === 119 ? "keeps the ledger" : "",
            onboarded: i !== 5,
            harness: i === 7 ? "pi" : "fixture",
          }),
        ),
      )
      .returning({ id: bot.id });
    ids.push(...made.map((b) => b.id));
    const others = await db
      .insert(bot)
      .values([
        row(OTHER, "Hidden helper", 500, { instructions: "secret" }),
        row(OTHER, "Shared helper", 501, { visibility: "team", instructions: "secret" }),
      ])
      .returning({ id: bot.id });
    privateOfOther = others[0]!.id;
    teamOfOther = others[1]!.id;
  });
  afterAll(async () => {
    await db.delete(chiefShare).where(eq(chiefShare.userId, GUEST));
    await cleanupTestUsers(db, [OWNER, OTHER, GUEST]);
  });

  test("a first visit makes the chief, and it is found by kind although it is the newest bot", async () => {
    const chiefs = await items(OWNER, "/api/bots?kind=chief");
    expect(chiefs).toHaveLength(1);
    expect(chiefs[0]).toMatchObject({ kind: "chief", ownerUserId: OWNER, canEdit: true });
    const first = await items(OWNER, "/api/bots");
    expect(first).toHaveLength(50);
    expect(first.some((b) => b.kind === "chief")).toBe(false);
  });

  test("the list comes a page at a time, oldest first, with every bot the person sees", async () => {
    const all = await expectPage<Row>(get(OWNER), "/api/bots");
    const mine = all.filter((b) => b.ownerUserId === OWNER);
    expect(mine).toHaveLength(COUNT + 1);
    expect(mine.slice(0, COUNT).map((b) => b.id)).toEqual(ids);
    expect(all.map((b) => b.id)).not.toContain(privateOfOther);
    const shared = all.find((b) => b.id === teamOfOther)!;
    expect(shared).toMatchObject({ canEdit: false, instructions: "", ownerUserId: "" });
    expect(all[0]).not.toHaveProperty("cursorKey");
  });

  test("search finds a bot on a later page by name, by the word after @, and by its card", async () => {
    const names = async (query: string) =>
      (await items(OWNER, `/api/bots?${query}`)).map((b) => b.name);
    expect(await names("q=night+owl")).toEqual(["Night Owl"]);
    expect(await names("q=nightowl")).toEqual(["Night Owl"]);
    expect(await names("q=NightO&search=handle")).toEqual(["Night Owl"]);
    // `handle` is what follows `@`: the start of the name, never its middle.
    expect(await names("q=owl&search=handle")).toEqual([]);
    expect(await names("q=ledger")).toEqual([]);
    expect(await names("q=ledger+seed&search=card")).toEqual(["Seed 120"]);
    // `%` and `_` are letters here, not wildcards.
    expect(await names("q=%25")).toEqual([]);
    expect(await names("q=owner_&owner=me")).toEqual([]);
  });

  test("the filters narrow the list", async () => {
    const owned = await expectPage<Row>(get(OWNER), "/api/bots?owner=me");
    expect(owned.map((b) => b.id)).not.toContain(teamOfOther);
    const ready = await expectPage<Row>(get(OWNER), "/api/bots?setup=ready&owner=me");
    expect(ready.map((b) => b.id)).not.toContain(ids[5]);
    expect(ready).toHaveLength(COUNT);
    expect((await items(OWNER, "/api/bots?harness=pi&owner=me")).map((b) => b.id)).toEqual([
      ids[7]!,
    ]);
    const specialists = await expectPage<Row>(get(OWNER), "/api/bots?kind=specialist&owner=me");
    expect(specialists).toHaveLength(COUNT);
    expect((await call(OWNER, "GET", "/api/bots?kind=boss")).status).toBe(400);
  });

  test("bots named by id are read in one go, and only the ones the person sees", async () => {
    const asked = [ids[129]!, ids[0]!, privateOfOther, teamOfOther, uuidv7()];
    const found = await items(OWNER, `/api/bots?ids=${asked.join(",")}&limit=100`);
    expect(found.map((b) => b.id)).toEqual([ids[0]!, ids[129]!, teamOfOther]);
    expect((await call(OWNER, "GET", `/api/bots?ids=${ids.slice(0, 101).join(",")}`)).status).toBe(
      400,
    );
    expect((await call(OWNER, "GET", "/api/bots?ids=nope")).status).toBe(400);
  });

  test("one bot by id follows the same access rules as the list", async () => {
    const own = await json<{ bot: Row }>(OWNER, `/api/bots/${ids[129]}`);
    expect(own.bot).toMatchObject({ name: "Night Owl", canEdit: true });
    const shared = await json<{ bot: Row }>(OWNER, `/api/bots/${teamOfOther}`);
    expect(shared.bot).toMatchObject({ canEdit: false, instructions: "", ownerUserId: "" });
    expect((await call(OWNER, "GET", `/api/bots/${privateOfOther}`)).status).toBe(404);
    expect((await call(OWNER, "GET", `/api/bots/${uuidv7()}`)).status).toBe(404);
    expect((await call(OWNER, "GET", "/api/bots/nope")).status).toBe(400);
  });

  test("the recent order puts the bots with the latest chats first, then the rest oldest first", async () => {
    // Two old-style positions far past the first page.
    const chat = (botId: string, at: string) => ({
      ownerUserId: OWNER,
      botId,
      title: "Chat",
      updatedAt: new Date(at),
    });
    await db
      .insert(conversation)
      .values([
        chat(ids[110]!, "2024-03-01T10:00:00Z"),
        chat(ids[120]!, "2024-05-01T10:00:00Z"),
        chat(ids[110]!, "2024-04-01T10:00:00Z"),
        { ...chat(ids[100]!, "2025-01-01T10:00:00Z"), archived: true },
      ]);
    const all = await expectPage<Row>(get(OWNER), "/api/bots?order=recent&owner=me");
    expect(all.slice(0, 4).map((b) => b.id)).toEqual([ids[120]!, ids[110]!, ids[0]!, ids[1]!]);
    expect(all).toHaveLength(COUNT + 1);
    expect(new Set(all.map((b) => b.id)).size).toBe(all.length);
    // A cursor of one order is refused by the other.
    const page = await json<{ nextCursor: string }>(OWNER, "/api/bots?order=recent&limit=1");
    expect((await call(OWNER, "GET", `/api/bots?cursor=${page.nextCursor}`)).status).toBe(400);
  });

  test("the summary counts every bot and the ones a search finds", async () => {
    expect(await json(OWNER, "/api/bots/summary")).toEqual({
      total: already + COUNT + 1,
      matching: already + COUNT + 1,
    });
    expect(await json(OWNER, "/api/bots/summary?q=night&search=card")).toEqual({
      total: already + COUNT + 1,
      matching: 1,
    });
  });

  test("statuses come a page at a time or for the bots named, at most 100", async () => {
    const all = await expectPage<{ botId: string }>(get(OWNER), "/api/bots/status");
    expect(all).toHaveLength(already + COUNT + 1);
    const some = await json<{ items: { botId: string; status: string }[] }>(
      OWNER,
      `/api/bots/status?ids=${ids[129]},${privateOfOther}`,
    );
    expect(some.items.map((s) => s.botId)).toEqual([ids[129]!]);
    expect(
      (await call(OWNER, "GET", `/api/bots/status?ids=${ids.slice(0, 101).join(",")}`)).status,
    ).toBe(400);
  });

  test("a bot shared as someone's Chief is their chief by kind", async () => {
    await db.insert(chiefShare).values({ userId: GUEST, botId: ids[2]!, grantedByUserId: OWNER });
    const chiefs = await items(GUEST, "/api/bots?kind=chief");
    expect(chiefs.map((b) => [b.id, b.kind, b.canEdit])).toEqual([[ids[2]!, "chief", false]]);
    expect(await json<{ bot: Row }>(GUEST, `/api/bots/${ids[2]}`)).toMatchObject({
      bot: { kind: "chief" },
    });
  });

  test("a bot deleted from a later page leaves the list, search and by id", async () => {
    const doomed = ids[119]!;
    expect((await call(OWNER, "DELETE", `/api/bots/${doomed}`)).status).toBe(200);
    const all = await expectPage<Row>(get(OWNER), "/api/bots?owner=me");
    expect(all.map((b) => b.id)).not.toContain(doomed);
    expect(all).toHaveLength(COUNT);
    expect(await items(OWNER, "/api/bots?q=ledger&search=card")).toEqual([]);
    expect((await call(OWNER, "GET", `/api/bots/${doomed}`)).status).toBe(404);
  });
});
