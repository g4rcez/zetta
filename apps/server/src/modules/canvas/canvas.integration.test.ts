// The creative canvas through the API and a real socket (docs/decisions/creative-canvas.md), against Postgres. Run with ZETTA_TEST_DB=embedded.
import {
  CANVAS_CLOSE,
  CANVAS_LIMITS,
  type CanvasNodeKind,
  type CanvasServerMessage,
} from "@zetta/core/canvas";
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, tenant } from "@zetta/db";
import { eq, inArray } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { canvasNode } from "@zetta/db/schema/canvas";
import { attachment } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { workspace, workspaceMember } from "@zetta/db/schema/workspaces";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess } from "../identity/access";
import { createCanvasHub } from "./live";
import { createCanvases } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const OWNER = `cv-owner-${tag}`;
const ADMIN = `cv-admin-${tag}`;
const VIEWER = `cv-viewer-${tag}`;
const EDITOR = `cv-editor-${tag}`;
const OUTSIDER = `cv-outsider-${tag}`;
const ALL = [OWNER, ADMIN, VIEWER, EDITOR, OUTSIDER];
// A 1x1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

type Msg = CanvasServerMessage & Record<string, unknown>;

suite("the creative canvas, against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  let workspaceId = "";
  const access = createIdentityAccess(
    {
      api: {
        async getSession({ headers }) {
          const id = headers.get("x-test-user");
          return id ? { user: { id } } : null;
        },
      },
    },
    async (userId) => ({ isAdmin: userId === ADMIN, workspaceId }),
  );
  const hub = createCanvasHub({ delayMs: 0 });
  const canvases = createCanvases(db, { hub });
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    canvas: { access, canvases, hub },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  let root = "";
  let port = 0;
  /** Every socket a test opens, so the ones a test leaves open are closed before the server stops. */
  const opened: WebSocket[] = [];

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
  const json = async <T>(res: Response) => (await res.json()) as T;
  const create = async (as: string, title = "Board") =>
    await json<{ id: string; version: number }>(await call(as, "POST", "/api/canvases", { title }));
  const share = (
    as: string,
    id: string,
    version: number,
    visibility: string,
    people?: { userId: string; role: string }[],
    teamRole?: string,
  ) =>
    call(as, "PUT", `/api/canvases/${id}/sharing`, {
      expectedVersion: version,
      visibility,
      people,
      teamRole,
    });
  const status = async (as: string, id: string) =>
    (await call(as, "GET", `/api/canvases/${id}`)).status;

  /** A socket as a browser opens it, with the person's name in the header the test session reads. */
  function open(as: string, id: string, origin = "http://web.test") {
    const inbox: Msg[] = [];
    let closed: number | undefined;
    const waiting: (() => void)[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/canvases/${id}/live`, {
      headers: { "x-test-user": as, origin },
    } as never);
    opened.push(ws);
    ws.onmessage = (e) => {
      inbox.push(JSON.parse(String(e.data)) as Msg);
      for (const w of waiting.splice(0)) w();
    };
    ws.onclose = (e) => {
      closed = e.code;
      for (const w of waiting.splice(0)) w();
    };
    const until = async <T>(pick: () => T | undefined, ms = 4000): Promise<T> => {
      const end = Date.now() + ms;
      for (;;) {
        const found = pick();
        if (found !== undefined) return found;
        if (Date.now() > end)
          throw new Error(`timed out; inbox: ${JSON.stringify(inbox).slice(0, 600)}`);
        await new Promise<void>((r) => {
          waiting.push(r);
          setTimeout(r, 50);
        });
      }
    };
    return {
      inbox,
      closedWith: () => closed,
      ws,
      send: (m: object) => ws.send(JSON.stringify(m)),
      hello: () => until(() => inbox.find((m) => m.type === "hello")),
      next: (type: string, pred: (m: Msg) => boolean = () => true, from = 0) =>
        until(() => inbox.slice(from).find((m) => m.type === type && pred(m))),
      closed: () => until(() => closed),
      close: () => ws.close(),
    };
  }
  const note = (
    id = uuidv7(),
    over: Partial<{
      kind: CanvasNodeKind;
      refId: string | null;
      x: number;
      parentId: string | null;
      data: Record<string, unknown>;
    }> = {},
  ) => ({
    id,
    kind: "note" as CanvasNodeKind,
    refId: null as string | null,
    x: 10,
    y: 20,
    w: 200,
    h: 100,
    z: 0,
    parentId: null as string | null,
    data: { text: "hello" } as Record<string, unknown>,
    ...over,
  });

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "zetta-canvas-"));
    process.env.ZETTA_ATTACHMENTS_ROOT = root;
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
    const [first] = await db
      .select({ id: workspace.id })
      .from(workspace)
      .orderBy(workspace.createdAt)
      .limit(1);
    workspaceId = first!.id;
    await db.insert(workspaceMember).values(
      ALL.map((userId) => ({
        workspaceId,
        userId,
        role: userId === ADMIN ? ("admin" as const) : ("member" as const),
        status: "active" as const,
      })),
    );
    // Bound to 127.0.0.1 itself, not every address: with the default (all addresses) macOS can hand out a port on which another program on
    // this computer already listens on 127.0.0.1, and that program, not this server, would then answer the requests aimed at 127.0.0.1.
    app.listen({ port: 0, hostname: "127.0.0.1" });
    port = app.server!.port!;
  });
  afterAll(async () => {
    for (const ws of opened) ws.close();
    hub.stop();
    // The server itself, not `app.stop()`: that one waits on the app's own shutdown work and never returns inside a test.
    app.server?.stop(true);
    await cleanupTestUsers(db, ALL);
    await rm(root, { recursive: true, force: true });
  }, 30_000);

  test("a person makes, lists, renames and deletes their canvases", async () => {
    const made = await create(OWNER, "  First board  ");
    const list = await json<{
      items: { id: string; title: string; role: string; nodes: number }[];
    }>(await call(OWNER, "GET", "/api/canvases?scope=mine"));
    expect(list.items.find((c) => c.id === made.id)).toMatchObject({
      title: "First board",
      role: "owner",
      nodes: 0,
    });
    expect((await call(OWNER, "POST", "/api/canvases", { title: "  " })).status).toBe(400);
    const renamed = await call(OWNER, "PATCH", `/api/canvases/${made.id}`, {
      title: "Renamed",
      expectedVersion: made.version,
    });
    expect(await json(renamed)).toMatchObject({ title: "Renamed", version: made.version + 1 });
    // A second change from the old version is a conflict, not a silent overwrite.
    const stale = await call(OWNER, "PATCH", `/api/canvases/${made.id}`, {
      title: "Late",
      expectedVersion: made.version,
    });
    expect(stale.status).toBe(409);
    const found = await call(OWNER, "GET", "/api/canvases?q=renam");
    expect((await json<{ items: unknown[] }>(found)).items).toHaveLength(1);
    expect((await call(OWNER, "DELETE", `/api/canvases/${made.id}`)).status).toBe(200);
    expect(await status(OWNER, made.id)).toBe(404);
  });

  test("a private canvas is closed to everyone but its owner, administrators included", async () => {
    const { id } = await create(OWNER);
    expect(await status(OWNER, id)).toBe(200);
    for (const other of [ADMIN, VIEWER, OUTSIDER]) expect(await status(other, id)).toBe(404);
    const theirs = await json<{ items: { id: string }[] }>(
      await call(ADMIN, "GET", "/api/canvases"),
    );
    expect(theirs.items.map((c) => c.id)).not.toContain(id);
  });

  test("sharing with people gives each a role; only the owner (or an administrator) manages it", async () => {
    const { id, version } = await create(OWNER);
    const res = await share(OWNER, id, version, "people", [
      { userId: VIEWER, role: "view" },
      { userId: EDITOR, role: "edit" },
    ]);
    expect(res.status).toBe(200);
    expect(await status(VIEWER, id)).toBe(200);
    expect(await status(EDITOR, id)).toBe(200);
    expect(await status(OUTSIDER, id)).toBe(404);
    const snap = (as: string) =>
      call(as, "GET", `/api/canvases/${id}`).then((r) => json<{ role: string }>(r));
    expect((await snap(VIEWER)).role).toBe("view");
    expect((await snap(EDITOR)).role).toBe("edit");
    // Someone who can only look cannot read or change the sharing.
    expect((await call(VIEWER, "GET", `/api/canvases/${id}/sharing`)).status).toBe(403);
    expect((await share(EDITOR, id, version + 1, "team")).status).toBe(403);
    const read = await json<{ people: { items: { userId: string; role: string }[] } }>(
      await call(OWNER, "GET", `/api/canvases/${id}/sharing`),
    );
    expect(read.people.items.map((p) => `${p.userId}:${p.role}`).sort()).toEqual(
      [`${EDITOR}:edit`, `${VIEWER}:view`].sort(),
    );
    // Not a member of the workspace, or an empty list, is refused.
    expect(
      (await share(OWNER, id, version + 1, "people", [{ userId: "nobody", role: "view" }])).status,
    ).toBe(400);
    expect((await share(OWNER, id, version + 1, "people", [])).status).toBe(400);
    // Narrowing it to private takes the access away.
    expect((await share(OWNER, id, version + 1, "private")).status).toBe(200);
    expect(await status(VIEWER, id)).toBe(404);
  });

  test("a team canvas opens to everyone with the team role, and an administrator manages a canvas that is not private", async () => {
    const { id, version } = await create(OWNER);
    expect((await share(OWNER, id, version, "team", undefined, "edit")).status).toBe(200);
    const role = async (as: string) =>
      (await json<{ role: string }>(await call(as, "GET", `/api/canvases/${id}`))).role;
    expect(await role(OUTSIDER)).toBe("edit");
    expect(await role(ADMIN)).toBe("owner");
    const shared = await json<{ items: { id: string; role: string }[] }>(
      await call(OUTSIDER, "GET", "/api/canvases?scope=shared"),
    );
    expect(shared.items.find((c) => c.id === id)?.role).toBe("edit");
    const mine = await json<{ items: { id: string }[] }>(
      await call(OUTSIDER, "GET", "/api/canvases?scope=mine"),
    );
    expect(mine.items.map((c) => c.id)).not.toContain(id);
    expect(
      (
        await call(ADMIN, "PATCH", `/api/canvases/${id}`, {
          title: "By admin",
          expectedVersion: version + 1,
        })
      ).status,
    ).toBe(200);
  });

  test("a socket opens with the role of the person, and a viewer cannot write over it", async () => {
    const { id, version } = await create(OWNER);
    await share(OWNER, id, version, "people", [
      { userId: VIEWER, role: "view" },
      { userId: EDITOR, role: "edit" },
    ]);
    const viewer = open(VIEWER, id);
    expect(await viewer.hello()).toMatchObject({ role: "view" });
    viewer.send({ type: "node.put", node: note() });
    const refused = await viewer.next("error");
    expect(refused).toMatchObject({ code: "READ_ONLY" });
    expect(await db.select().from(canvasNode).where(eq(canvasNode.canvasId, id))).toHaveLength(0);
    viewer.close();
    // Someone with no access is told so with the close code that stops a client reconnecting.
    const outsider = open(OUTSIDER, id);
    expect(await outsider.closed()).toBe(CANVAS_CLOSE.noAccess);
    // An upgrade from another site is refused.
    const foreign = open(OWNER, id, "http://evil.test");
    expect(await foreign.closed()).toBeDefined();
    expect(foreign.inbox.find((m) => m.type === "hello")).toBeUndefined();
  });

  test("a change by one person reaches the other, in order, and a drag is shown but never saved", async () => {
    const { id, version } = await create(OWNER);
    await share(OWNER, id, version, "people", [{ userId: EDITOR, role: "edit" }]);
    const a = open(OWNER, id);
    const b = open(EDITOR, id);
    expect(await a.hello()).toMatchObject({ role: "owner", seq: 0 });
    await b.hello();
    // Both are listed on the board, with a colour each.
    const people = await a.next("presence", (m) => (m.people as unknown[]).length === 2);
    expect(
      (people.people as { userId: string; color: string }[]).map((p) => p.userId).sort(),
    ).toEqual([EDITOR, OWNER].sort());
    const nodeId = uuidv7();
    a.send({ type: "node.put", node: note(nodeId) });
    const put = await b.next("change", (m) => (m.change as { op: string }).op === "node.put");
    expect(put).toMatchObject({
      seq: 1,
      by: OWNER,
      change: { node: { id: nodeId, rev: 1, data: { text: "hello" } } },
    });
    // The writer gets its own change back, with the revision the server gave it.
    expect(await a.next("change")).toMatchObject({ seq: 1 });
    // A drag goes to the others only and writes nothing.
    a.send({ type: "node.move", moves: [{ id: nodeId, x: 50, y: 60 }], final: false });
    expect(await b.next("drag")).toMatchObject({
      by: OWNER,
      moves: [{ id: nodeId, x: 50, y: 60 }],
    });
    expect(a.inbox.find((m) => m.type === "drag")).toBeUndefined();
    expect((await db.select().from(canvasNode).where(eq(canvasNode.id, nodeId)))[0]).toMatchObject({
      x: 10,
      y: 20,
    });
    // The drop saves it.
    a.send({ type: "node.move", moves: [{ id: nodeId, x: 50, y: 60 }], final: true });
    expect(
      await b.next("change", (m) => (m.change as { op: string }).op === "node.move"),
    ).toMatchObject({
      seq: 2,
      change: { moves: [{ id: nodeId, x: 50, y: 60, rev: 2 }] },
    });
    expect((await db.select().from(canvasNode).where(eq(canvasNode.id, nodeId)))[0]).toMatchObject({
      x: 50,
      y: 60,
      rev: 2,
    });
    // A cursor is shown and never saved.
    b.send({ type: "cursor", x: 5, y: 6 });
    const seen = await a.next("presence", (m) =>
      (m.people as { userId: string; cursor: unknown }[]).some(
        (p) => p.userId === EDITOR && p.cursor !== null,
      ),
    );
    expect(seen).toBeDefined();
    const snapshot = await json<{ canvas: { seq: number }; nodes: unknown[] }>(
      await call(OWNER, "GET", `/api/canvases/${id}`),
    );
    expect(snapshot.canvas.seq).toBe(2);
    expect(snapshot.nodes).toHaveLength(1);
    a.close();
    b.close();
  });

  test("a wire means what the two ends are, a node cannot be taken over from another canvas, and a removed node takes its wires", async () => {
    const one = await create(OWNER, "One");
    const two = await create(OWNER, "Two");
    const a = open(OWNER, one.id);
    await a.hello();
    const img = uuidv7();
    const chat = uuidv7();
    const frame = uuidv7();
    const child = uuidv7();
    a.send({ type: "node.put", node: note(img, { kind: "note" }) });
    a.send({ type: "node.put", node: note(chat, { kind: "chat", refId: uuidv7(), data: {} }) });
    a.send({ type: "node.put", node: note(frame, { kind: "frame", data: {} }) });
    a.send({ type: "node.put", node: note(child, { kind: "note", parentId: frame }) });
    await a.next("change", (m) => m.seq === 4);
    const edgeId = uuidv7();
    // The client says "link"; the board knows a note into a chat is a reference.
    a.send({
      type: "edge.put",
      edge: {
        id: edgeId,
        source: img,
        sourceHandle: null,
        target: chat,
        targetHandle: null,
        kind: "link",
      },
    });
    expect(
      await a.next("change", (m) => (m.change as { op: string }).op === "edge.put"),
    ).toMatchObject({
      change: { edge: { id: edgeId, kind: "reference" } },
    });
    // A wire to itself, or to a frame, is refused. Each refusal is waited for after the point where its message was sent.
    const refused = async (message: object) => {
      const mark = a.inbox.length;
      a.send(message);
      return a.next("error", () => true, mark);
    };
    const edge = (target: string) => ({
      type: "edge.put",
      edge: {
        id: uuidv7(),
        source: img,
        sourceHandle: null,
        target,
        targetHandle: null,
        kind: "link",
      },
    });
    expect((await refused(edge(img))).code).toBe("INVALID");
    expect((await refused(edge(frame))).code).toBe("INVALID");
    // The same node id sent for another canvas does not move or change the first one.
    const b = open(OWNER, two.id);
    await b.hello();
    b.send({ type: "node.put", node: note(img, { x: 999 }) });
    expect((await b.next("error")).code).toBe("INVALID");
    expect((await db.select().from(canvasNode).where(eq(canvasNode.id, img)))[0]).toMatchObject({
      x: 10,
    });
    // A node cannot sit in something that is not a frame.
    expect(
      (await refused({ type: "node.put", node: note(uuidv7(), { parentId: chat }) })).code,
    ).toBe("INVALID");
    // Removing a node takes its wires; removing a frame frees what sat in it.
    a.send({ type: "node.remove", ids: [img] });
    expect(
      await a.next("change", (m) => (m.change as { op: string }).op === "node.remove"),
    ).toMatchObject({
      change: { ids: [img], edgeIds: [edgeId] },
    });
    a.send({ type: "node.remove", ids: [frame] });
    await a.next("change", (m) => (m.change as { ids?: string[] }).ids?.[0] === frame);
    expect((await db.select().from(canvasNode).where(eq(canvasNode.id, child)))[0]).toMatchObject({
      parentId: null,
    });
    a.close();
    b.close();
  });

  test("a canvas holds at most so many nodes, and a note at most so much text", async () => {
    const { id } = await create(OWNER);
    const actor = { userId: OWNER, isAdmin: false, workspaceId };
    await tenant.run(workspaceId, async () => {
      await db.insert(canvasNode).values(
        Array.from({ length: CANVAS_LIMITS.nodes }, () => ({
          canvasId: id,
          kind: "note" as const,
          id: uuidv7(),
        })),
      );
      await expect(
        canvases.apply(actor, id, { type: "node.put", node: note() }),
      ).rejects.toMatchObject({ code: "LIMIT" });
      await db.delete(canvasNode).where(eq(canvasNode.canvasId, id));
      const big = {
        type: "node.put" as const,
        node: note(uuidv7(), { data: { text: "x".repeat(CANVAS_LIMITS.noteBytes + 10) } }),
      };
      await expect(canvases.apply(actor, id, big)).rejects.toMatchObject({ code: "TOO_LARGE" });
    });
  });

  test("a picture dropped on a board is stored once and shown to whoever may see the board; other files are refused", async () => {
    const { id, version } = await create(OWNER);
    await share(OWNER, id, version, "people", [{ userId: VIEWER, role: "view" }]);
    const up = await call(OWNER, "POST", `/api/canvases/${id}/assets`, {
      name: "dot.png",
      mimeType: "image/png",
      dataBase64: PNG,
    });
    expect(up.status).toBe(201);
    const asset = await json<{ id: string }>(up);
    const content = await call(VIEWER, "GET", `/api/canvases/${id}/assets/${asset.id}/content`);
    expect(content.status).toBe(200);
    expect(content.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await content.arrayBuffer()).length).toBeGreaterThan(8);
    expect(
      (await call(OUTSIDER, "GET", `/api/canvases/${id}/assets/${asset.id}/content`)).status,
    ).toBe(404);
    // Someone who can only look cannot add to the board.
    expect(
      (
        await call(VIEWER, "POST", `/api/canvases/${id}/assets`, {
          name: "dot.png",
          mimeType: "image/png",
          dataBase64: PNG,
        })
      ).status,
    ).toBe(403);
    // The bytes must be the picture the type says; and only pictures, for now.
    expect(
      (
        await call(OWNER, "POST", `/api/canvases/${id}/assets`, {
          name: "x.png",
          mimeType: "image/png",
          dataBase64: btoa("not a png at all"),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(OWNER, "POST", `/api/canvases/${id}/assets`, {
          name: "x.pdf",
          mimeType: "application/pdf",
          dataBase64: PNG,
        })
      ).status,
    ).toBe(400);
    // A node may point at the board's own pictures only.
    const other = await create(OWNER, "Other");
    const o = open(OWNER, other.id);
    await o.hello();
    o.send({
      type: "node.put",
      node: note(uuidv7(), { kind: "image", data: { assetId: asset.id } }),
    });
    expect((await o.next("error")).code).toBe("INVALID");
    o.close();
  });

  test("what is wired into a chat goes with the next message as fresh attachments for whoever sends; the sources stay on the board", async () => {
    const { id, version } = await create(OWNER);
    await share(OWNER, id, version, "people", [{ userId: VIEWER, role: "view" }]);
    const up = await json<{ id: string }>(
      await call(OWNER, "POST", `/api/canvases/${id}/assets`, {
        name: "mock.png",
        mimeType: "image/png",
        dataBase64: PNG,
      }),
    );
    const actor = { userId: OWNER, isAdmin: false, workspaceId };
    const picture = uuidv7();
    const brief = uuidv7();
    const empty = uuidv7();
    const memory = uuidv7();
    const chat = uuidv7();
    const put = (node: ReturnType<typeof note>) =>
      tenant.run(workspaceId, () => canvases.apply(actor, id, { type: "node.put", node }));
    await put(note(picture, { kind: "image", data: { assetId: up.id } }));
    await put(note(brief, { data: { text: "Make the header like the picture" } }));
    await put(note(empty, { data: { text: "   " } }));
    await put(note(memory, { kind: "memory", refId: uuidv7(), data: {} }));
    await put(note(chat, { kind: "chat", refId: uuidv7(), data: {} }));
    for (const source of [picture, brief, empty, memory])
      await tenant.run(workspaceId, () =>
        canvases.apply(actor, id, {
          type: "edge.put",
          edge: {
            id: uuidv7(),
            source,
            sourceHandle: null,
            target: chat,
            targetHandle: null,
            kind: "reference",
          },
        }),
      );
    const prepare = (as: string, skip?: string[]) =>
      call(as, "POST", `/api/canvases/${id}/nodes/${chat}/send-context`, skip ? { skip } : {}).then(
        (r) =>
          json<{
            attachmentIds: string[];
            memoryIds: string[];
            items: { nodeId: string; status: string; label: string }[];
          }>(r),
      );
    const first = await prepare(OWNER);
    const status = (r: typeof first, node: string) =>
      r.items.find((i) => i.nodeId === node)?.status;
    expect(status(first, picture)).toBe("sent");
    expect(status(first, brief)).toBe("sent");
    // A note with nothing in it, and memory the sender cannot read, are reported, not sent.
    expect(status(first, empty)).toBe("empty");
    expect(status(first, memory)).toBe("unavailable");
    expect(first.attachmentIds).toHaveLength(2);
    expect(first.memoryIds).toEqual([]);
    const rows = await db
      .select()
      .from(attachment)
      .where(inArray(attachment.id, first.attachmentIds));
    expect(rows.map((r) => r.ownerUserId)).toEqual([OWNER, OWNER]);
    expect(rows.every((r) => r.messageId === null)).toBe(true);
    const text = rows.find((r) => r.mimeType === "text/plain")!;
    expect(text.content).toBe("Make the header like the picture");
    // The picture is not copied: the new row points at the file the board already stores.
    expect(rows.find((r) => r.mimeType === "image/png")!.path).toBeTruthy();
    // Every send makes its own: an attachment is used up by its message, while the source stays.
    const second = await prepare(OWNER);
    expect(second.attachmentIds.some((a) => first.attachmentIds.includes(a))).toBe(false);
    expect(await db.select().from(canvasNode).where(eq(canvasNode.canvasId, id))).toHaveLength(5);
    // Someone who can only look prepares their own send, owned by them; `skip` leaves one thing out of this message.
    const theirs = await prepare(VIEWER, [brief]);
    expect(theirs.attachmentIds).toHaveLength(1);
    expect(status(theirs, brief)).toBeUndefined();
    const owned = await db
      .select()
      .from(attachment)
      .where(inArray(attachment.id, theirs.attachmentIds));
    expect(owned[0]!.ownerUserId).toBe(VIEWER);
    // Someone with no access gets nothing, and only a chat can be prepared.
    expect(
      (await call(OUTSIDER, "POST", `/api/canvases/${id}/nodes/${chat}/send-context`, {})).status,
    ).toBe(404);
    expect(
      (await call(OWNER, "POST", `/api/canvases/${id}/nodes/${picture}/send-context`, {})).status,
    ).toBe(400);
  });

  test("a chat takes at most so many things at once; the rest are reported", async () => {
    const { id } = await create(OWNER);
    const actor = { userId: OWNER, isAdmin: false, workspaceId };
    const chat = uuidv7();
    await tenant.run(workspaceId, async () => {
      await canvases.apply(actor, id, {
        type: "node.put",
        node: note(chat, { kind: "chat", refId: uuidv7(), data: {} }),
      });
      for (let i = 0; i < CANVAS_LIMITS.referencesPerSend + 2; i++) {
        const source = uuidv7();
        await canvases.apply(actor, id, {
          type: "node.put",
          node: note(source, { data: { text: `note ${i}` } }),
        });
        await canvases.apply(actor, id, {
          type: "edge.put",
          edge: {
            id: uuidv7(),
            source,
            sourceHandle: null,
            target: chat,
            targetHandle: null,
            kind: "reference",
          },
        });
      }
    });
    const done = await json<{ attachmentIds: string[]; items: { status: string }[] }>(
      await call(OWNER, "POST", `/api/canvases/${id}/nodes/${chat}/send-context`, {}),
    );
    expect(done.attachmentIds).toHaveLength(CANVAS_LIMITS.referencesPerSend);
    expect(done.items.filter((i) => i.status === "too_many")).toHaveLength(2);
  });

  test("sharing changed while a board is open sends its sockets away to reopen, and a deleted board does too", async () => {
    const { id, version } = await create(OWNER);
    await share(OWNER, id, version, "people", [{ userId: VIEWER, role: "view" }]);
    const v = open(VIEWER, id);
    await v.hello();
    expect((await share(OWNER, id, version + 1, "private")).status).toBe(200);
    expect(await v.closed()).toBe(CANVAS_CLOSE.reopen);
    const again = open(VIEWER, id);
    expect(await again.closed()).toBe(CANVAS_CLOSE.noAccess);
    const fresh = await create(OWNER);
    const o = open(OWNER, fresh.id);
    await o.hello();
    await call(OWNER, "DELETE", `/api/canvases/${fresh.id}`);
    expect(await o.closed()).toBe(CANVAS_CLOSE.reopen);
  });
});
