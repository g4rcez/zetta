import { uuidv7 } from "@zetta/core/uuid";
import { waitFor } from "@zetta/core/wait-for";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { asc, eq, inArray } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { docRevision, docUpdate, driveNode } from "@zetta/db/schema/drive";
import { membership } from "@zetta/db/schema/identity";
import { workspace, workspaceMember } from "@zetta/db/schema/workspaces";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createArtifactStore } from "../artifacts/store";
import { createIdentityAccess } from "../identity/access";
import { createTestSettings } from "../settings/testing";
import {
  DOC_CLOSE,
  createDocHub,
  createDocLimiter,
  type DocConn,
  type DocServerMessage,
} from "./doc-hub";
import { DOC_TEXT, MAX_DOC_BYTES, MAX_UPDATE_BYTES, createDocs, diffOf } from "./docs";
import { createDrive } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const [A, B, C] = [`doc-a-${tag}`, `doc-b-${tag}`, `doc-c-${tag}`];
const ids = [A, B, C];

describe("the smallest change", () => {
  test("what stays at the start and the end is left alone", () => {
    expect(diffOf("hello world", "hello brave world")).toEqual({
      index: 6,
      remove: 0,
      insert: "brave ",
    });
    expect(diffOf("abc", "")).toEqual({ index: 0, remove: 3, insert: "" });
    expect(diffOf("", "abc")).toEqual({ index: 0, remove: 0, insert: "abc" });
    expect(diffOf("same", "same")).toEqual({ index: 4, remove: 0, insert: "" });
    expect(diffOf("aXb", "aYb")).toEqual({ index: 1, remove: 1, insert: "Y" });
  });
});

/** A person's editor, stood in by a Yjs document that sends what it changes and applies what it is sent. */
function client(hub: ReturnType<typeof createDocHub>, conn: DocConn, inbox: DocServerMessage[]) {
  const doc = new Y.Doc();
  const sent: string[] = [];
  doc.on("update", (u: Uint8Array, origin: unknown) => {
    if (origin === "remote") return;
    const text = Buffer.from(u).toString("base64");
    sent.push(text);
    void hub.edit(conn, text);
  });
  const hear = async () => {
    for (const m of inbox.splice(0)) {
      if (m.t === "hello")
        Y.applyUpdate(doc, new Uint8Array(Buffer.from(m.state, "base64")), "remote");
      else if (m.t === "update")
        Y.applyUpdate(doc, new Uint8Array(Buffer.from(m.u, "base64")), "remote");
    }
  };
  return { doc, text: () => doc.getText(DOC_TEXT), hear, sent };
}

