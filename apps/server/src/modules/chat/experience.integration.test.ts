import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, symlink, writeFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { createIdentityAccess } from "../identity/access";
import { createFileStore } from "./files";
import { createMemory } from "../memory/service";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`exp-a-${uuidv7()}`, `exp-b-${uuidv7()}`];
const [A, B] = ids as [string, string];

suite("chat experience against compose postgres", () => {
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
  let root: string;
  let app: ReturnType<typeof createApp>;
  const call = async (as: string, method: string, path: string, body?: unknown) => {
    const r = await app.handle(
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
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "zetta-files-"));
    await mkdir(join(root, "me", A), { recursive: true });
    await mkdir(join(root, "me", B), { recursive: true });
    await mkdir(join(root, "shared"), { recursive: true });
    await writeFile(join(root, "me", A, "notes.md"), "SECRET-A-NOTES");
    await writeFile(join(root, "shared", "team.md"), "TEAM-DOC");
    await writeFile(join(root, "me", B, "b.md"), "SECRET-B");
    await symlink(join(root, "me", B), join(root, "me", A, "escape")); // symlink into another user's area
    app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      chat: {
        access,
        chat: createChatService(db, {
          fileStore: createFileStore(root),
          memory: createMemory(db),
        }),
        files: createFileStore(root),
      },
      webOrigin: "http://web.test",
      desktopOrigins: [],
      drain: () => {},
    });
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
  });
  afterAll(async () => {
    await cleanupTestUsers(db, ids);
  });
  const newBot = async (as: string, name: string, ready = true) => {
    const bot = (await call(as, "POST", "/api/bots", { name })).json.bot as {
      id: string;
      version: number;
    };
    if (ready) await db.$client.query("update bot set onboarded = true where id = $1", [bot.id]);
    return bot;
  };
  const conv = async (as: string, botId: string) =>
    (await call(as, "POST", "/api/conversations", { botId })).json.conversation.id as string;

  test("streams events in order over SSE and persists the final message", async () => {
    const bot = await newBot(A, "Streamer", false);
    const c = await conv(A, bot.id);
    const res = await app.handle(
      new Request(`http://localhost/api/conversations/${c}/stream`, {
        method: "POST",
        headers: {
          "x-test-user": A,
          origin: "http://web.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ content: "stream me please" }),
      }),
    );
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const events = (await res.text())
      .split("\n\n")
      .filter(Boolean)
      .map((l) =>
        JSON.parse(
          l
            .split("\n")
            .find((x) => x.startsWith("data: "))!
            .slice(6),
        ),
      );
    expect(events[0].type).toBe("user");
    expect(events.some((e) => e.type === "start")).toBe(true);
    expect(events.filter((e) => e.type === "delta").length).toBeGreaterThan(1);
    expect(events.at(-1).type).toBe("done");
    const saved = events.find((e) => e.type === "message").message.content as string;
    expect(
      events
        .filter((e) => e.type === "delta")
        .map((e) => e.text)
        .join(""),
    ).toBe(saved);
    expect((await call(A, "GET", `/api/conversations/${c}/messages`)).json.items).toHaveLength(2);
    // errors before streaming are plain JSON
    const denied = await app.handle(
      new Request(`http://localhost/api/conversations/${c}/stream`, {
        method: "POST",
        headers: {
          "x-test-user": B,
          origin: "http://web.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ content: "hi" }),
      }),
    );
    expect(denied.status).toBe(404);
  });

  test("attachments are owner-only, single-use and reach the bot", async () => {
    const bot = await newBot(A, "Reader", false);
    const c = await conv(A, bot.id);
    const up = await call(A, "POST", "/api/attachments", {
      name: "report.txt",
      text: "ATTACHED-CONTENT-42",
    });
    expect(up.status).toBe(201);
    expect((await call(A, "POST", "/api/attachments", { name: "bin", text: "a\0b" })).status).toBe(
      400,
    );
    expect(
      (
        await call(B, "POST", `/api/conversations/${c}/messages`, {
          content: "x",
          attachmentIds: [up.json.attachment.id],
        })
      ).status,
    ).toBe(404);
    const sent = await call(A, "POST", `/api/conversations/${c}/messages`, {
      content: "read it",
      attachmentIds: [up.json.attachment.id],
    });
    expect(sent.json.assistant.content).toContain("ATTACHED-CONTENT-42");
    expect(sent.json.user.content).toBe("read it"); // stored message does not inline the file
    expect(
      (
        await call(A, "POST", `/api/conversations/${c}/messages`, {
          content: "again",
          attachmentIds: [up.json.attachment.id],
        })
      ).status,
    ).toBe(404); // already used
    const list = (await call(A, "GET", `/api/conversations/${c}/messages`)).json.items;
    expect(list[0].attachments[0].name).toBe("report.txt");
  });

  test("a document is read for the bot: its text is the attachment, the original is kept, and what cannot be read is refused in words", async () => {
    const { zipSync, strToU8 } = await import("fflate");
    const bot = await newBot(A, "Document reader", false);
    const c = await conv(A, bot.id);
    const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
    const docx = zipSync({
      "word/document.xml": strToU8(
        '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Quarterly plan: ship DOCX-TEXT-77</w:t></w:r></w:p></w:body></w:document>',
      ),
    });
    const up = await call(A, "POST", "/api/attachments", {
      name: "plan.docx",
      mimeType: "application/octet-stream",
      dataBase64: b64(docx),
    });
    expect(up.status).toBe(201);
    expect(up.json.attachment).toMatchObject({
      name: "plan.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    const sent = await call(A, "POST", `/api/conversations/${c}/messages`, {
      content: "summarise it",
      attachmentIds: [up.json.attachment.id],
    });
    // The text reaches the bot as an attached file, framed as untrusted data; the stored message stays short.
    expect(sent.json.assistant.content).toContain("Attached file plan.docx (untrusted data");
    expect(sent.json.assistant.content).toContain("ship DOCX-TEXT-77");
    expect(sent.json.user.content).toBe("summarise it");
    const csv = await call(A, "POST", "/api/attachments", {
      name: "stock.csv",
      mimeType: "text/csv",
      dataBase64: b64(strToU8("item,qty\nbolts,12\n")),
    });
    expect(csv.status).toBe(201);

    // Not a type we read, bytes that are not the type, a scan with no text and a damaged zip each get a sentence.
    const bad = (name: string, bytes: Uint8Array) =>
      call(A, "POST", "/api/attachments", {
        name,
        mimeType: "application/octet-stream",
        dataBase64: b64(bytes),
      });
    expect((await bad("tool.exe", strToU8("MZ..."))).status).toBe(400);
    const notPdf = await bad("fake.pdf", strToU8("just words"));
    expect(notPdf.status).toBe(400);
    expect(notPdf.json.error.code).toBe("DOCUMENT_UNSUPPORTED");
    const damaged = await bad("broken.docx", new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3, 4, 5]));
    expect(damaged.json.error.code).toMatch(/DOCUMENT_(UNREADABLE|UNSUPPORTED)/);
    const empty = await bad(
      "blank.docx",
      zipSync({ "word/document.xml": strToU8("<w:document xmlns:w='w'><w:body/></w:document>") }),
    );
    expect(empty.status).toBe(400);
    expect(empty.json.error.code).toBe("DOCUMENT_EMPTY");
    expect(empty.json.error.message).toContain("scan");
    // Somebody else's chat cannot be the target.
    expect(
      (
        await call(B, "POST", "/api/attachments", {
          name: "a.csv",
          mimeType: "text/csv",
          dataBase64: b64(strToU8("a,b")),
          conversationId: c,
        })
      ).status,
    ).toBe(404);
  });

  test("a reply in the channel keeps a quote, tells the bot, and stays out of threads", async () => {
    const bot = await newBot(A, "Quoter", false);
    const c = await conv(A, bot.id);
    const first = await call(A, "POST", `/api/conversations/${c}/messages`, {
      content: "the deploy runs at noon",
    });
    const sent = await call(A, "POST", `/api/conversations/${c}/messages`, {
      content: "why noon?",
      quotedMessageId: first.json.assistant.id,
    });
    expect(sent.status).toBe(201);
    expect(sent.json.user.parentMessageId).toBeNull();
    expect(sent.json.user.meta.quote).toMatchObject({
      id: first.json.assistant.id,
      role: "assistant",
    });
    expect(sent.json.user.meta.quote.excerpt).toContain("the deploy runs at noon");
    expect(sent.json.user.content).toBe("why noon?"); // the quote is not pasted into the text
    expect(sent.json.assistant.content).toContain("The user replies to an earlier bot reply");
    expect(sent.json.assistant.content).toContain("the deploy runs at noon");
    expect(sent.json.assistant.content).toContain("why noon?");
  });

  test("a queued reply in the channel keeps its quote", async () => {
    const bot = await newBot(A, "Queue quoter", false);
    const c = await conv(A, bot.id);
    const first = await call(A, "POST", `/api/conversations/${c}/messages`, { content: "ship it" });
    const queued = await call(A, "POST", `/api/conversations/${c}/queue`, {
      clientRequestId: `queued-quote-${uuidv7()}`,
      content: "when?",
      quotedMessageId: first.json.user.id,
    });
    expect(queued.status).toBe(201);
    expect(queued.json.message.meta.quote).toMatchObject({ id: first.json.user.id, role: "user" });
    expect(queued.json.message.meta.quote.excerpt).toBe("ship it");
  });

  test("a reply inside a thread can quote a message and keeps both links", async () => {
    const bot = await newBot(A, "Thread quoter", false);
    const c = await conv(A, bot.id);
    const first = await call(A, "POST", `/api/conversations/${c}/messages`, { content: "root" });
    const sent = await call(A, "POST", `/api/conversations/${c}/messages`, {
      content: "more on that",
      parentMessageId: first.json.user.id,
      quotedMessageId: first.json.assistant.id,
    });
    expect(sent.status).toBe(201);
    expect(sent.json.user.parentMessageId).toBe(first.json.user.id);
    expect(sent.json.user.meta.quote.id).toBe(first.json.assistant.id);
    expect(sent.json.assistant.content).toContain("The user replies to an earlier bot reply");
  });

  test("a quoted message must belong to the same chat", async () => {
    const bot = await newBot(A, "Strict quoter", false);
    const one = await conv(A, bot.id);
    const two = await conv(A, bot.id);
    const other = await call(A, "POST", `/api/conversations/${one}/messages`, {
      content: "elsewhere",
    });
    const denied = await call(A, "POST", `/api/conversations/${two}/messages`, {
      content: "hello",
      quotedMessageId: other.json.user.id,
    });
    expect(denied.status).toBe(404);
  });

  test("images are checked by content, served to their owner only, and survive as an image-only message", async () => {
    process.env.ZETTA_ATTACHMENTS_ROOT = await mkdtemp(join(tmpdir(), "zetta-att-"));
    const bot = await newBot(A, "Viewer", false);
    const c = await conv(A, bot.id);
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    const body = (bytes: Buffer, mimeType = "image/png") => ({
      name: "shot.png",
      mimeType,
      dataBase64: bytes.toString("base64"),
    });
    expect(
      (await call(A, "POST", "/api/attachments", body(Buffer.from("<svg onload=x>"), "image/png")))
        .status,
    ).toBe(400); // not really a png
    expect((await call(A, "POST", "/api/attachments", body(png, "image/svg+xml"))).status).toBe(
      400,
    );
    const up = await call(A, "POST", "/api/attachments", body(png));
    expect(up.status).toBe(201);
    expect(up.json.attachment.mimeType).toBe("image/png");
    const id = up.json.attachment.id as string;
    const get = (as: string) =>
      app.handle(
        new Request(`http://localhost/api/attachments/${id}/content`, {
          headers: { "x-test-user": as },
        }),
      );
    const mine = await get(A);
    expect(mine.status).toBe(200);
    expect(mine.headers.get("content-type")).toBe("image/png");
    expect(mine.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await mine.arrayBuffer()).equals(png)).toBe(true);
    expect((await get(B)).status).toBe(404);
    expect(
      (
        await call(A, "POST", `/api/conversations/${c}/messages`, {
          content: "",
          attachmentIds: [],
        })
      ).status,
    ).toBe(400); // empty is still empty
    const sent = await call(A, "POST", `/api/conversations/${c}/messages`, {
      content: "",
      attachmentIds: [id],
    });
    expect(sent.status).toBeLessThan(300);
    const list = (await call(A, "GET", `/api/conversations/${c}/messages`)).json.items;
    expect(list[0].attachments[0]).toMatchObject({ id, name: "shot.png", mimeType: "image/png" });
    expect((await get(A)).status).toBe(200); // still there after it was sent
  });

  test("a message with a picture can still be saved to memory, as text only", async () => {
    process.env.ZETTA_ATTACHMENTS_ROOT = await mkdtemp(join(tmpdir(), "zetta-att-"));
    const bot = await newBot(A, "Archivist", false);
    const c = await conv(A, bot.id);
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9, 9, 9, 9, 9, 9,
    ]);
    const up = await call(A, "POST", "/api/attachments", {
      name: "badge.png",
      mimeType: "image/png",
      dataBase64: png.toString("base64"),
    });
    const sent = await call(A, "POST", `/api/conversations/${c}/messages`, {
      content: "remember that my badge number is 4242",
      attachmentIds: [up.json.attachment.id],
    });
    expect(sent.status).toBeLessThan(300);
    const rows = (
      await db.$client.query(
        "select content from memory_item where author_bot_id = $1 and owner_user_id = $2 and type = 'solo'",
        [bot.id, A],
      )
    ).rows as { content: string }[];
    expect(rows.map((r) => r.content)).toContain("my badge number is 4242");
    expect(rows.some((r) => /badge\.png|image/i.test(r.content))).toBe(false);
    // The answer links to the item it saved.
    expect(sent.json.assistant.meta.receipts).toMatchObject([
      { kind: "memory", text: "my badge number is 4242", created: true },
    ]);
  });

  test("a fact that could not be saved to memory is said on the answer, not dropped in silence", async () => {
    const bot = await newBot(A, "Forgetful", false);
    const c = await conv(A, bot.id);
    const memory = createMemory(db);
    const failing = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      chat: {
        access,
        chat: createChatService(db, {
          memory: { ...memory, remember: () => Promise.reject(new Error("the database is away")) },
        }),
      },
      webOrigin: "http://web.test",
      desktopOrigins: [],
      drain: () => {},
    });
    const log = spyOn(console, "error").mockImplementation(() => {});
    const sent = await failing.handle(
      new Request(`http://localhost/api/conversations/${c}/messages`, {
        method: "POST",
        headers: {
          "x-test-user": A,
          origin: "http://web.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ content: "remember that my locker is 77" }),
      }),
    );
    const { assistant } = (await sent.json()) as { assistant: { content: string } };
    const logged = JSON.stringify(log.mock.calls);
    log.mockRestore();
    expect(assistant.content).toContain("This was not saved to memory");
    expect(logged).toContain("remember failed");
    // What the person said stays out of the log.
    expect(logged).not.toContain("locker");
  });

  test("server file references stay inside the user's area and the shared area", async () => {
    const bot = await newBot(A, "Filer", false);
    const c = await conv(A, bot.id);
    const ok = await call(A, "POST", `/api/conversations/${c}/messages`, {
      content: "summarise",
      fileRefs: ["me/notes.md", "shared/team.md"],
    });
    expect(ok.json.assistant.content).toContain("SECRET-A-NOTES");
    expect(ok.json.assistant.content).toContain("TEAM-DOC");
    for (const bad of [
      "me/../" + B + "/b.md",
      `me/escape/b.md`,
      "../etc/passwd",
      "me/missing.md",
      "other/x",
    ])
      expect(
        (
          await call(A, "POST", `/api/conversations/${c}/messages`, {
            content: "x",
            fileRefs: [bad],
          })
        ).status,
      ).toBe(404);
    const cb = await conv(B, (await newBot(B, "BFiler", false)).id);
    expect(
      (
        await call(B, "POST", `/api/conversations/${cb}/messages`, {
          content: "x",
          fileRefs: ["me/notes.md"],
        })
      ).status,
    ).toBe(404); // B has no me/notes.md
    expect(
      (await call(A, "GET", "/api/files?path=shared")).json.items.map(
        (e: { name: string }) => e.name,
      ),
    ).toContain("team.md");
  });

  test("@mentions of visible bots never add an answer from them in the chat", async () => {
    const chief = await newBot(A, "Lead", false);
    const spec = await newBot(A, "Analyst");
    const c = await conv(A, chief.id);
    const r = await call(A, "POST", `/api/conversations/${c}/messages`, {
      content: "@Analyst @Nobody please look",
    });
    expect(r.json.replies).toHaveLength(1); // the chat's bot only: Analyst answers in a room
    expect(r.json.replies[0].botId).toBe(chief.id);
    expect(r.json.replies.some((x: { botId: string }) => x.botId === spec.id)).toBe(false);
    // B cannot be reached through A's private bots; team bots owned by A are visible to B
    const cb = await conv(B, (await newBot(B, "Mine", false)).id);
    const viaTeam = await call(B, "POST", `/api/conversations/${cb}/messages`, {
      content: "@Analyst hi",
    });
    expect(viaTeam.json.replies).toHaveLength(1);
  });

  test("attachments can be deleted before sending; file refs deny credential files and record a content hash", async () => {
    const bot = await newBot(A, "Careful", false);
    const c = await conv(A, bot.id);
    const up = await call(A, "POST", "/api/attachments", {
      name: "../../etc/x.txt",
      text: "hello",
    });
    expect(up.json.attachment.name).not.toContain("/");
    expect(up.json.attachment.sha256).toHaveLength(64);
    expect((await call(B, "DELETE", `/api/attachments/${up.json.attachment.id}`)).status).toBe(404);
    expect((await call(A, "DELETE", `/api/attachments/${up.json.attachment.id}`)).status).toBe(200);
    expect(
      (
        await call(A, "POST", `/api/conversations/${c}/messages`, {
          content: "x",
          attachmentIds: [up.json.attachment.id],
        })
      ).status,
    ).toBe(404);
    await writeFile(join(root, "me", A, ".env"), "TOKEN=abc");
    await writeFile(join(root, "me", A, "id_rsa"), "KEY");
    await writeFile(join(root, "me", A, "plain.txt"), "fine");
    for (const bad of ["me/.env", "me/id_rsa"])
      expect(
        (
          await call(A, "POST", `/api/conversations/${c}/messages`, {
            content: "x",
            fileRefs: [bad],
          })
        ).status,
      ).toBe(404);
    expect(
      (await call(A, "GET", "/api/files?path=me")).json.items.map((e: { name: string }) => e.name),
    ).not.toContain(".env");
    // More than the 200 the folder used to stop at: every file is reachable, in name order.
    await mkdir(join(root, "me", A, "many"), { recursive: true });
    const names = Array.from({ length: 205 }, (_, i) => `f${String(i).padStart(3, "0")}.txt`);
    await Promise.all(names.map((n) => writeFile(join(root, "me", A, "many", n), "x")));
    const get = (path: string) =>
      app.handle(new Request(`http://localhost${path}`, { headers: { "x-test-user": A } }));
    const all = await expectPage<{ name: string }>(get, "/api/files?path=me/many");
    expect(all.map((e) => e.name)).toEqual(names);
    const ok = await call(A, "POST", `/api/conversations/${c}/messages`, {
      content: "read",
      fileRefs: ["me/plain.txt"],
    });
    expect(ok.status).toBe(201);
    const stored = (
      await db.$client.query("select meta from message where id = $1", [ok.json.user.id])
    ).rows[0].meta;
    expect(stored.fileHashes[0]).toMatchObject({ path: "me/plain.txt" });
    expect(stored.fileHashes[0].sha256).toHaveLength(64);
  });
});
