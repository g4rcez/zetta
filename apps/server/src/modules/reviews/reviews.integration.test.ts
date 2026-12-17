import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { and, eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, conversation } from "@zetta/db/schema/chat";
import { task } from "@zetta/db/schema/tasks";
import { attentionItem, auditEvent } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createArtifactStore } from "../artifacts/store";
import { createCatchUpActions } from "../catch-up/act";
import { createIdentityAccess } from "../identity/access";
import { createTestSettings } from "../settings/testing";
import { ReviewError, clock, createReviews } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`rev-a-${uuidv7()}`, `rev-b-${uuidv7()}`];
const [A, B] = ids as [string, string];
const actor = (userId: string) => ({ userId }) as never;

suite("reviews against compose postgres", () => {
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
  const settings = createTestSettings();
  const woken: { conversationId: string; text: string }[] = [];
  const moved: { taskId: string; status: string }[] = [];
  let root: string;
  let artifacts: ReturnType<typeof createArtifactStore>;
  let reviews: ReturnType<typeof createReviews>;
  let app: ReturnType<typeof createApp>;

  const call = (as: string, method: string, path: string, body?: object) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "x-test-user": as,
          origin: "http://web.test",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  const file = (as: string, fileName: string, title: string, conversationId?: string) =>
    artifacts.publish(
      actor(as),
      { title, fileName, source: { content: `bytes of ${title}` } },
      conversationId ? { conversationId } : {},
    );
  const cards = (owner: string) =>
    db
      .select()
      .from(attentionItem)
      .where(and(eq(attentionItem.ownerUserId, owner), eq(attentionItem.kind, "review")));

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "reviews-it-"));
    artifacts = createArtifactStore(db, root, settings.service);
    reviews = createReviews(db, {
      wake: async (_a, conversationId, text) => void woken.push({ conversationId, text }),
      moveTask: async (_a, taskId, status) => void moved.push({ taskId, status }),
    });
    app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      reviews: { access, reviews },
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
    await rm(root, { recursive: true, force: true });
  });

  test("a review starts from a video: its first version is the file and the owner gets one card", async () => {
    const clip = await file(A, "launch.mp4", "Launch clip");
    const r = await reviews.create(actor(A), { artifactId: clip.id });
    expect(r).toMatchObject({ title: "Launch clip", kind: "video", status: "in_review" });
    const detail = await reviews.get(actor(A), r.id);
    expect(detail.versions).toHaveLength(1);
    expect(detail.versions[0]).toMatchObject({
      number: 1,
      artifactId: clip.id,
      fileName: "launch.mp4",
    });
    expect(detail.review.currentVersionId).toBe(detail.versions[0]!.id);
    const mine = (await cards(A)).filter((c) => c.sourceKey === `review:${r.id}`);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      status: "open",
      subjectId: r.id,
      resultLink: `/reviews/${r.id}`,
    });
    const trail = await db.select().from(auditEvent).where(eq(auditEvent.subjectId, r.id));
    expect(trail.map((e) => `${e.kind}:${e.detail}`)).toContain("review:created");
  });

  test("only a video or a picture can be reviewed, and the kind of a version must match", async () => {
    const page = await file(A, "page.html", "A page");
    await expect(reviews.create(actor(A), { artifactId: page.id })).rejects.toMatchObject({
      code: "NOT_REVIEWABLE",
    });
    const clip = await file(A, "k1.mp4", "Kind check");
    const pic = await file(A, "cover.png", "Cover");
    const r = await reviews.create(actor(A), { artifactId: clip.id });
    await expect(reviews.addVersion(actor(A), r.id, { artifactId: pic.id })).rejects.toBeInstanceOf(
      ReviewError,
    );
    await expect(reviews.addVersion(actor(A), r.id, { artifactId: pic.id })).rejects.toMatchObject({
      code: "KIND_MISMATCH",
    });
  });

  test("another person's file or review is not found", async () => {
    const clip = await file(A, "mine.mp4", "Private clip");
    await expect(reviews.create(actor(B), { artifactId: clip.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const r = await reviews.create(actor(A), { artifactId: clip.id });
    await expect(reviews.get(actor(B), r.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      reviews.addNote(actor(B), r.id, { body: "hi", anchor: { kind: "none" } }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(reviews.decide(actor(B), r.id, "approve")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect((await call(B, "GET", `/api/reviews/${r.id}`)).status).toBe(404);
    const theirs = (await (await call(B, "GET", "/api/reviews")).json()) as { items: unknown[] };
    expect(theirs.items).toEqual([]);
  });

  test("versions are numbered in order, the card is one and says the newest, and a decided review waits again", async () => {
    const v1 = await file(A, "v1.mp4", "Reel");
    const r = await reviews.create(actor(A), { artifactId: v1.id });
    await reviews.decide(actor(A), r.id, "approve");
    expect((await reviews.get(actor(A), r.id)).review.status).toBe("approved");
    const v2 = await file(A, "v2.mp4", "Reel v2");
    const v3 = await file(A, "v3.mp4", "Reel v3");
    const a = await reviews.addVersion(actor(A), r.id, {
      artifactId: v2.id,
      changeNote: "new track",
    });
    const b = await reviews.addVersion(actor(A), r.id, { artifactId: v3.id });
    expect([a.version.number, b.version.number]).toEqual([2, 3]);
    expect(a.version.changeNote).toBe("new track");
    const detail = await reviews.get(actor(A), r.id);
    expect(detail.review).toMatchObject({ status: "in_review", currentVersionId: b.version.id });
    const live = (await cards(A)).filter(
      (c) => c.sourceKey === `review:${r.id}` && c.status === "open",
    );
    expect(live).toHaveLength(1);
    expect(live[0]!.detail).toContain("Version 3");
  });

  test("two versions added at once get two numbers", async () => {
    const first = await file(A, "p1.mp4", "Parallel");
    const r = await reviews.create(actor(A), { artifactId: first.id });
    const [x, y] = await Promise.all([file(A, "p2.mp4", "P2"), file(A, "p3.mp4", "P3")]);
    const made = await Promise.all([
      reviews.addVersion(actor(A), r.id, { artifactId: x.id }),
      reviews.addVersion(actor(A), r.id, { artifactId: y.id }),
    ]);
    expect(made.map((m) => m.version.number).sort()).toEqual([2, 3]);
  });

  test("a note is pinned to a time, a spot or an area, and a bad position is refused", async () => {
    const clip = await file(A, "n.mp4", "Notes clip");
    const r = await reviews.create(actor(A), { artifactId: clip.id });
    const at = await reviews.addNote(actor(A), r.id, {
      body: "Make the title bigger.",
      anchor: { kind: "time", timeMs: 2100 },
    });
    expect(at).toMatchObject({
      anchorKind: "time",
      timeMs: 2100,
      authorKind: "person",
      authorUserId: A,
    });
    const spot = await reviews.addNote(actor(A), r.id, {
      body: "Logo is cut off.",
      anchor: { kind: "point", x: 0.9, y: 0.1, timeMs: 6400 },
    });
    expect(spot).toMatchObject({ anchorKind: "point", x: 0.9, y: 0.1, timeMs: 6400 });
    const area = await reviews.addNote(actor(A), r.id, {
      body: "Crop here.",
      anchor: { kind: "region", x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
    });
    expect(area.anchorKind).toBe("region");
    const whole = await reviews.addNote(actor(A), r.id, {
      body: "Overall, good.",
      anchor: { kind: "none" },
    });
    expect(whole).toMatchObject({ anchorKind: "none", timeMs: null, x: null });
    for (const bad of [
      { kind: "point", x: 1.2, y: 0.5 },
      { kind: "point", x: -0.1, y: 0.5 },
      { kind: "region", x: 0.6, y: 0.1, w: 0.6, h: 0.2 },
      { kind: "region", x: 0.1, y: 0.1, w: 0, h: 0.2 },
      { kind: "time", timeMs: -5 },
      { kind: "time", timeMs: 1.5 },
      { kind: "time", timeMs: 90_000_000 },
    ] as const)
      await expect(
        reviews.addNote(actor(A), r.id, { body: "x", anchor: bad }),
      ).rejects.toMatchObject({ code: "BAD_ANCHOR" });
    await expect(
      reviews.addNote(actor(A), r.id, { body: "   ", anchor: { kind: "none" } }),
    ).rejects.toMatchObject({ code: "BAD_ANCHOR" });
    await expect(
      reviews.addNote(actor(A), r.id, { body: "y".repeat(2001), anchor: { kind: "none" } }),
    ).rejects.toMatchObject({ code: "BAD_ANCHOR" });
  });

  test("a note belongs to a version of its own review", async () => {
    const one = await reviews.create(actor(A), { artifactId: (await file(A, "o1.mp4", "One")).id });
    const two = await reviews.create(actor(A), { artifactId: (await file(A, "o2.mp4", "Two")).id });
    const versionOfTwo = (await reviews.get(actor(A), two.id)).versions[0]!.id;
    await expect(
      reviews.addNote(actor(A), one.id, {
        body: "x",
        anchor: { kind: "none" },
        versionId: versionOfTwo,
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("a note can be resolved, opened again and removed", async () => {
    const r = await reviews.create(actor(A), { artifactId: (await file(A, "s.mp4", "State")).id });
    const n = await reviews.addNote(actor(A), r.id, { body: "Fix it.", anchor: { kind: "none" } });
    const done = await reviews.setNoteStatus(actor(A), r.id, n.id, "resolved");
    expect(done.status).toBe("resolved");
    expect(done.resolvedAt).not.toBeNull();
    expect(await reviews.openNotes(actor(A), r.id)).toEqual([]);
    const again = await reviews.setNoteStatus(actor(A), r.id, n.id, "open");
    expect(again).toMatchObject({ status: "open", resolvedAt: null });
    await reviews.removeNote(actor(A), r.id, n.id);
    expect((await reviews.get(actor(A), r.id)).notes).toEqual([]);
    await expect(reviews.removeNote(actor(A), r.id, n.id)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  test("asking for changes closes the card, moves the task and tells the bot the open notes in the chat the file came from", async () => {
    woken.length = 0;
    moved.length = 0;
    const [made] = await db
      .insert(bot)
      .values({
        ownerUserId: A,
        kind: "specialist",
        visibility: "team",
        name: "Editor",
        slug: `editor-${uuidv7().slice(-8)}`,
        harness: "claude-code",
      })
      .returning({ id: bot.id });
    const [chat] = await db
      .insert(conversation)
      .values({ ownerUserId: A, botId: made!.id })
      .returning({ id: conversation.id });
    const [work] = await db
      .insert(task)
      .values({ ownerUserId: A, title: "Cut the winter reel", botId: made!.id })
      .returning({ id: task.id });
    const clip = await file(A, "chg.mp4", "Winter reel", chat!.id);
    const r = await reviews.create(actor(A), {
      artifactId: clip.id,
      botId: made!.id,
      taskId: work!.id,
    });
    await reviews.addNote(actor(A), r.id, {
      body: "Make the title 10% bigger.",
      anchor: { kind: "time", timeMs: 2100 },
    });
    const done = await reviews.addNote(actor(A), r.id, {
      body: "Already fixed.",
      anchor: { kind: "none" },
    });
    await reviews.setNoteStatus(actor(A), r.id, done.id, "resolved");
    const decided = await reviews.decide(actor(A), r.id, "changes");
    expect(decided.status).toBe("changes_requested");
    expect(
      (await cards(A))
        .filter((c) => c.sourceKey === `review:${r.id}`)
        .every((c) => c.status === "resolved"),
    ).toBe(true);
    expect(moved).toEqual([{ taskId: work!.id, status: "in_progress" }]);
    // The bot hears once, in its chat, with the open note and not the resolved one.
    expect(woken).toHaveLength(1);
    expect(woken[0]!.conversationId).toBe(chat!.id);
    expect(woken[0]!.text).toContain('"Winter reel"');
    expect(woken[0]!.text).toContain("0:02.1 Make the title 10% bigger.");
    expect(woken[0]!.text).not.toContain("Already fixed.");
    expect(woken[0]!.text).toContain(r.id);
    // A decided review is not decided twice.
    await expect(reviews.decide(actor(A), r.id, "changes")).rejects.toMatchObject({
      code: "BAD_STATE",
    });
    await expect(reviews.decide(actor(A), r.id, "approve")).rejects.toMatchObject({
      code: "BAD_STATE",
    });
    expect(woken).toHaveLength(1);
  });

  test("with no bot and no task, asking for changes sends nothing and is not an error", async () => {
    woken.length = 0;
    moved.length = 0;
    const r = await reviews.create(actor(A), { artifactId: (await file(A, "q.mp4", "Quiet")).id });
    expect((await reviews.decide(actor(A), r.id, "changes")).status).toBe("changes_requested");
    expect(woken).toEqual([]);
    expect(moved).toEqual([]);
  });

  test("the list is paged, newest change first, with the open notes and the versions counted", async () => {
    const who = `rev-list-${uuidv7()}`;
    const now = new Date();
    await db.insert(user).values({
      id: who,
      name: who,
      email: `${who}@t.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db
      .insert(membership)
      .values({ userId: who, status: "active" as const, joinedAt: now, updatedAt: now });
    try {
      const made = [];
      for (const n of [1, 2, 3])
        made.push(
          await reviews.create(actor(who), {
            artifactId: (await file(who, `l${n}.mp4`, `List ${n}`)).id,
          }),
        );
      await reviews.addNote(actor(who), made[0]!.id, { body: "a", anchor: { kind: "none" } });
      await reviews.addNote(actor(who), made[0]!.id, { body: "b", anchor: { kind: "none" } });
      await reviews.decide(actor(who), made[1]!.id, "approve");
      const first = await reviews.list(actor(who), {}, { limit: 2 });
      // The one decided last changed last, then the one that got notes before it, and the untouched one is oldest.
      expect(first.items.map((i) => i.title)).toEqual(["List 2", "List 1"]);
      expect(first.nextCursor).not.toBeNull();
      expect(first.items[1]).toMatchObject({ openNotes: 2, versions: 1 });
      const rest = await reviews.list(actor(who), {}, { limit: 2, cursor: first.nextCursor! });
      expect(rest.items.map((i) => i.title)).toEqual(["List 3"]);
      expect(rest.nextCursor).toBeNull();
      const approved = await reviews.list(actor(who), { status: "approved" });
      expect(approved.items.map((i) => i.title)).toEqual(["List 2"]);
      const found = await reviews.list(actor(who), { q: "list 3" });
      expect(found.items).toHaveLength(1);
      expect(await reviews.waiting(actor(who))).toBe(2);
    } finally {
      await cleanupTestUsers(db, [who]);
    }
  });

  test("a file in a review cannot be deleted until the review is", async () => {
    const clip = await file(A, "keep.mp4", "Kept clip");
    const r = await reviews.create(actor(A), { artifactId: clip.id });
    await expect(artifacts.remove(actor(A), clip.id)).rejects.toMatchObject({ code: "IN_USE" });
    await reviews.remove(actor(A), r.id);
    const gone = (await cards(A)).filter((c) => c.sourceKey === `review:${r.id}`);
    expect(gone.every((c) => c.status === "cancelled")).toBe(true);
    await artifacts.remove(actor(A), clip.id);
  });

  test("the routes make a review, take a note, and decide; a bad body is a 400, a decided review a 409", async () => {
    const clip = await file(A, "route.mp4", "Route clip");
    const made = await call(A, "POST", "/api/reviews", { artifactId: clip.id, title: "Via route" });
    expect(made.status).toBe(201);
    const { review: r } = (await made.json()) as { review: { id: string } };
    const note = await call(A, "POST", `/api/reviews/${r.id}/notes`, {
      body: "Here.",
      anchor: { kind: "point", x: 0.25, y: 0.75, timeMs: 1000 },
    });
    expect(note.status).toBe(201);
    expect(
      (
        await call(A, "POST", `/api/reviews/${r.id}/notes`, {
          body: "Out.",
          anchor: { kind: "point", x: 3, y: 0 },
        })
      ).status,
    ).toBe(400);
    expect(
      (await call(A, "POST", `/api/reviews/${r.id}/notes`, { body: "Extra.", nope: 1 })).status,
    ).toBe(400);
    const read = (await (await call(A, "GET", `/api/reviews/${r.id}`)).json()) as {
      notes: { body: string; authorName: string }[];
    };
    expect(read.notes).toHaveLength(1);
    expect(read.notes[0]!.authorName).toBe(A);
    expect(
      (await call(A, "POST", `/api/reviews/${r.id}/decision`, { decision: "approve" })).status,
    ).toBe(200);
    expect(
      (await call(A, "POST", `/api/reviews/${r.id}/decision`, { decision: "changes" })).status,
    ).toBe(409);
    expect((await call(A, "GET", "/api/reviews/not-a-uuid")).status).toBe(400);
    const badOrigin = await app.handle(
      new Request("http://localhost/api/reviews", {
        method: "POST",
        headers: {
          "x-test-user": A,
          origin: "http://evil.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ artifactId: clip.id }),
      }),
    );
    expect(badOrigin.status).toBe(403);
    expect((await app.handle(new Request("http://localhost/api/reviews"))).status).toBe(401);
  });

  test("the Catch up card approves, or asks for changes, through the review", async () => {
    const actions = createCatchUpActions({ db, reviews } as never);
    const approve = await reviews.create(actor(A), {
      artifactId: (await file(A, "c1.mp4", "Card one")).id,
    });
    const ask = await reviews.create(actor(A), {
      artifactId: (await file(A, "c2.mp4", "Card two")).id,
    });
    const cardOf = async (id: string) =>
      (await cards(A)).find((c) => c.sourceKey === `review:${id}` && c.status === "open")!;
    const c1 = await cardOf(approve.id);
    await actions.act(actor(A), c1.id, {});
    expect((await reviews.get(actor(A), approve.id)).review.status).toBe("approved");
    const c2 = await cardOf(ask.id);
    await actions.deny(actor(A), c2.id);
    expect((await reviews.get(actor(A), ask.id)).review.status).toBe("changes_requested");
  });
});

describe("the clock", () => {
  test("shows a moment as the player does", () => {
    expect(clock(0)).toBe("0:00.0");
    expect(clock(2100)).toBe("0:02.1");
    expect(clock(61_900)).toBe("1:01.9");
    expect(clock(-5)).toBe("0:00.0");
  });
});