suite("documents edited together, against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const settings = createTestSettings();
  let workspaceId = "";
  let root: string;
  let artifacts: ReturnType<typeof createArtifactStore>;
  let drive: ReturnType<typeof createDrive>;
  let docs: ReturnType<typeof createDocs>;
  let hub: ReturnType<typeof createDocHub>;
  const actor = (userId: string) => ({ userId, workspaceId }) as never;
  const wait = async (done: () => boolean | Promise<boolean>) => {
    await waitFor(done, { timeoutMs: 2_000, intervalMs: 20 }).catch(() => {});
  };

  /** A socket that keeps what it is sent. */
  const open = async (who: string, docId: string, theHub = hub, theDocs = docs) => {
    const inbox: DocServerMessage[] = [];
    const closed: number[] = [];
    const { role } = await theDocs.access(actor(who), docId);
    const conn: DocConn = {
      id: uuidv7(),
      docId,
      actor: actor(who),
      name: who,
      role,
      limit: createDocLimiter({ edit: 1000, aware: 1000 }),
      socket: {
        send: (text) => void inbox.push(JSON.parse(text) as DocServerMessage),
        close: (code) => void closed.push(code),
      },
    };
    await theHub.join(conn, workspaceId);
    const c = client(theHub, conn, inbox);
    await c.hear();
    return { conn, inbox, closed, ...c };
  };
  const rowsOf = (docId: string) =>
    db.select().from(docUpdate).where(eq(docUpdate.nodeId, docId)).orderBy(asc(docUpdate.seq));
  const persisted = async (docId: string) => {
    const doc = new Y.Doc();
    for (const r of await rowsOf(docId)) Y.applyUpdate(doc, r.update);
    return doc.getText(DOC_TEXT).toString();
  };
  const fails = (work: Promise<unknown>) =>
    work.then(
      () => "ok",
      (e: { code?: string }) => e.code ?? String(e),
    );
  /** A document of A's, shared with B as an editor and with C as a reader. */
  const shared = async (name: string, content = "") => {
    const node = await docs.create(actor(A), { name, content });
    await drive.setVisibility(actor(A), node.id, {
      visibility: "people",
      userIds: [B, C],
      editorIds: [B],
    });
    return node;
  };

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "docs-it-"));
    artifacts = createArtifactStore(db, root, settings.service);
    drive = createDrive(db, { artifacts });
    docs = createDocs(db, { drive, artifacts, actorOf: async (userId) => actor(userId) });
    hub = createDocHub({ snapshotMs: 60_000 });
    hub.bind(docs);
    drive.useDocs({
      write: async (a, node, text) => {
        if (!(await docs.isDoc(node.id))) return false;
        await docs.replaceText(a, node.id, text, "write");
        return true;
      },
      changed: () => void hub.recheck(),
    });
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
    const [ws] = await db
      .select({ id: workspace.id })
      .from(workspace)
      .orderBy(asc(workspace.createdAt), asc(workspace.id))
      .limit(1);
    workspaceId = ws!.id;
    await db.insert(workspaceMember).values(
      ids.map((userId) => ({
        workspaceId,
        userId,
        role: "member" as const,
        status: "active" as const,
      })),
    );
  });
  afterAll(async () => {
    hub.stop();
    await db.delete(driveNode).where(inArray(driveNode.ownerUserId, ids));
    await db.delete(workspaceMember).where(inArray(workspaceMember.userId, ids));
    await cleanupTestUsers(db, ids);
    await rm(root, { recursive: true, force: true });
  });

  test("a document starts with its text, and its name ends in .md", async () => {
    const node = await docs.create(actor(A), { name: "Plan", content: "# Plan\n" });
    expect(node.name).toBe("Plan.md");
    expect(await docs.isDoc(node.id)).toBe(true);
    expect(await persisted(node.id)).toBe("# Plan\n");
    expect((await drive.readText(actor(A), node.id)).text).toBe("# Plan\n");
    expect(await fails(docs.create(actor(A), { name: "plan.MD" }))).toBe("NAME_TAKEN");
    // A text file becomes a document and keeps its text.
    const plain = (await drive.writeText(actor(A), { name: "notes.txt", content: "old notes" }))
      .node;
    expect(await docs.isDoc(plain.id)).toBe(false);
    await docs.convert(actor(A), plain.id);
    expect(await persisted(plain.id)).toBe("old notes");
    const pic = await drive.uploadFile(actor(A), {
      fileName: "p.png",
      mimeType: "image/png",
      body: new Blob([new Uint8Array([1, 2, 3])]).stream(),
    });
    expect(await fails(docs.convert(actor(A), pic.id))).toBe("NOT_FILE");
  });

  test("two people typing at once both keep what they wrote, on both screens and in the database", async () => {
    const node = await shared("Together", "Start.");
    const a = await open(A, node.id);
    const b = await open(B, node.id);
    expect(a.text().toString()).toBe("Start.");
    // Both type before either has heard of the other.
    a.text().insert(0, "A:");
    b.text().insert(b.text().length, " B-end");
    await wait(
      async () =>
        hub.textOf(node.id)?.includes("A:") === true &&
        hub.textOf(node.id)?.includes("B-end") === true,
    );
    await a.hear();
    await b.hear();
    expect(a.text().toString()).toBe("A:Start. B-end");
    expect(b.text().toString()).toBe(a.text().toString());
    expect(hub.textOf(node.id)).toBe("A:Start. B-end");
    await wait(async () => (await persisted(node.id)) === "A:Start. B-end");
    expect(await persisted(node.id)).toBe("A:Start. B-end");
    // A third person opening later starts from everything.
    const late = await open(B, node.id);
    expect(late.text().toString()).toBe("A:Start. B-end");
  });

  test("a reader gets the text and every change but cannot send one", async () => {
    const node = await shared("Read only", "Hello");
    const writer = await open(B, node.id);
    const reader = await open(C, node.id);
    expect(reader.conn.role).toBe("read");
    writer.text().insert(5, " there");
    await wait(() => reader.inbox.some((m) => m.t === "update"));
    await reader.hear();
    expect(reader.text().toString()).toBe("Hello there");
    reader.inbox.length = 0;
    reader.text().insert(0, "VANDAL ");
    await wait(() => reader.inbox.some((m) => m.t === "error"));
    expect(reader.inbox).toContainEqual({ t: "error", code: "READ_ONLY" });
    expect(await persisted(node.id)).toBe("Hello there");
    expect(hub.textOf(node.id)).toBe("Hello there");
  });

  test("who may edit: the owner and the editors it was shared with; the workspace only reads; a private one is not found", async () => {
    const node = await docs.create(actor(A), { name: "Access", content: "x" });
    expect(await fails(docs.access(actor(B), node.id))).toBe("NOT_FOUND");
    expect((await docs.access(actor(A), node.id)).role).toBe("edit");
    await drive.setVisibility(actor(A), node.id, { visibility: "workspace" });
    expect((await docs.access(actor(B), node.id)).role).toBe("read");
    await drive.setVisibility(actor(A), node.id, {
      visibility: "people",
      userIds: [B, C],
      editorIds: [B],
    });
    expect((await docs.access(actor(B), node.id)).role).toBe("edit");
    expect((await docs.access(actor(C), node.id)).role).toBe("read");
    // An editor must be one of the people chosen, and only a list of people has editors.
    expect(
      await fails(
        drive.setVisibility(actor(A), node.id, {
          visibility: "people",
          userIds: [B],
          editorIds: [C],
        }),
      ),
    ).toBe("BAD_SHARE");
    expect(
      await fails(
        drive.setVisibility(actor(A), node.id, { visibility: "workspace", editorIds: [B] }),
      ),
    ).toBe("BAD_SHARE");
    // A plain file is not a document.
    const plain = (await drive.writeText(actor(A), { name: "plain.txt", content: "p" })).node;
    expect(await fails(docs.access(actor(A), plain.id))).toBe("NOT_FOUND");
  });

  test("taking the share back closes the socket of the person who lost it, and demoting an editor reopens theirs", async () => {
    const node = await shared("Revoked", "text");
    const b = await open(B, node.id);
    const c = await open(C, node.id);
    await drive.setVisibility(actor(A), node.id, {
      visibility: "people",
      userIds: [B],
      editorIds: [],
    });
    await hub.recheck();
    expect(c.closed).toEqual([DOC_CLOSE.noAccess]);
    expect(b.closed).toEqual([DOC_CLOSE.reopen]);
    // B opens it again with the right it has now (read), and then the document is deleted.
    const again = await open(B, node.id);
    expect(again.conn.role).toBe("read");
    await drive.remove(actor(A), node.id);
    await hub.recheck();
    expect(again.closed).toEqual([DOC_CLOSE.noAccess]);
  });

  test("garbage and oversized edits are refused, and the document stays as it was", async () => {
    const node = await shared("Strict", "safe");
    const b = await open(B, node.id);
    b.inbox.length = 0;
    await hub.edit(b.conn, Buffer.from([255, 255, 255, 1, 2, 3]).toString("base64"));
    await hub.edit(b.conn, Buffer.alloc(MAX_UPDATE_BYTES + 1, 1).toString("base64"));
    await hub.edit(b.conn, "");
    expect(b.inbox.filter((m) => m.t === "error").map((m) => (m as { code: string }).code)).toEqual(
      ["INVALID", "TOO_LARGE", "TOO_LARGE"],
    );
    expect(await persisted(node.id)).toBe("safe");
    expect(hub.textOf(node.id)).toBe("safe");
    // Past the size of text a document may hold: refused for everyone and the sender starts again from what is kept.
    const big = new Y.Doc();
    Y.applyUpdate(big, Y.encodeStateAsUpdate(b.doc));
    const before = Y.encodeStateVector(big);
    big.getText(DOC_TEXT).insert(0, "x".repeat(MAX_DOC_BYTES));
    b.inbox.length = 0;
    await hub.edit(b.conn, Buffer.from(Y.encodeStateAsUpdate(big, before)).toString("base64"));
    expect(b.inbox.some((m) => m.t === "error" && m.code === "TOO_LARGE")).toBe(true);
    expect(await persisted(node.id)).toBe("safe");
  });

  test("the file holds the latest text a moment after the last edit, and a revision is kept", async () => {
    const node = await shared("Snapshot", "one");
    const b = await open(B, node.id);
    b.text().insert(3, " two");
    await wait(() => hub.textOf(node.id) === "one two");
    await hub.snapshotAll(true);
    expect((await drive.readText(actor(A), node.id)).text).toBe("one two");
    const revs = await db
      .select()
      .from(docRevision)
      .where(eq(docRevision.nodeId, node.id))
      .orderBy(asc(docRevision.number));
    expect(revs.map((r) => r.content)).toContain("one two");
    // The file is the owner's artifact, not the editor's, so it counts against the owner's storage.
    const [row] = await db.select().from(driveNode).where(eq(driveNode.id, node.id));
    expect(row!.sizeBytes).toBe(7);
  });

  test("a bot's write goes in as an edit: what a person typed meanwhile is kept, and the people there see it", async () => {
    const node = await shared("Bot writes", "Title\n\nbody");
    const b = await open(B, node.id);
    b.text().insert(0, "[B] ");
    await wait(() => hub.textOf(node.id) === "[B] Title\n\nbody");
    // The bot (the owner) rewrites the end of the document.
    await drive.writeText(actor(A), {
      name: "Bot writes.md",
      content: "[B] Title\n\nbody, rewritten by a bot",
    });
    await wait(() => hub.textOf(node.id) === "[B] Title\n\nbody, rewritten by a bot");
    await b.hear();
    expect(b.text().toString()).toBe("[B] Title\n\nbody, rewritten by a bot");
    expect(await persisted(node.id)).toBe("[B] Title\n\nbody, rewritten by a bot");
    expect((await drive.readText(actor(A), node.id)).text).toBe(
      "[B] Title\n\nbody, rewritten by a bot",
    );
    // Nothing changed: no update is made.
    const count = (await rowsOf(node.id)).length;
    await drive.writeText(actor(A), {
      name: "Bot writes.md",
      content: "[B] Title\n\nbody, rewritten by a bot",
    });
    expect((await rowsOf(node.id)).length).toBe(count);
  });

  test("a long run of edits is folded into one, and the document is the same after", async () => {
    const node = await shared("Many edits", "");
    const b = await open(B, node.id);
    for (let i = 0; i < 230; i++) b.text().insert(b.text().length, `${i % 10}`);
    await wait(() => (hub.textOf(node.id)?.length ?? 0) === 230);
    const text = hub.textOf(node.id)!;
    await hub.snapshotAll(true);
    expect((await rowsOf(node.id)).length).toBeLessThan(5);
    expect(await persisted(node.id)).toBe(text);
    const fresh = await open(C, node.id);
    expect(fresh.text().toString()).toBe(text);
  });

  test("an earlier text can be put back as a new edit, and nothing is lost", async () => {
    const node = await docs.create(actor(A), { name: "History", content: "first" });
    await docs.replaceText(actor(A), node.id, "second");
    await docs.replaceText(actor(A), node.id, "third");
    const list = await docs.revisions(actor(A), node.id);
    expect(list.map((r) => r.number)).toEqual([3, 2, 1]);
    expect((await docs.revision(actor(A), node.id, 1)).content).toBe("first");
    await docs.restoreRevision(actor(A), node.id, 1);
    expect(await persisted(node.id)).toBe("first");
    expect((await drive.readText(actor(A), node.id)).text).toBe("first");
    // The text it replaced stays among the revisions.
    expect((await docs.revisions(actor(A), node.id)).length).toBe(4);
    expect(await fails(docs.restoreRevision(actor(A), node.id, 99))).toBe("NOT_FOUND");
  });

  test("an edit on one server reaches the sockets of another, and where a person is travels with it", async () => {
    const node = await shared("Two servers", "shared");
    // A second process: its own hub and service on the same database, linked to the first the way the NOTIFY channel links them.
    const docsB = createDocs(db, { drive, artifacts, actorOf: async (userId) => actor(userId) });
    const hubB = createDocHub({ snapshotMs: 60_000 });
    hubB.bind(docsB);
    hub.link({ send: (m) => queueMicrotask(() => hubB.receive(JSON.parse(JSON.stringify(m)))) });
    hubB.link({ send: (m) => queueMicrotask(() => hub.receive(JSON.parse(JSON.stringify(m)))) });
    try {
      const a = await open(A, node.id);
      const c = await open(C, node.id, hubB, docsB);
      a.text().insert(6, " across");
      await wait(() => c.inbox.some((m) => m.t === "update"));
      await c.hear();
      expect(c.text().toString()).toBe("shared across");
      // A position is carried as it is, and is dropped when it is too large.
      c.inbox.length = 0;
      hub.aware(a.conn, "AAAA");
      await wait(() => c.inbox.some((m) => m.t === "aware"));
      expect(c.inbox).toContainEqual({ t: "aware", a: "AAAA", from: a.conn.id });
      c.inbox.length = 0;
      hub.aware(a.conn, "x".repeat(5_000));
      hub.aware(a.conn, "BBBB");
      await wait(() => c.inbox.some((m) => m.t === "aware"));
      expect(c.inbox).toEqual([{ t: "aware", a: "BBBB", from: a.conn.id }]);
    } finally {
      hub.link(undefined);
      hubB.stop();
    }
  });

  test("an edit of another server that is announced late is not lost when someone here types first", async () => {
    const node = await shared("Late news", "shared");
    const docsB = createDocs(db, { drive, artifacts, actorOf: async (userId) => actor(userId) });
    const hubB = createDocHub({ snapshotMs: 60_000 });
    hubB.bind(docsB);
    // The other server keeps the edit, and what it announces has not arrived.
    const announced: unknown[] = [];
    hubB.link({ send: (m) => void announced.push(JSON.parse(JSON.stringify(m))) });
    try {
      const a = await open(A, node.id);
      const reader = await open(C, node.id);
      const b = await open(B, node.id, hubB, docsB);
      b.text().insert(0, "[there] ");
      await wait(() => announced.length > 0);
      a.text().insert(6, " [here]");
      await wait(async () => (await persisted(node.id)) === "[there] shared [here]");
      await wait(() => hub.textOf(node.id) === "[there] shared [here]");
      expect(hub.textOf(node.id)).toBe("[there] shared [here]");
      await a.hear();
      await reader.hear();
      expect(a.text().toString()).toBe("[there] shared [here]");
      expect(reader.text().toString()).toBe("[there] shared [here]");
      // The news arrives at last, and changes nothing.
      hub.receive(announced[0]);
      expect(hub.textOf(node.id)).toBe("[there] shared [here]");
    } finally {
      hubB.stop();
    }
  });

  test("over a real socket: two people edit, a reader is refused, and a stranger cannot connect", async () => {
    const node = await shared("Sockets", "wire");
    const access = createIdentityAccess(
      {
        api: {
          async getSession({ headers }) {
            const id = headers.get("x-test-user");
            return id ? { user: { id } } : null;
          },
        },
      },
      async () => ({ isAdmin: false, workspaceId }),
    );
    const app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      drive: { access, drive, docs, hub },
      webOrigin: "http://web.test",
      desktopOrigins: [],
      drain: () => {},
    }).listen(0);
    const port = app.server!.port;
    const connect = (as: string | null, origin = "http://web.test") =>
      new Promise<{ ws: WebSocket; got: DocServerMessage[]; closed: Promise<number> }>(
        (resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/api/drive/${node.id}/doc/live`, {
            headers: { ...(as ? { "x-test-user": as } : {}), origin },
          } as never);
          const got: DocServerMessage[] = [];
          const closed = new Promise<number>((r) => ws.addEventListener("close", (e) => r(e.code)));
          ws.addEventListener("message", (e) =>
            got.push(JSON.parse(String(e.data)) as DocServerMessage),
          );
          ws.addEventListener("open", () => resolve({ ws, got, closed }));
          ws.addEventListener("error", () => reject(new Error("refused")));
        },
      );
    try {
      const a = await connect(A);
      const b = await connect(B);
      await wait(() => a.got.some((m) => m.t === "hello") && b.got.some((m) => m.t === "hello"));
      expect(a.got[0]).toMatchObject({ t: "hello", role: "edit" });
      const docA = new Y.Doc();
      Y.applyUpdate(
        docA,
        new Uint8Array(Buffer.from((a.got[0] as { state: string }).state, "base64")),
      );
      const before = Y.encodeStateVector(docA);
      docA.getText(DOC_TEXT).insert(0, "over ");
      a.ws.send(
        JSON.stringify({
          t: "update",
          u: Buffer.from(Y.encodeStateAsUpdate(docA, before)).toString("base64"),
        }),
      );
      await wait(() => b.got.some((m) => m.t === "update"));
      expect(b.got.some((m) => m.t === "update")).toBe(true);
      await wait(async () => (await persisted(node.id)) === "over wire");
      expect(await persisted(node.id)).toBe("over wire");
      // A reader's edit is refused over the same socket.
      const c = await connect(C);
      await wait(() => c.got.some((m) => m.t === "hello"));
      expect(c.got[0]).toMatchObject({ role: "read" });
      c.ws.send(
        JSON.stringify({
          t: "update",
          u: Buffer.from(Y.encodeStateAsUpdate(docA, before)).toString("base64"),
        }),
      );
      await wait(() => c.got.some((m) => m.t === "error"));
      expect(c.got).toContainEqual({ t: "error", code: "READ_ONLY" });
      // A frame that is not an edit or a position is refused and nothing else happens.
      a.got.length = 0;
      a.ws.send(JSON.stringify({ t: "drop-table" }));
      await wait(() => a.got.some((m) => m.t === "error"));
      expect(a.got).toContainEqual({ t: "error", code: "INVALID" });
      // Someone with no access, a missing person and a page of another site never get a document.
      const d = await connect("someone-else");
      expect(await d.closed).toBe(DOC_CLOSE.noAccess);
      await expect(connect(null)).rejects.toThrow();
      await expect(connect(A, "http://evil.test")).rejects.toThrow();
      for (const s of [a, b, c]) s.ws.close();
    } finally {
      app.server?.stop(true);
    }
  });
});
