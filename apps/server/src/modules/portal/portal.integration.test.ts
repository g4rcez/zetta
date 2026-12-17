import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb, tenant } from "@zetta/db";
import { and, eq, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { attentionItem, auditEvent } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { portal, portalAccess, portalItem } from "@zetta/db/schema/portals";
import { review } from "@zetta/db/schema/reviews";
import { Elysia } from "elysia";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../app";
import { cleanupTestUsers, dropTestWorkspaces } from "../../test-support/db-cleanup";
import { createArtifactStore } from "../artifacts/store";
import { AccessError, createIdentityAccess } from "../identity/access";
import { createReviews, ReviewError } from "../reviews/service";
import { createTestSettings } from "../settings/testing";
import { createPortalRoutes } from "./routes";
import { createPortals, PortalError } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const OWNER_1 = `portal-a-${uuidv7()}`;
const OWNER_2 = `portal-b-${uuidv7()}`;
const W1 = uuidv7();
const W2 = uuidv7();
const actor = (userId: string) => ({ userId }) as never;
const BODY = "bytes of a small clip: 0123456789";

suite("client portals against postgres", () => {
  const config = { DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never;
  const db = createDb(config);
  const login = createDb(config, { wall: "off" });
  const settings = createTestSettings();
  let root: string;
  let artifacts: ReturnType<typeof createArtifactStore>;
  let reviews: ReturnType<typeof createReviews>;
  let portals: ReturnType<typeof createPortals>;
  let access: ReturnType<typeof createIdentityAccess>;
  let app: ReturnType<typeof createApp>;

  const in1 = <T>(work: () => Promise<T>) => tenant.run(W1, work);
  const in2 = <T>(work: () => Promise<T>) => tenant.run(W2, work);

  /** A review of a small video, shown in a new portal with one link. Runs in the caller's workspace. */
  async function shared(owner: string, title: string, role: "viewer" | "approver" = "viewer") {
    const clip = await artifacts.publish(
      actor(owner),
      { title, fileName: `${title}.mp4`, source: { content: `${BODY} ${title}` } },
      {},
    );
    const r = await reviews.create(actor(owner), { artifactId: clip.id });
    const p = await portals.create(actor(owner), { name: `${title} portal` });
    await portals.addItem(actor(owner), p.id, { kind: "review", refId: r.id });
    const link = await portals.createAccess(actor(owner), p.id, { label: "Ana at Acme", role });
    return { clip, review: r, portal: p, ...link };
  }
  /** Runs `work` as a request that came in on a link, with no person signed in. */
  const via = <T>(
    token: string,
    work: (ctx: NonNullable<Awaited<ReturnType<typeof portals.open>>>) => Promise<T>,
  ) =>
    tenant.open(async () => {
      const ctx = await portals.open(token);
      if (!ctx) throw new Error("the link did not open");
      return work(ctx);
    });
  const opens = (token: string) => tenant.open(() => portals.open(token));

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "portal-it-"));
    await settings.set("portals", "on");
    artifacts = createArtifactStore(db, root, settings.service);
    reviews = createReviews(db, {});
    portals = createPortals(db, {
      reviews,
      artifacts,
      settings: settings.service,
      actorFor: async (userId) => actor(userId),
    });
    const now = new Date();
    await login.insert(user).values(
      [OWNER_1, OWNER_2].map((id) => ({
        id,
        name: id,
        email: `${id}@t.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await login.insert(membership).values(
      [OWNER_1, OWNER_2].map((userId) => ({
        userId,
        status: "active" as const,
        joinedAt: now,
        updatedAt: now,
      })),
    );
    await login.execute(
      sql`insert into zetta.workspace (id, slug, name) values (${W1}, ${`portal-a-${tag}`}, 'A'), (${W2}, ${`portal-b-${tag}`}, 'B')`,
    );
    access = createIdentityAccess(
      {
        api: {
          async getSession({ headers }) {
            const id = headers.get("x-test-user");
            return id ? { user: { id } } : null;
          },
        },
      },
      async (userId) => ({ isAdmin: false, workspaceId: userId === OWNER_2 ? W2 : W1 }),
    );
    app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      portal: { access, portals },
      webOrigin: "http://web.test",
      desktopOrigins: [],
      drain: () => {},
    });
  });
  afterAll(async () => {
    await cleanupTestUsers(login, [OWNER_1, OWNER_2]);
    await dropTestWorkspaces(login, [W1, W2]);
    await rm(root, { recursive: true, force: true });
  });

  const publicCall = (path: string, init: RequestInit = {}) =>
    tenant.open(() =>
      app.handle(
        new Request(`http://localhost${path}`, {
          ...init,
          headers: { origin: "http://web.test", ...(init.headers as object) },
        }),
      ),
    );
  const post = (path: string, body: object, headers: Record<string, string> = {}) =>
    publicCall(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const owner = (as: string, method: string, path: string, body?: object) =>
    tenant.open(() =>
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
      ),
    );

  test("a link is shown once and only its hash is kept", async () => {
    const made = await in1(() => shared(OWNER_1, "reel"));
    expect(made.token.startsWith("zpt_")).toBe(true);
    const [row] = await in1(() =>
      db.select().from(portalAccess).where(eq(portalAccess.id, made.access.id)),
    );
    expect(row!.tokenHash).toHaveLength(64);
    expect(row!.tokenHash).not.toContain(made.token);
    const view = await in1(() => portals.get(actor(OWNER_1), made.portal.id));
    expect(JSON.stringify(view)).not.toContain(made.token);
    expect(JSON.stringify(view)).not.toContain(row!.tokenHash);
  });

  test("a link opens in its own workspace and shows what was shared, with the outsiders' notes and not the owner's", async () => {
    const made = await in2(() => shared(OWNER_2, "teaser"));
    await in2(() =>
      reviews.addNote(actor(OWNER_2), made.review.id, {
        body: "internal remark",
        anchor: { kind: "none" },
      }),
    );
    const seen = await via(made.token, async (ctx) => {
      expect(ctx.workspaceId).toBe(W2);
      expect(ctx.label).toBe("Ana at Acme");
      await portals.note(ctx, made.review.id, {
        body: "<img src=x onerror=alert(1)> make it louder",
        name: "<b>Ana</b>",
        anchor: { kind: "time", timeMs: 2100 },
      });
      return portals.view(ctx);
    });
    expect(seen.portal).toEqual({ name: "teaser portal", role: "viewer", label: "Ana at Acme" });
    const [item] = seen.reviews;
    expect(item!.title).toBe("teaser");
    expect(item!.versions).toHaveLength(1);
    expect(item!.notes.map((n) => n.body)).toEqual(["<img src=x onerror=alert(1)> make it louder"]);
    expect(item!.notes[0]!.authorName).toBe("<b>Ana</b>");
    expect(JSON.stringify(seen)).not.toContain("internal remark");
    // The owner sees the outsider's note in the review, written by an external author.
    const owned = await in2(() => reviews.get(actor(OWNER_2), made.review.id));
    expect(owned.notes.filter((n) => n.authorKind === "external")).toHaveLength(1);
  });

  test("a note needs a name and a body of a fair size", async () => {
    const made = await in1(() => shared(OWNER_1, "names"));
    await via(made.token, async (ctx) => {
      const base = { anchor: { kind: "none" } as const };
      const bad = (v: { body: string; name: string }) =>
        portals.note(ctx, made.review.id, { ...base, ...v }).then(
          () => "written",
          (e) => (e instanceof ReviewError ? e.code : "other"),
        );
      expect(await bad({ body: "  ", name: "Ana" })).toBe("BAD_ANCHOR");
      expect(await bad({ body: "x".repeat(2001), name: "Ana" })).toBe("BAD_ANCHOR");
      expect(await bad({ body: "ok", name: " " })).toBe("BAD_ANCHOR");
      expect(await bad({ body: "ok", name: "n".repeat(81) })).toBe("BAD_ANCHOR");
      expect(await bad({ body: "ok", name: "Ana" })).toBe("written");
    });
  });

  test("a link reaches only the items of its own portal, in its own workspace", async () => {
    const mine = await in1(() => shared(OWNER_1, "mine", "approver"));
    const other = await in1(() => shared(OWNER_1, "other"));
    const foreign = await in2(() => shared(OWNER_2, "foreign"));
    await via(mine.token, async (ctx) => {
      const refused = (work: Promise<unknown>) =>
        work.then(
          () => "allowed",
          (e) => (e instanceof AccessError ? e.code : String(e)),
        );
      const note = { body: "hi", name: "Ana", anchor: { kind: "none" } as const };
      // A review of the same owner that is in another portal, and one of another workspace.
      expect(await refused(portals.note(ctx, other.review.id, note))).toBe("NOT_FOUND");
      expect(await refused(portals.note(ctx, foreign.review.id, note))).toBe("NOT_FOUND");
      expect(
        await refused(portals.file(ctx, other.review.id, other.review.currentVersionId!)),
      ).toBe("NOT_FOUND");
      // The version of another review under this portal's own review id.
      expect(await refused(portals.file(ctx, mine.review.id, other.review.currentVersionId!))).toBe(
        "NOT_FOUND",
      );
      expect(await refused(portals.decide(ctx, other.review.id, "approve"))).toBe("NOT_FOUND");
      const view = await portals.view(ctx);
      expect(view.reviews.map((r) => r.id)).toEqual([mine.review.id]);
    });
    // The other workspace's link cannot reach this one either.
    await via(foreign.token, async (ctx) => {
      const view = await portals.view(ctx);
      expect(view.reviews.map((r) => r.id)).toEqual([foreign.review.id]);
      const got = await portals.file(ctx, mine.review.id, mine.review.currentVersionId!).then(
        () => "allowed",
        () => "refused",
      );
      expect(got).toBe("refused");
    });
  });

  test("a wrong, old, closed or switched-off link opens nothing", async () => {
    const live = await in1(() => shared(OWNER_1, "live"));
    expect(await opens(live.token)).not.toBeNull();
    expect(await opens("zpt_not-a-link")).toBeNull();
    expect(await opens("abc")).toBeNull();
    expect(await opens(`zpt_${"x".repeat(200)}`)).toBeNull();
    // Revoked.
    const revoked = await in1(() => shared(OWNER_1, "revoked"));
    await in1(() => portals.revokeAccess(actor(OWNER_1), revoked.portal.id, revoked.access.id));
    expect(await opens(revoked.token)).toBeNull();
    // Expired.
    const old = await in1(() => shared(OWNER_1, "old"));
    await in1(() =>
      db
        .update(portalAccess)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(portalAccess.id, old.access.id)),
    );
    expect(await opens(old.token)).toBeNull();
    // Paused, then back.
    const paused = await in1(() => shared(OWNER_1, "paused"));
    await in1(() => portals.update(actor(OWNER_1), paused.portal.id, { status: "paused" }));
    expect(await opens(paused.token)).toBeNull();
    await in1(() => portals.update(actor(OWNER_1), paused.portal.id, { status: "active" }));
    expect(await opens(paused.token)).not.toBeNull();
    // Closed for good.
    await in1(() => portals.update(actor(OWNER_1), paused.portal.id, { status: "revoked" }));
    expect(await opens(paused.token)).toBeNull();
    // Deleted: its links go with it.
    const gone = await in1(() => shared(OWNER_1, "gone"));
    await in1(() => portals.remove(actor(OWNER_1), gone.portal.id));
    expect(await opens(gone.token)).toBeNull();
    // Portals switched off.
    await settings.set("portals", "off");
    try {
      expect(await opens(live.token)).toBeNull();
      const refused = await in1(() => portals.create(actor(OWNER_1), { name: "x" })).then(
        () => "made",
        (e) => (e instanceof PortalError ? e.code : "other"),
      );
      expect(refused).toBe("PORTALS_OFF");
    } finally {
      await settings.set("portals", "on");
    }
    expect(await opens(live.token)).not.toBeNull();
  });

  test("a rotated link stops the old address at once", async () => {
    const made = await in1(() => shared(OWNER_1, "rotate", "approver"));
    const next = await in1(() =>
      portals.rotateAccess(actor(OWNER_1), made.portal.id, made.access.id),
    );
    expect(next.token).not.toBe(made.token);
    expect(await opens(made.token)).toBeNull();
    const ctx = await opens(next.token);
    expect(ctx?.label).toBe("Ana at Acme");
    expect(ctx?.role).toBe("approver");
  });

  test("only an approver link decides, and the owner is told", async () => {
    const viewer = await in1(() => shared(OWNER_1, "viewer-only", "viewer"));
    const refused = await via(viewer.token, (ctx) =>
      portals.decide(ctx, viewer.review.id, "approve").then(
        () => "decided",
        (e) => (e instanceof PortalError ? e.code : "other"),
      ),
    );
    expect(refused).toBe("READ_ONLY");

    const made = await in1(() => shared(OWNER_1, "to-approve", "approver"));
    expect(
      await in1(() =>
        db
          .select()
          .from(attentionItem)
          .where(
            and(eq(attentionItem.subjectId, made.review.id), eq(attentionItem.kind, "review")),
          ),
      ),
    ).toHaveLength(1);
    const row = await via(made.token, (ctx) => portals.decide(ctx, made.review.id, "approve"));
    expect(row.status).toBe("approved");
    // The same decision again changes nothing.
    await via(made.token, (ctx) => portals.decide(ctx, made.review.id, "approve"));
    const [state] = await in1(() =>
      db.select().from(portalItem).where(eq(portalItem.reviewId, made.review.id)),
    );
    expect(state!.state).toBe("approved");
    const cards = await in1(() =>
      db.select().from(attentionItem).where(eq(attentionItem.subjectId, made.review.id)),
    );
    expect(cards.find((c) => c.kind === "review")?.status).not.toBe("open");
    expect(cards.filter((c) => c.kind === "portal_decision")).toHaveLength(1);
    const trail = await in1(() =>
      db
        .select()
        .from(auditEvent)
        .where(and(eq(auditEvent.kind, "portal"), eq(auditEvent.subjectId, made.access.id))),
    );
    expect(trail.map((e) => e.detail)).toContain("ext_approved");
  });

  test("asking for changes closes the decision and a second one is refused", async () => {
    const made = await in1(() => shared(OWNER_1, "to-change", "approver"));
    const row = await via(made.token, (ctx) => portals.decide(ctx, made.review.id, "changes"));
    expect(row.status).toBe("changes_requested");
    const [state] = await in1(() =>
      db.select().from(portalItem).where(eq(portalItem.reviewId, made.review.id)),
    );
    expect(state!.state).toBe("changes_requested");
    const again = await via(made.token, (ctx) =>
      portals.decide(ctx, made.review.id, "approve").then(
        () => "decided",
        (e) => (e instanceof ReviewError ? e.code : "other"),
      ),
    );
    expect(again).toBe("BAD_STATE");
    const [r] = await in1(() => db.select().from(review).where(eq(review.id, made.review.id)));
    expect(r!.status).toBe("changes_requested");
  });

  test("another person cannot manage a portal, or show a review that is not theirs in it", async () => {
    const made = await in1(() => shared(OWNER_1, "private"));
    const refused = (work: Promise<unknown>) =>
      work.then(
        () => "allowed",
        (e) => (e instanceof AccessError ? e.code : String(e)),
      );
    expect(await in2(() => refused(portals.get(actor(OWNER_2), made.portal.id)))).toBe("NOT_FOUND");
    expect(await in1(() => refused(portals.get(actor(OWNER_2), made.portal.id)))).toBe("NOT_FOUND");
    expect(
      await in1(() =>
        refused(portals.createAccess(actor(OWNER_2), made.portal.id, { label: "me" })),
      ),
    ).toBe("NOT_FOUND");
    expect(
      await in1(() =>
        refused(
          portals.addItem(actor(OWNER_2), made.portal.id, {
            kind: "review",
            refId: made.review.id,
          }),
        ),
      ),
    ).toBe("NOT_FOUND");
    const other = await in1(() => shared(OWNER_1, "second"));
    // The owner cannot put a review that is someone else's into a portal.
    expect(
      await in1(() =>
        refused(
          portals.addItem(actor(OWNER_2), other.portal.id, {
            kind: "review",
            refId: made.review.id,
          }),
        ),
      ),
    ).toBe("NOT_FOUND");
  });

  test("the public page answers with a link that does not work the same way every time, and never caches", async () => {
    const made = await in1(() => shared(OWNER_1, "page", "approver"));
    const ok = await publicCall(`/api/portal/${made.token}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.headers.get("x-robots-tag")).toContain("noindex");
    expect(ok.headers.get("referrer-policy")).toBe("no-referrer");
    const body = (await ok.json()) as { portal: { name: string }; reviews: { id: string }[] };
    expect(body.portal.name).toBe("page portal");
    expect(body.reviews[0]!.id).toBe(made.review.id);

    const old = await in1(() => shared(OWNER_1, "page-old"));
    await in1(() => portals.revokeAccess(actor(OWNER_1), old.portal.id, old.access.id));
    const answers = await Promise.all(
      [`/api/portal/zpt_wrong`, `/api/portal/${old.token}`, `/api/portal/nope`].map(async (p) => {
        const r = await publicCall(p);
        return [r.status, await r.text(), r.headers.get("x-robots-tag")];
      }),
    );
    expect(answers[0]![0]).toBe(404);
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(String(answers[0]![1])).toContain("This link does not work.");
  });

  test("a note or a decision from another origin is refused, a viewer cannot decide, a bad position is a 400", async () => {
    const made = await in1(() => shared(OWNER_1, "post", "viewer"));
    const base = `/api/portal/${made.token}/reviews/${made.review.id}`;
    const hostile = await post(
      `${base}/notes`,
      { body: "hi", name: "Ana" },
      { origin: "http://evil.test" },
    );
    expect(hostile.status).toBe(403);
    expect(((await hostile.json()) as { error: { code: string } }).error.code).toBe(
      "UNTRUSTED_ORIGIN",
    );
    const noOrigin = await publicCall(`${base}/notes`, {
      method: "POST",
      headers: { origin: "", "content-type": "application/json" },
      body: JSON.stringify({ body: "hi", name: "Ana" }),
    });
    expect(noOrigin.status).toBe(403);

    const good = await post(`${base}/notes`, {
      body: "<script>1</script>",
      name: "Ana",
      anchor: { kind: "point", x: 0.5, y: 0.25, timeMs: 1000 },
    });
    expect(good.status).toBe(200);
    const badAnchor = await post(`${base}/notes`, {
      body: "x",
      name: "Ana",
      anchor: { kind: "point", x: 2, y: 0 },
    });
    expect(badAnchor.status).toBe(400);
    const unknownField = await post(`${base}/notes`, {
      body: "x",
      name: "Ana",
      authorKind: "person",
    });
    expect(unknownField.status).toBe(400);
    const decision = await post(`${base}/decision`, { decision: "approve" });
    expect(decision.status).toBe(403);
    expect(((await decision.json()) as { error: { code: string } }).error.code).toBe("READ_ONLY");
    const big = await publicCall(`${base}/notes`, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "99999" },
      body: JSON.stringify({ body: "x", name: "Ana" }),
    });
    expect(big.status).toBe(413);
  });

  test("media streams in ranges, from the portal's own route, with the sandbox headers", async () => {
    const made = await in1(() => shared(OWNER_1, "media"));
    const path = `/api/portal/${made.token}/reviews/${made.review.id}/versions/${made.review.currentVersionId}/content`;
    const full = await publicCall(path);
    expect(full.status).toBe(200);
    const text = await full.text();
    expect(text).toBe(`${BODY} media`);
    expect(full.headers.get("content-security-policy")).toContain("sandbox");
    expect(full.headers.get("x-robots-tag")).toContain("noindex");
    expect(full.headers.get("cache-control")).toBe("no-store");
    expect(full.headers.get("content-disposition")).toBe("inline");
    expect(full.headers.get("accept-ranges")).toBe("bytes");

    const part = await publicCall(path, { headers: { range: "bytes=0-4" } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe(text.slice(0, 5));
    expect(part.headers.get("content-range")).toBe(`bytes 0-4/${text.length}`);
    const tail = await publicCall(path, { headers: { range: "bytes=-5" } });
    expect(await tail.text()).toBe(text.slice(-5));
    const past = await publicCall(path, { headers: { range: "bytes=9999-" } });
    expect(past.status).toBe(416);

    // Not this portal's version.
    const other = await in1(() => shared(OWNER_1, "media-other"));
    const wrong = await publicCall(
      `/api/portal/${made.token}/reviews/${made.review.id}/versions/${other.review.currentVersionId}/content`,
    );
    expect(wrong.status).toBe(404);
  });

  test("a script is slowed down: per link, and per address for links that do not open", async () => {
    const made = await in1(() => shared(OWNER_1, "limits"));
    const tight = new Elysia().use(
      createPortalRoutes({ access, portals }, ["http://web.test"], "https://zetta.example.com", {
        read: { max: 2, windowMs: 60_000 },
        write: { max: 1, windowMs: 60_000 },
        bad: { max: 2, windowMs: 60_000 },
      }) as never,
    );
    const hit = (path: string, init?: RequestInit) =>
      tenant.open(() =>
        tight.handle(
          new Request(`http://localhost${path}`, {
            ...init,
            headers: { origin: "http://web.test", ...(init?.headers as object) },
          }),
        ),
      );
    const reads = [] as number[];
    for (let i = 0; i < 3; i++) reads.push((await hit(`/api/portal/${made.token}`)).status);
    expect(reads).toEqual([200, 200, 429]);
    const roomy = new Elysia().use(
      createPortalRoutes({ access, portals }, ["http://web.test"], "https://zetta.example.com", {
        read: { max: 50, windowMs: 60_000 },
        write: { max: 50, windowMs: 60_000 },
        bad: { max: 2, windowMs: 60_000 },
      }) as never,
    );
    const bad = [] as number[];
    for (let i = 0; i < 3; i++)
      bad.push(
        (
          await tenant.open(() =>
            roomy.handle(new Request(`http://localhost/api/portal/zpt_guess${i}`)),
          )
        ).status,
      );
    expect(bad).toEqual([404, 404, 429]);
    const second = await in1(() => shared(OWNER_1, "limits-2"));
    const writes = [] as number[];
    for (let i = 0; i < 2; i++)
      writes.push(
        (
          await hit(`/api/portal/${second.token}/reviews/${second.review.id}/notes`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ body: "hi", name: "Ana" }),
          })
        ).status,
      );
    expect(writes).toEqual([200, 429]);
  });

  test("the owner makes a portal, a link and sees the counters; a switched-off server refuses", async () => {
    const clip = await in1(() =>
      artifacts.publish(
        actor(OWNER_1),
        { title: "owner-flow", fileName: "o.mp4", source: { content: BODY } },
        {},
      ),
    );
    const r = await in1(() => reviews.create(actor(OWNER_1), { artifactId: clip.id }));
    const made = await owner(OWNER_1, "POST", "/api/portals", { name: "Acme" });
    expect(made.status).toBe(201);
    const { portal: p } = (await made.json()) as { portal: { id: string } };
    expect(
      (await owner(OWNER_1, "POST", `/api/portals/${p.id}/items`, { kind: "review", refId: r.id }))
        .status,
    ).toBe(201);
    const link = await owner(OWNER_1, "POST", `/api/portals/${p.id}/links`, {
      label: "Ana",
      role: "approver",
      days: 7,
    });
    expect(link.status).toBe(201);
    const { token, access: shown } = (await link.json()) as {
      token: string;
      access: { expiresAt: string };
    };
    expect(token.startsWith("zpt_")).toBe(true);
    expect(new Date(shown.expiresAt).getTime()).toBeLessThan(Date.now() + 8 * 86_400_000);
    const list = (await (await owner(OWNER_1, "GET", "/api/portals")).json()) as {
      items: {
        id: string;
        withClient: number;
        needsYou: number;
        approved: number;
        links: number;
      }[];
    };
    const mine = list.items.find((i) => i.id === p.id)!;
    expect([mine.withClient, mine.needsYou, mine.approved, mine.links]).toEqual([1, 0, 0, 1]);
    const detail = (await (await owner(OWNER_1, "GET", `/api/portals/${p.id}`)).json()) as {
      links: object[];
      items: { title: string }[];
    };
    expect(detail.items[0]!.title).toBe(r.title);
    expect(JSON.stringify(detail)).not.toContain(token);
    const status = (await (await owner(OWNER_1, "GET", "/api/portals/status")).json()) as {
      enabled: boolean;
      reach: string;
    };
    expect(status.enabled).toBe(true);
    expect(["public", "private", "loopback"]).toContain(status.reach);
    expect(
      (await owner(OWNER_1, "POST", `/api/portals/${p.id}/links`, { label: "x", days: 0 })).status,
    ).toBe(400);
    expect(
      (await owner(OWNER_1, "POST", `/api/portals/${p.id}/links`, { label: "x", role: "admin" }))
        .status,
    ).toBe(400);
    // Another person's portal is not found, and an origin that is not trusted is refused.
    expect((await owner(OWNER_2, "GET", `/api/portals/${p.id}`)).status).toBe(404);
    expect((await owner(OWNER_2, "PATCH", `/api/portals/${p.id}`, { name: "mine" })).status).toBe(
      404,
    );
    // A link is closed from the list.
    const [stored] = await in1(() =>
      db.select().from(portalAccess).where(eq(portalAccess.portalId, p.id)),
    );
    expect(
      (await owner(OWNER_1, "DELETE", `/api/portals/${p.id}/links/${stored!.id}`)).status,
    ).toBe(200);
    expect((await publicCall(`/api/portal/${token}`)).status).toBe(404);
    await settings.set("portals", "off");
    try {
      const off = await owner(OWNER_1, "POST", "/api/portals", { name: "Nope" });
      expect(off.status).toBe(409);
      expect(((await off.json()) as { error: { code: string } }).error.code).toBe("PORTALS_OFF");
      expect(
        (
          (await (await owner(OWNER_1, "GET", "/api/portals/status")).json()) as {
            enabled: boolean;
          }
        ).enabled,
      ).toBe(false);
    } finally {
      await settings.set("portals", "on");
    }
  });

  test("a portal in one workspace is not listed, counted or opened from another", async () => {
    const a = await in1(() => shared(OWNER_1, "wall-a"));
    const rows = await in2(() =>
      db.select({ id: portal.id }).from(portal).where(eq(portal.id, a.portal.id)),
    );
    expect(rows).toEqual([]);
    const seen = await in2(() =>
      db.select({ id: portalAccess.id }).from(portalAccess).where(eq(portalAccess.id, a.access.id)),
    );
    expect(seen).toEqual([]);
    // Only the link's own lookup crosses, and it reads that one table.
    expect((await opens(a.token))?.workspaceId).toBe(W1);
  });
});
