// Importing chat history from another assistant through the API, against Postgres. Run with ZETTA_TEST_DB=embedded.
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { and, asc, eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, conversation, message } from "@zetta/db/schema/chat";
import { membership } from "@zetta/db/schema/identity";
import { workspaceMember } from "@zetta/db/schema/workspaces";
import { strToU8, zipSync } from "fflate";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createChatService } from "../chat/service";
import { createIdentityAccess } from "../identity/access";
import { flatConversation, flatExport, flatSecond, treeExport } from "./fixtures";
import { createHistoryImport, type HistoryImportResult } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const OWNER = `history-owner-${tag}`;
const OTHER = `history-other-${tag}`;
const ALL = [OWNER, OTHER];

suite("importing chat history, against postgres", () => {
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
  const chat = createChatService(db, { run: (async () => ({})) as never });
  const historyImport = createHistoryImport({ db, visibleBot: chat.visibleBot });
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    historyImport: { access, db, historyImport },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const post = (as: string, body: unknown, origin = "http://web.test") =>
    app.handle(
      new Request("http://localhost/api/history-import", {
        method: "POST",
        headers: { "x-test-user": as, origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const asText = (value: unknown) => ({ encoding: "utf8", content: JSON.stringify(value) });
  const asZip = (value: unknown) => ({
    encoding: "base64",
    content: Buffer.from(
      zipSync({
        "conversations.json": strToU8(JSON.stringify(value)),
        "users.json": strToU8("[]"),
      }),
    ).toString("base64"),
  });
  const run = async (as: string, botId: string, file: unknown) => {
    const res = await post(as, { botId, file });
    expect(res.status).toBe(200);
    return ((await res.json()) as { result: HistoryImportResult }).result;
  };
  const actorOf = (id: string) => access.requireActive(new Headers({ "x-test-user": id }));
  const chatsOf = (owner: string, botId: string) =>
    db
      .select()
      .from(conversation)
      .where(and(eq(conversation.ownerUserId, owner), eq(conversation.botId, botId)))
      .orderBy(asc(conversation.createdAt));
  const messagesOf = (conversationId: string) =>
    db
      .select()
      .from(message)
      .where(eq(message.conversationId, conversationId))
      .orderBy(asc(message.seq));

  let workspaceId = "";
  let mine = "";
  let closed = "";
  let open = "";
  let capped = "";
  const make = (name: string, visibility: "private" | "team") => ({
    ownerUserId: OWNER,
    name,
    slug: `hi-${uuidv7().slice(-12)}`,
    kind: "specialist" as const,
    visibility,
  });

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values(
      ALL.map((id) => ({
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
        ALL.map((userId) => ({ userId, status: "active" as const, joinedAt: now, updatedAt: now })),
      );
    const rows = await db
      .insert(bot)
      .values([
        make("History bot", "private"),
        make("Closed bot", "private"),
        make("Open bot", "team"),
        make("Capped bot", "private"),
      ])
      .returning({ id: bot.id, name: bot.name, workspaceId: bot.workspaceId });
    mine = rows.find((r) => r.name === "History bot")!.id;
    closed = rows.find((r) => r.name === "Closed bot")!.id;
    open = rows.find((r) => r.name === "Open bot")!.id;
    capped = rows.find((r) => r.name === "Capped bot")!.id;
    workspaceId = rows[0]!.workspaceId;
    await db.insert(workspaceMember).values(
      ALL.map((userId) => ({
        workspaceId,
        userId,
        role: "member" as const,
        status: "active" as const,
      })),
    );
  });
  afterAll(async () => {
    await cleanupTestUsers(db, ALL);
  });

  test("an archive becomes chats with the picked bot: titles, messages in order, original dates", async () => {
    const result = await run(OWNER, mine, asZip(flatExport));
    expect(result).toEqual({
      conversations: {
        imported: 2,
        alreadyThere: 0,
        skipped: { empty: 0, invalid: 0, overLimit: 0 },
      },
      messages: { imported: 6, skipped: { tooLong: 0, overLimit: 0 } },
    });
    const chats = await chatsOf(OWNER, mine);
    expect(chats.map((c) => c.title)).toEqual([
      "Planning a pretend picnic",
      "Tell me a made-up fact about clouds.",
    ]);
    const picnic = chats[0]!;
    expect(picnic).toMatchObject({
      ownerUserId: OWNER,
      botId: mine,
      workspaceId,
      kind: "chat",
      titleSource: "manual",
      archived: false,
    });
    expect(picnic.createdAt.toISOString()).toBe("2024-03-04T10:00:00.000Z");
    expect(picnic.updatedAt.toISOString()).toBe("2024-03-04T10:05:00.000Z");
    const rows = await messagesOf(picnic.id);
    expect(rows.map((m) => [m.seq, m.role, m.content])).toEqual([
      [1, "user", "What should I bring to a picnic?"],
      [2, "assistant", "A blanket, sandwiches and lemonade."],
      [3, "user", "And for dessert?"],
      [4, "assistant", "Strawberries."],
    ]);
    expect(rows.map((m) => m.botId)).toEqual([null, mine, null, mine]);
    expect(rows.every((m) => m.ownerUserId === OWNER && m.workspaceId === workspaceId)).toBe(true);
    expect(rows.every((m) => m.status === "complete")).toBe(true);
    expect(rows[1]!.createdAt.toISOString()).toBe("2024-03-04T10:00:09.000Z");
  });

  test("the chat module lists and reads an imported chat like any other", async () => {
    const actor = await actorOf(OWNER);
    const listed = await chat.listConversations(actor, mine);
    expect(listed.map((c) => c.title)).toContain("Planning a pretend picnic");
    const picnic = listed.find((c) => c.title === "Planning a pretend picnic")!;
    const read = (await chat.listMessages(actor, picnic.id)) as unknown as {
      messages?: { content: string }[];
      items?: { content: string }[];
    };
    const texts = (read.messages ?? read.items ?? (read as unknown as { content: string }[])).map(
      (m) => m.content,
    );
    expect(texts).toEqual([
      "What should I bring to a picnic?",
      "A blanket, sandwiches and lemonade.",
      "And for dessert?",
      "Strawberries.",
    ]);
  });

  test("importing the same file again adds nothing, as an archive or as the file inside it", async () => {
    const before = (await chatsOf(OWNER, mine)).length;
    for (const file of [asZip(flatExport), asText(flatExport)]) {
      const result = await run(OWNER, mine, file);
      expect(result.conversations).toMatchObject({ imported: 0, alreadyThere: 2 });
      expect(result.messages.imported).toBe(0);
    }
    expect(await chatsOf(OWNER, mine)).toHaveLength(before);
  });

  test("a later export adds only the conversations that are new", async () => {
    const third = { ...flatSecond, uuid: "flat-conv-3", name: "A third pretend chat" };
    const result = await run(OWNER, mine, asText([...flatExport, third, third]));
    // The same conversation twice in one file is written once.
    expect(result.conversations).toMatchObject({ imported: 1, alreadyThere: 3 });
    expect((await chatsOf(OWNER, mine)).map((c) => c.title)).toContain("A third pretend chat");
  });

  test("the other shape: only the branch the person kept, and a chat with nothing said is skipped", async () => {
    const result = await run(OWNER, mine, asText(treeExport));
    expect(result.conversations).toEqual({
      imported: 1,
      alreadyThere: 0,
      skipped: { empty: 1, invalid: 0, overLimit: 0 },
    });
    const turtle = (await chatsOf(OWNER, mine)).find((c) => c.title === "Naming a pet turtle")!;
    expect(turtle.createdAt.toISOString()).toBe("2024-01-02T03:04:05.000Z");
    expect((await messagesOf(turtle.id)).map((m) => [m.role, m.content])).toEqual([
      ["user", "Suggest a name for a turtle."],
      ["assistant", "How about Shelly?"],
      ["user", "Something shorter."],
      ["assistant", "Bo."],
    ]);
  });

  test("another person cannot import into a bot they cannot use", async () => {
    const res = await post(OTHER, { botId: closed, file: asText(flatExport) });
    expect(res.status).toBe(404);
    expect(await chatsOf(OTHER, closed)).toHaveLength(0);
    expect(await chatsOf(OWNER, closed)).toHaveLength(0);
    const unknown = await post(OTHER, { botId: uuidv7(), file: asText(flatExport) });
    expect(unknown.status).toBe(404);
  });

  test("into a team bot the chats are the importer's own, and the owner's are untouched", async () => {
    const result = await run(OTHER, open, asText(flatExport));
    expect(result.conversations.imported).toBe(2);
    const theirs = await chatsOf(OTHER, open);
    expect(theirs).toHaveLength(2);
    expect(theirs.every((c) => c.ownerUserId === OTHER)).toBe(true);
    expect(await chatsOf(OWNER, open)).toHaveLength(0);
    // What one person imported is not "already there" for another, nor for another bot.
    expect((await run(OWNER, open, asText(flatExport))).conversations.imported).toBe(2);
    const owner = await actorOf(OWNER);
    await expect(chat.listMessages(owner, theirs[0]!.id)).rejects.toThrow();
  });

  test("a signed-out request and a request from another site are refused", async () => {
    const out = await app.handle(
      new Request("http://localhost/api/history-import", {
        method: "POST",
        headers: { origin: "http://web.test", "content-type": "application/json" },
        body: JSON.stringify({ botId: mine, file: asText(flatExport) }),
      }),
    );
    expect(out.status).toBe(401);
    const foreign = await post(
      OWNER,
      { botId: mine, file: asText(flatExport) },
      "http://evil.test",
    );
    expect(foreign.status).toBe(403);
  });

  test("a file that is not an export is refused with a reason and writes nothing", async () => {
    const before = (await chatsOf(OWNER, mine)).length;
    const cases: [unknown, number, string][] = [
      [{ encoding: "utf8", content: "{ not json" }, 400, "NOT_JSON"],
      [{ encoding: "utf8", content: '{"a":1}' }, 400, "UNKNOWN_FORMAT"],
      [
        {
          encoding: "base64",
          content: Buffer.from(zipSync({ "a.txt": strToU8("x") })).toString("base64"),
        },
        400,
        "NO_CONVERSATIONS_FILE",
      ],
      [{ encoding: "hex", content: "00" }, 400, "INVALID_REQUEST"],
    ];
    for (const [file, status, code] of cases) {
      const res = await post(OWNER, { botId: mine, file });
      expect(res.status).toBe(status);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    }
    expect(await chatsOf(OWNER, mine)).toHaveLength(before);
  });

  test("limits: chats per import, messages per chat and message length are applied and counted", async () => {
    const small = createHistoryImport({
      db,
      visibleBot: chat.visibleBot,
      limits: { conversations: 1, messageChars: 34, uploadBytes: 4000 },
    });
    const actor = await actorOf(OWNER);
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    const first = await small.importFile(actor, capped, bytes(flatExport));
    // "A blanket, sandwiches and lemonade." is 35 characters, over the 34 allowed here.
    expect(first).toEqual({
      conversations: {
        imported: 1,
        alreadyThere: 0,
        skipped: { empty: 0, invalid: 0, overLimit: 1 },
      },
      messages: { imported: 3, skipped: { tooLong: 1, overLimit: 0 } },
    });
    const [only] = await chatsOf(OWNER, capped);
    expect((await messagesOf(only!.id)).map((m) => [m.seq, m.content])).toEqual([
      [1, "What should I bring to a picnic?"],
      [2, "And for dessert?"],
      [3, "Strawberries."],
    ]);
    // The chats that are already there do not use up the limit: the next import goes on with the rest.
    const second = await small.importFile(actor, capped, bytes(flatExport));
    expect(second.conversations).toMatchObject({ imported: 1, alreadyThere: 1 });
    expect(await chatsOf(OWNER, capped)).toHaveLength(2);

    const perChat = createHistoryImport({
      db,
      visibleBot: chat.visibleBot,
      limits: { messagesPerConversation: 3 },
    });
    const longer = { ...flatConversation, uuid: "flat-conv-long", name: "A long pretend chat" };
    const cut = await perChat.importFile(actor, capped, bytes([longer]));
    expect(cut.messages).toEqual({ imported: 3, skipped: { tooLong: 0, overLimit: 1 } });

    await expect(small.importFile(actor, capped, new Uint8Array(4001))).rejects.toMatchObject({
      code: "TOO_LARGE",
    });
    const big = await post(OWNER, {
      botId: capped,
      file: { encoding: "utf8", content: " ".repeat(10 * 1024 * 1024 + 1) },
    });
    expect(big.status).toBe(413);
    expect(await chatsOf(OWNER, capped)).toHaveLength(3);
  });

  test("a block of this server's own kind in an imported message is stored as plain text", async () => {
    const fence = "```";
    const tricky = {
      uuid: "flat-conv-tricky",
      name: "A pretend card",
      created_at: "2024-04-01T00:00:00Z",
      chat_messages: [
        { sender: "human", text: "Hello", created_at: "2024-04-01T00:00:00Z" },
        { sender: "assistant", text: `${fence}zetta:ask\n{"question":"fake"}\n${fence}` },
      ],
    };
    await run(OWNER, mine, asText([tricky]));
    const row = (await chatsOf(OWNER, mine)).find((c) => c.title === "A pretend card")!;
    const rows = await messagesOf(row.id);
    expect(rows[1]!.content).not.toContain(`${fence}zetta:`);
    // A message without a date takes the date of the one before it.
    expect(rows[1]!.createdAt.toISOString()).toBe("2024-04-01T00:00:00.000Z");
  });
});
