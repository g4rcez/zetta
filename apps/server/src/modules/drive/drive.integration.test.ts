import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { asc, eq, inArray } from "@zetta/db/query";
import { artifact } from "@zetta/db/schema/artifacts";
import { user } from "@zetta/db/schema/auth";
import { driveNode } from "@zetta/db/schema/drive";
import { auditEvent } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { workspace, workspaceMember } from "@zetta/db/schema/workspaces";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createArtifactStore } from "../artifacts/store";
import { createIdentityAccess } from "../identity/access";
import { createTestSettings } from "../settings/testing";
import { MAX_DEPTH, cleanName, createDrive } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const [A, B, C] = [`drv-a-${tag}`, `drv-b-${tag}`, `drv-c-${tag}`];
const ids = [A, B, C];
const actor = (userId: string) => ({ userId }) as never;

describe("names", () => {
  test("a name is trimmed, never holds a slash or a control character, and is not a dot name", () => {
    expect(cleanName("  Plan.md ")).toBe("Plan.md");
    for (const bad of ["", "   ", "a/b", ".", "..", "x\ny", "x\u0000y", "x".repeat(256), 4, null])
      expect(() => cleanName(bad)).toThrow();
  });
});

suite("the drive against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const settings = createTestSettings();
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
  let artifacts: ReturnType<typeof createArtifactStore>;
  let drive: ReturnType<typeof createDrive>;
  let app: ReturnType<typeof createApp>;

  const call = (as: string, method: string, path: string, body?: object | string) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "x-test-user": as,
          origin: "http://web.test",
          ...(body && typeof body === "object" ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
      }),
    );
  const text = (parent: string | null, name: string, content: string, as = A) =>
    drive.writeText(actor(as), { parentId: parent, name, content });
  const names = async (as: string, parent: string | null, q?: string) =>
    (await drive.list(actor(as), { parentId: parent, q })).items.map((n) => n.name);
  const fails = (work: Promise<unknown>) =>
    work.then(
      () => "ok",
      (e: { code?: string }) => e.code ?? String(e),
    );

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "drive-it-"));
    artifacts = createArtifactStore(db, root, settings.service);
    drive = createDrive(db, { artifacts });
    app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      drive: { access, drive },
      webOrigin: "http://web.test",
      desktopOrigins: [],
      drain: () => {},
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
    // A and B work in the workspace; C has an account on the server but is not a member of it.
    await db.insert(workspaceMember).values(
      [A, B].map((userId) => ({
        workspaceId: ws!.id,
        userId,
        role: "member" as const,
        status: "active" as const,
      })),
    );
  });
  afterAll(async () => {
    await db.delete(driveNode).where(inArray(driveNode.ownerUserId, ids));
    await db.delete(workspaceMember).where(inArray(workspaceMember.userId, ids));
    await cleanupTestUsers(db, ids);
    await rm(root, { recursive: true, force: true });
  });

  test("folders nest, a name is one per folder whatever its case, and another person's folder of that name is another folder", async () => {
    const top = await drive.createFolder(actor(A), { name: "Marketing" });
    const sub = await drive.createFolder(actor(A), { parentId: top.id, name: "Q1" });
    expect(await fails(drive.createFolder(actor(A), { name: "marketing" }))).toBe("NAME_TAKEN");
    expect(await fails(drive.createFolder(actor(A), { parentId: top.id, name: "q1" }))).toBe(
      "NAME_TAKEN",
    );
    expect(await fails(drive.createFolder(actor(A), { name: "a/b" }))).toBe("BAD_NAME");
    expect(await names(A, null)).toContain("Marketing");
    expect(await names(A, top.id)).toEqual(["Q1"]);
    // B has their own Marketing at the top: no clash, and A never sees it (it is private).
    await drive.createFolder(actor(B), { name: "Marketing" });
    expect(
      (await drive.list(actor(A), { parentId: null })).items.filter((n) => n.name === "Marketing"),
    ).toHaveLength(1);
    // A file and a folder share the one set of names.
    await text(sub.id, "plan.md", "# plan");
    expect(
      await fails(
        text(sub.id, "PLAN.md", "# again").then(() =>
          drive.createFolder(actor(A), { parentId: sub.id, name: "plan.MD" }),
        ),
      ),
    ).toBe("NAME_TAKEN");
    // The trail on the page is the folders above, from the top.
    const got = await drive.get(
      actor(A),
      (await drive.list(actor(A), { parentId: sub.id })).items[0]!.id,
    );
    expect(got.path.map((p) => p.name)).toEqual(["Marketing", "Q1"]);
  });

  test("folders come first, then files by name, and a page continues where the last stopped", async () => {
    const dir = await drive.createFolder(actor(A), { name: "Sorted" });
    for (const n of ["b.txt", "A.txt", "c.txt"]) await text(dir.id, n, n);
    await drive.createFolder(actor(A), { parentId: dir.id, name: "zeta" });
    await drive.createFolder(actor(A), { parentId: dir.id, name: "Alpha" });
    expect(await names(A, dir.id)).toEqual(["Alpha", "zeta", "A.txt", "b.txt", "c.txt"]);
    const first = await drive.list(actor(A), { parentId: dir.id }, { limit: 2 });
    expect(first.items.map((n) => n.name)).toEqual(["Alpha", "zeta"]);
    const second = await drive.list(
      actor(A),
      { parentId: dir.id },
      { limit: 2, cursor: first.nextCursor! },
    );
    expect(second.items.map((n) => n.name)).toEqual(["A.txt", "b.txt"]);
    const third = await drive.list(
      actor(A),
      { parentId: dir.id },
      { limit: 2, cursor: second.nextCursor! },
    );
    expect(third.items.map((n) => n.name)).toEqual(["c.txt"]);
    expect(third.nextCursor).toBeNull();
  });

  test("the tree is at most MAX_DEPTH deep", async () => {
    let parent: string | null = null;
    for (let i = 1; i <= MAX_DEPTH; i++)
      parent = (await drive.createFolder(actor(A), { parentId: parent, name: `d${i}` })).id;
    expect(
      await fails(drive.createFolder(actor(A), { parentId: parent, name: "one-too-many" })),
    ).toBe("TOO_DEEP");
    expect(await fails(text(parent, "x.txt", "x"))).toBe("TOO_DEEP");
  });

  test("a folder cannot go inside itself or under its own children, and a file is not a folder", async () => {
    const a = await drive.createFolder(actor(A), { name: "cyc-a" });
    const b = await drive.createFolder(actor(A), { parentId: a.id, name: "cyc-b" });
    const c = await drive.createFolder(actor(A), { parentId: b.id, name: "cyc-c" });
    expect(await fails(drive.move(actor(A), a.id, a.id))).toBe("CYCLE");
    expect(await fails(drive.move(actor(A), a.id, c.id))).toBe("CYCLE");
    // Moving up and sideways is fine, and the nodes stay put after a refusal.
    await drive.move(actor(A), c.id, null);
    expect((await drive.get(actor(A), c.id)).path).toEqual([]);
    const file = (await text(null, "cyc-file.txt", "x")).node;
    expect(await fails(drive.move(actor(A), b.id, file.id))).toBe("NOT_FOLDER");
    expect(await fails(drive.createFolder(actor(A), { parentId: file.id, name: "nope" }))).toBe(
      "NOT_FOLDER",
    );
    expect((await drive.get(actor(A), b.id)).node.parentId).toBe(a.id);
  });

  test("a move that would make the tree too deep is refused, and a move into a taken name too", async () => {
    let parent: string | null = null;
    for (let i = 1; i <= MAX_DEPTH - 1; i++)
      parent = (await drive.createFolder(actor(A), { parentId: parent, name: `deep${i}` })).id;
    const two = await drive.createFolder(actor(A), { name: "two-levels" });
    await drive.createFolder(actor(A), { parentId: two.id, name: "inner" });
    expect(await fails(drive.move(actor(A), two.id, parent))).toBe("TOO_DEEP");
    const target = await drive.createFolder(actor(A), { name: "target" });
    await text(target.id, "same.txt", "1");
    const other = (await text(null, "same.txt", "2")).node;
    expect(await fails(drive.move(actor(A), other.id, target.id))).toBe("NAME_TAKEN");
  });

  test("private is the owner's alone; the workspace sees what is shared with it, and nobody but the owner changes a node", async () => {
    const dir = await drive.createFolder(actor(A), { name: "Visibility" });
    const doc = (await text(dir.id, "notes.md", "secret")).node;
    // Private: B finds neither the folder, the file, its content nor its name in a search.
    expect(await fails(drive.get(actor(B), dir.id))).toBe("NOT_FOUND");
    expect(await fails(drive.list(actor(B), { parentId: dir.id }))).toBe("NOT_FOUND");
    expect(await fails(drive.file(actor(B), doc.id))).toBe("NOT_FOUND");
    expect(await names(B, null, "notes")).toEqual([]);
    expect((await call(B, "GET", `/api/drive/${doc.id}/content`)).status).toBe(404);
    // Shared with the workspace: B reads it.
    await drive.setVisibility(actor(A), dir.id, { visibility: "workspace" });
    expect(await names(B, dir.id)).toEqual(["notes.md"]);
    expect(await names(B, null, "notes")).toEqual(["notes.md"]);
    const res = await call(B, "GET", `/api/drive/${doc.id}/content`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("secret");
    // B cannot change any of it: each attempt is "not found", as if it were not theirs to see.
    for (const attempt of [
      () => drive.rename(actor(B), doc.id, "x.md"),
      () => drive.move(actor(B), doc.id, null),
      () => drive.remove(actor(B), doc.id),
      () => drive.setVisibility(actor(B), doc.id, { visibility: "private" }),
      () => drive.createFolder(actor(B), { parentId: dir.id, name: "mine" }),
      () => text(dir.id, "b.md", "b", B),
    ])
      expect(await fails(attempt())).toBe("NOT_FOUND");
    // Someone outside the workspace is not on it: the visibility is the workspace's.
    // Back to private: B loses it again.
    await drive.setVisibility(actor(A), dir.id, { visibility: "private" });
    expect(await fails(drive.get(actor(B), doc.id))).toBe("NOT_FOUND");
  });

  test("shared with chosen people: only they read it, only workspace members can be chosen, and what is inside follows", async () => {
    const dir = await drive.createFolder(actor(A), { name: "People" });
    const inside = (await text(dir.id, "inside.txt", "hello")).node;
    expect(
      await fails(drive.setVisibility(actor(A), dir.id, { visibility: "people", userIds: [] })),
    ).toBe("BAD_SHARE");
    expect(
      await fails(drive.setVisibility(actor(A), dir.id, { visibility: "people", userIds: [A] })),
    ).toBe("BAD_SHARE");
    // C has an account but is not in the workspace.
    expect(
      await fails(drive.setVisibility(actor(A), dir.id, { visibility: "people", userIds: [C] })),
    ).toBe("BAD_SHARE");
    expect(
      await fails(
        drive.setVisibility(actor(A), dir.id, { visibility: "people", userIds: ["nobody"] }),
      ),
    ).toBe("BAD_SHARE");
    expect(
      await fails(drive.setVisibility(actor(A), dir.id, { visibility: "workspace", userIds: [B] })),
    ).toBe("BAD_SHARE");
    await drive.setVisibility(actor(A), dir.id, { visibility: "people", userIds: [B] });
    expect(await names(B, dir.id)).toEqual(["inside.txt"]);
    expect((await drive.get(actor(B), inside.id)).node.visibility).toBe("people");
    expect((await drive.get(actor(A), dir.id)).people.map((p) => p.id)).toEqual([B]);
    // A person who is not on the list sees nothing, and a listing of the top shows B only what is theirs to see.
    expect(await fails(drive.get(actor(C), dir.id))).toBe("NOT_FOUND");
    expect(await names(C, null, "People")).toEqual([]);
    // What A adds to the folder later is shared the same way.
    const later = (await text(dir.id, "later.txt", "later")).node;
    expect(later.visibility).toBe("people");
    expect(await names(B, dir.id)).toEqual(["inside.txt", "later.txt"]);
    // Unsharing takes it all back.
    await drive.setVisibility(actor(A), dir.id, { visibility: "private" });
    expect(await fails(drive.get(actor(B), later.id))).toBe("NOT_FOUND");
  });

  test("a deleted tree leaves every list, and the trash holds only its top", async () => {
    const dir = await drive.createFolder(actor(A), { name: "Doomed" });
    const kid = await drive.createFolder(actor(A), { parentId: dir.id, name: "kid" });
    const file = (await text(kid.id, "gone.txt", "bye")).node;
    const earlier = (await text(dir.id, "earlier.txt", "x")).node;
    await drive.remove(actor(A), earlier.id);
    const r = await drive.remove(actor(A), dir.id);
    expect(r.count).toBe(3);
    expect(await names(A, null, "Doomed")).toEqual([]);
    expect(await fails(drive.get(actor(A), file.id))).toBe("NOT_FOUND");
    const trash = await drive.list(actor(A), { trash: true });
    expect(trash.items.map((n) => n.name)).toContain("Doomed");
    expect(trash.items.map((n) => n.name)).not.toContain("kid");
    // Only its owner sees the trash.
    expect((await drive.list(actor(B), { trash: true })).items.map((n) => n.name)).not.toContain(
      "Doomed",
    );
    expect(await fails(drive.get(actor(B), dir.id, true))).toBe("NOT_FOUND");
    // Restore brings back what went with it, but not what was deleted earlier on its own.
    await drive.restore(actor(A), dir.id);
    expect(await names(A, dir.id)).toEqual(["kid"]);
    expect(await names(A, kid.id)).toEqual(["gone.txt"]);
    expect(await fails(drive.get(actor(A), earlier.id))).toBe("NOT_FOUND");
    expect(await fails(drive.restore(actor(A), dir.id))).toBe("NOT_FOUND");
  });

  test("restoring needs a free name, and goes to the top when its folder is gone", async () => {
    const dir = await drive.createFolder(actor(A), { name: "Restore-parent" });
    const f = (await text(dir.id, "r.txt", "1")).node;
    await drive.remove(actor(A), f.id);
    await text(dir.id, "r.txt", "2");
    expect(await fails(drive.restore(actor(A), f.id))).toBe("NAME_TAKEN");
    const loose = (await text(dir.id, "loose.txt", "1")).node;
    await drive.remove(actor(A), loose.id);
    await drive.remove(actor(A), dir.id);
    await drive.restore(actor(A), loose.id);
    const back = await drive.get(actor(A), loose.id);
    expect(back.node.parentId).toBeNull();
    expect(back.node.name).toBe("loose.txt");
  });

  test("deleting for good removes the nodes and the files nothing else uses, and only from the trash", async () => {
    const dir = await drive.createFolder(actor(A), { name: "Purge" });
    const file = (await text(dir.id, "p.txt", "purge me please")).node;
    const artifactId = file.artifactId!;
    expect(await fails(drive.purge(actor(A), file.id))).toBe("NOT_FOUND");
    await drive.remove(actor(A), dir.id);
    // The file cannot be removed from Artifacts while the drive holds it, even in the trash.
    await expect(artifacts.remove(actor(A), artifactId)).rejects.toMatchObject({ code: "IN_USE" });
    expect(await fails(drive.purge(actor(B), dir.id))).toBe("NOT_FOUND");
    const out = await drive.purge(actor(A), dir.id);
    expect(out.count).toBe(2);
    expect(
      await db
        .select()
        .from(driveNode)
        .where(inArray(driveNode.id, [dir.id, file.id])),
    ).toEqual([]);
    expect(await db.select().from(artifact).where(eq(artifact.id, artifactId))).toEqual([]);
  });

  test("a file written again replaces the content of the same name; a folder of that name is refused", async () => {
    const dir = await drive.createFolder(actor(A), { name: "Writes" });
    const first = await text(dir.id, "notes.md", "one");
    expect(first.created).toBe(true);
    const second = await text(dir.id, "NOTES.md", "two");
    expect(second.created).toBe(false);
    expect(second.node.id).toBe(first.node.id);
    expect(await names(A, dir.id)).toEqual(["notes.md"]);
    expect((await drive.readText(actor(A), first.node.id)).text).toBe("two");
    await drive.createFolder(actor(A), { parentId: dir.id, name: "sub" });
    expect(await fails(text(dir.id, "sub", "x"))).toBe("NOT_FILE");
    expect(await fails(text(dir.id, "big.txt", "x".repeat(200_001)))).toBe("TOO_LARGE");
    // The old bytes are not kept under another artifact.
    expect(await db.select().from(artifact).where(eq(artifact.id, first.node.artifactId!))).toEqual(
      [],
    );
  });

  test("a file is read as text only when it is text, cut at the limit", async () => {
    const dir = await drive.createFolder(actor(A), { name: "Reads" });
    const long = (await text(dir.id, "long.txt", "a".repeat(500))).node;
    const r = await drive.readText(actor(A), long.id, 100);
    expect(r.text).toHaveLength(100);
    expect(r.cut).toBe(true);
    const pic = (await drive.uploadFile(actor(A), {
      parentId: dir.id,
      fileName: "cover.png",
      mimeType: "image/png",
      body: new Blob([new Uint8Array([137, 80, 78, 71])]).stream(),
    })) as { id: string };
    expect(await fails(drive.readText(actor(A), pic.id))).toBe("NOT_FILE");
    expect(await fails(drive.readText(actor(A), dir.id))).toBe("NOT_FILE");
  });

  test("an upload is a file in the folder and counts against the person's storage; over the quota keeps nothing", async () => {
    const dir = await drive.createFolder(actor(A), { name: "Uploads" });
    const body = (n: number) => new Blob(["u".repeat(n)]).stream();
    const node = await drive.uploadFile(actor(A), {
      parentId: dir.id,
      fileName: "up.txt",
      mimeType: "text/plain",
      body: body(50),
    });
    expect(node).toMatchObject({ kind: "file", name: "up.txt", sizeBytes: 50 });
    expect(
      await fails(
        drive.uploadFile(actor(A), { parentId: dir.id, fileName: "UP.txt", body: body(5) }),
      ),
    ).toBe("NAME_TAKEN");
    const used = (await artifacts.usage(actor(A))).used;
    await settings.set("artifactsQuota", used + 10);
    try {
      expect(
        await fails(
          drive.uploadFile(actor(A), {
            parentId: dir.id,
            fileName: "big.txt",
            mimeType: "text/plain",
            body: body(500),
          }),
        ),
      ).toBe("QUOTA");
      expect(await names(A, dir.id)).toEqual(["up.txt"]);
      expect((await artifacts.usage(actor(A))).used).toBe(used);
    } finally {
      await settings.unset("artifactsQuota");
    }
  });

  test("over HTTP: a raw body uploads, an untrusted origin and a missing person are refused, and a trashed file is gone", async () => {
    const dir = (await (await call(A, "POST", "/api/drive/folders", { name: "Http" })).json()) as {
      node: { id: string };
    };
    const put = (as: string | null, origin: string | null, name: string) =>
      app.handle(
        new Request(`http://localhost/api/drive/files?fileName=${name}&parent=${dir.node.id}`, {
          method: "POST",
          headers: {
            ...(as ? { "x-test-user": as } : {}),
            ...(origin ? { origin } : {}),
            "content-type": "text/plain",
          },
          body: "over http",
        }),
      );
    expect((await put(A, "http://evil.test", "a.txt")).status).toBe(403);
    expect((await put(null, "http://web.test", "a.txt")).status).toBe(401);
    const ok = await put(A, "http://web.test", "a.txt");
    expect(ok.status).toBe(201);
    const { node } = (await ok.json()) as { node: { id: string } };
    expect((await put(A, "http://web.test", "a.txt")).status).toBe(409);
    expect((await call(A, "GET", `/api/drive/${node.id}/content`)).status).toBe(200);
    // The list answers the shared page shape, and bad input is a 400, not a 500.
    const page = (await (await call(A, "GET", `/api/drive?parent=${dir.node.id}`)).json()) as {
      items: unknown[];
      nextCursor: unknown;
    };
    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
    expect((await call(A, "GET", "/api/drive?parent=not-an-id")).status).toBe(400);
    expect((await call(A, "POST", "/api/drive/folders", { name: "" })).status).toBe(400);
    expect((await call(A, "DELETE", `/api/drive/${node.id}`)).status).toBe(200);
    expect((await call(A, "GET", `/api/drive/${node.id}/content`)).status).toBe(404);
  });

  test("every change is in the activity trail with its step, and none of it carries a file's text", async () => {
    const dir = await drive.createFolder(actor(A), { name: "Trail" });
    const f = (await text(dir.id, "t.txt", "very private words")).node;
    await drive.rename(actor(A), f.id, "t2.txt");
    await drive.remove(actor(A), f.id);
    const rows = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, f.id));
    expect(rows.map((r) => `${r.kind}:${r.detail}`).sort()).toEqual([
      "drive:delete",
      "drive:rename",
      "drive:write",
    ]);
    expect(JSON.stringify(rows)).not.toContain("very private words");
  });
});
