// What programs do on a board (a bot, an MCP client) and the files that land on it, against Postgres. Run with ZETTA_TEST_DB=embedded.
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb, tenant } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { canvasEdge, canvasNode } from "@zetta/db/schema/canvas";
import { membership } from "@zetta/db/schema/identity";
import { workspace, workspaceMember } from "@zetta/db/schema/workspaces";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { notifyArtifactPublished, onArtifactPublished } from "../artifacts/published";
import { createCanvasAgent } from "./agent";
import { createArtifactSync } from "./artifact-sync";
import { createCanvasHub } from "./live";
import { createCanvases } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const OWNER = `ag-owner-${tag}`;
const VIEWER = `ag-viewer-${tag}`;
const OTHER = `ag-other-${tag}`;
const ALL = [OWNER, VIEWER, OTHER];

suite("programs on a board, against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const hub = createCanvasHub({ delayMs: 0 });
  const canvases = createCanvases(db, { hub });
  const agent = createCanvasAgent(canvases);
  let workspaceId = "";
  const actor = (userId: string) => ({ userId, isAdmin: false, workspaceId });
  const inTenant = <T>(work: () => Promise<T>) => tenant.run(workspaceId, work);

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
    workspaceId = (
      await db.select({ id: workspace.id }).from(workspace).orderBy(workspace.createdAt).limit(1)
    )[0]!.id;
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
    hub.stop();
    await cleanupTestUsers(db, ALL);
  });

  test("a program adds notes and references after what is on the board, wires them, and the board says what the wire means", () =>
    inTenant(async () => {
      const made = await canvases.create(actor(OWNER), { title: "Agent board" });
      const a = await agent.addNote(actor(OWNER), made.id, "First thought");
      const b = await agent.addNote(actor(OWNER), made.id, "Second thought");
      expect(a).toMatchObject({ kind: "note", x: 0, y: 0, data: { text: "First thought" } });
      // The second goes to the right of the first, at the height of its top.
      expect(b.x).toBeGreaterThan(a.x + (a.w ?? 0));
      expect(b.y).toBe(a.y);
      const chat = await agent.addReference(actor(OWNER), made.id, {
        kind: "chat",
        refId: uuidv7(),
        title: "Hero chat",
      });
      expect(chat).toMatchObject({ kind: "chat", data: { title: "Hero chat" } });
      // The kinds that arrived with later migrations are accepted by the table as well (routine, workflow, plugin, room).
      for (const kind of ["routine", "workflow", "plugin", "room"] as const)
        expect(
          (await agent.addReference(actor(OWNER), made.id, { kind, refId: uuidv7() })).kind,
        ).toBe(kind);
      const wire = await agent.connect(actor(OWNER), made.id, a.id, chat.id);
      expect(wire.kind).toBe("reference");
      const plain = await agent.connect(actor(OWNER), made.id, a.id, b.id);
      expect(plain.kind).toBe("link");
      // The seq counted every change, as for a person.
      expect((await canvases.snapshot(actor(OWNER), made.id)).canvas.seq).toBe(9);
    }));

  test("the same rules as a person: someone who can only look, or has no access, changes nothing; a note has a size limit", () =>
    inTenant(async () => {
      const made = await canvases.create(actor(OWNER), { title: "Guarded" });
      const snap = await canvases.snapshot(actor(OWNER), made.id);
      await canvases.setSharing(actor(OWNER), made.id, {
        expectedVersion: snap.canvas.version,
        visibility: "people",
        people: [{ userId: VIEWER, role: "view" }],
      });
      await expect(agent.addNote(actor(VIEWER), made.id, "No")).rejects.toMatchObject({
        code: "READ_ONLY",
      });
      await expect(agent.addNote(actor(OTHER), made.id, "No")).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(agent.addNote(actor(OWNER), made.id, "x".repeat(40_000))).rejects.toMatchObject({
        code: "TOO_LARGE",
      });
      expect(
        await db.select().from(canvasNode).where(eq(canvasNode.canvasId, made.id)),
      ).toHaveLength(0);
    }));

  test("a file a bot delivers in a chat that is on a board lands beside that chat, wired to it, once, and the next one goes below it", () =>
    inTenant(async () => {
      const made = await canvases.create(actor(OWNER), { title: "Work board" });
      const conversationId = uuidv7();
      const chat = await agent.addReference(actor(OWNER), made.id, {
        kind: "chat",
        refId: conversationId,
      });
      const sync = createArtifactSync(db, canvases);
      const file = (title: string) =>
        ({ id: uuidv7(), ownerUserId: OWNER, conversationId, title, kind: "html" }) as never;
      const report = file("Report");
      await sync(report);
      await sync(report);
      const rows = await db.select().from(canvasNode).where(eq(canvasNode.canvasId, made.id));
      const placed = rows.filter((n) => n.kind === "artifact");
      expect(placed).toHaveLength(1);
      expect(placed[0]).toMatchObject({
        refId: (report as { id: string }).id,
        data: { title: "Report", kind: "html" },
      });
      expect(placed[0]!.x).toBeGreaterThan(chat.x + (chat.w ?? 0));
      const wires = await db.select().from(canvasEdge).where(eq(canvasEdge.canvasId, made.id));
      expect(wires).toHaveLength(1);
      expect(wires[0]).toMatchObject({ source: chat.id, target: placed[0]!.id, kind: "link" });
      await sync(file("Slides"));
      const second = (
        await db.select().from(canvasNode).where(eq(canvasNode.canvasId, made.id))
      ).filter((n) => n.kind === "artifact" && n.data.title === "Slides")[0]!;
      expect(second.x).toBe(placed[0]!.x);
      expect(second.y).toBeGreaterThan(placed[0]!.y);
    }));

  test("a file from a chat that is on nobody's board, or from nowhere, or owned by someone else, lands nowhere", () =>
    inTenant(async () => {
      const made = await canvases.create(actor(OWNER), { title: "Not theirs" });
      const conversationId = uuidv7();
      await agent.addReference(actor(OWNER), made.id, { kind: "chat", refId: conversationId });
      const sync = createArtifactSync(db, canvases);
      await sync({
        id: uuidv7(),
        ownerUserId: OWNER,
        conversationId: null,
        title: "Loose",
        kind: "text",
      } as never);
      await sync({
        id: uuidv7(),
        ownerUserId: OWNER,
        conversationId: uuidv7(),
        title: "Elsewhere",
        kind: "text",
      } as never);
      // Someone else's file in the same conversation id does not go on this person's board.
      await sync({
        id: uuidv7(),
        ownerUserId: OTHER,
        conversationId,
        title: "Theirs",
        kind: "text",
      } as never);
      const rows = await db.select().from(canvasNode).where(eq(canvasNode.canvasId, made.id));
      expect(rows.filter((n) => n.kind === "artifact")).toHaveLength(0);
    }));

  test("the delivery hook calls a listener by its key, a new one under the same key replaces it, and a failing one does not matter", async () => {
    const seen: string[] = [];
    onArtifactPublished(`test-${tag}`, (row) => void seen.push(`first:${row.title}`));
    onArtifactPublished(`test-${tag}`, (row) => void seen.push(`second:${row.title}`));
    onArtifactPublished(`broken-${tag}`, () => {
      throw new Error("boom");
    });
    onArtifactPublished(`slow-${tag}`, () => Promise.reject(new Error("later")));
    notifyArtifactPublished({ title: "Hook" } as never);
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual(["second:Hook"]);
  });
});
