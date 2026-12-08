import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { session, user } from "@zetta/db/schema/auth";
import { auditEvent } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { orgChart, orgPosition } from "@zetta/db/schema/org";
import { and, eq } from "@zetta/db/query";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { createIdentityAccess, createMembershipLookup } from "../identity/access";
import { createPreferenceStore } from "../preferences/store";
import { createPeopleDirectory } from "../people/directory";
import { createProfileStore } from "./store";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
// Whose session list changed, as `onSessionsChanged` reported it.
const changed: string[] = [];
const A = `prof-a-${uuidv7()}`;
const B = `prof-b-${uuidv7()}`;
const UNENROLLED = `prof-u-${uuidv7()}`;
const S_THIS = `sess-this-${uuidv7()}`;
const S_OTHER = `sess-other-${uuidv7()}`;
const S_EXPIRED = `sess-old-${uuidv7()}`;
const S_B = `sess-b-${uuidv7()}`;
const CHART = uuidv7();
const PRESET = { kind: "preset", preset: "blob", colors: ["#336699", "#ffcc00"] };
const IMAGE = { kind: "image", src: "data:image/webp;base64,UklGRg==" };

suite("profile against compose postgres", () => {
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
    createMembershipLookup(db),
  );
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    profile: {
      access,
      profile: createProfileStore(db),
      people: createPeopleDirectory(db),
      currentSessionId: async (headers) => headers.get("x-test-session") ?? undefined,
      onSessionsChanged: (userId) => void changed.push(userId),
    },
    preferences: { access, preferences: createPreferenceStore(db) },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const call = (
    as: string,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "x-test-user": as,
          origin: "http://web.test",
          "content-type": "application/json",
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  const profile = async (as: string) =>
    ((await (await call(as, "GET", "/api/profile")).json()) as { profile: Record<string, unknown> })
      .profile;

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values(
      [
        [A, "Ada Test"],
        [B, "Bob Test"],
        [UNENROLLED, "Una Test"],
      ].map(([id, name]) => ({
        id: id!,
        name: name!,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await db.insert(membership).values(
      [A, B].map((userId) => ({
        userId,
        status: "active" as const,
        joinedAt: now,
        updatedAt: now,
      })),
    );
    const hour = 3_600_000;
    const row = (id: string, userId: string, ageHours: number, expiresInHours: number) => ({
      id,
      userId,
      token: `token-${id}`,
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Firefox/130.0",
      createdAt: new Date(now.getTime() - ageHours * hour),
      updatedAt: now,
      expiresAt: new Date(now.getTime() + expiresInHours * hour),
    });
    await db
      .insert(session)
      .values([
        row(S_OTHER, A, 5, 100),
        row(S_THIS, A, 1, 100),
        row(S_EXPIRED, A, 50, -1),
        row(S_B, B, 2, 100),
      ]);
  });
  afterAll(async () => {
    await db.delete(orgPosition).where(eq(orgPosition.chartId, CHART));
    await db.delete(orgChart).where(eq(orgChart.id, CHART));
    await cleanupTestUsers(db, [A, B, UNENROLLED]);
  });

  test("a person with no changes has their name, email and no avatar", async () => {
    expect(await profile(A)).toEqual({
      name: "Ada Test",
      email: `${A}@example.invalid`,
      avatar: null,
      jobTitle: "",
      department: "",
      about: "",
      timezone: "",
      contact: "",
    });
  });

  test("the profile lines are trimmed and saved, and change only that person", async () => {
    const res = await call(A, "PATCH", "/api/profile", {
      jobTitle: "  Head of design ",
      department: "Product",
      about: "I draw boxes.\nAnd arrows.",
      timezone: "America/Sao_Paulo",
      contact: "ada@example.invalid",
    });
    expect(res.status).toBe(200);
    expect(await profile(A)).toMatchObject({
      name: "Ada Test",
      jobTitle: "Head of design",
      department: "Product",
      about: "I draw boxes.\nAnd arrows.",
      timezone: "America/Sao_Paulo",
      contact: "ada@example.invalid",
    });
    expect(await profile(B)).toMatchObject({ jobTitle: "", timezone: "" });
  });

  test("a change to one line leaves the others, and an empty value clears a line", async () => {
    await call(A, "PATCH", "/api/profile", { department: "" });
    expect(await profile(A)).toMatchObject({ department: "", jobTitle: "Head of design" });
    await call(A, "PATCH", "/api/profile", { avatar: PRESET });
    expect(await profile(A)).toMatchObject({ jobTitle: "Head of design", avatar: PRESET });
    await call(A, "PATCH", "/api/profile", { avatar: null });
  });

  test.each([
    ["a job title over 80 characters", { jobTitle: "a".repeat(81) }],
    ["a department over 80 characters", { department: "a".repeat(81) }],
    ["an about text over 1000 characters", { about: "a".repeat(1001) }],
    ["a contact line over 200 characters", { contact: "a".repeat(201) }],
    ["a time zone that does not exist", { timezone: "Mars/Olympus" }],
    ["an offset as a time zone", { timezone: "+02:00" }],
    ["HTML in the job title", { jobTitle: "<img src=x onerror=alert(1)>" }],
    ["HTML in the about text", { about: "hello <script>x</script>" }],
    ["a line break in the contact line", { contact: "a\nb" }],
  ])("%s is refused", async (_what, body) => {
    const res = await call(A, "PATCH", "/api/profile", body);
    expect(res.status).toBe(400);
    expect((await profile(A)).jobTitle).toBe("Head of design");
  });

  test("members read each other's lines through /api/people, without the email, and a seat title stands in for a missing job title", async () => {
    const res = await call(B, "GET", "/api/people");
    expect(res.status).toBe(200);
    const { items: people } = (await res.json()) as { items: Record<string, unknown>[] };
    const ada = people.find((p) => p.userId === A)!;
    expect(ada).toMatchObject({
      name: "Ada Test",
      jobTitle: "Head of design",
      title: "Head of design",
      about: "I draw boxes.\nAnd arrows.",
      contact: "ada@example.invalid",
    });
    expect(Object.keys(ada)).not.toContain("email");
    expect(Object.keys(ada)).not.toContain("timezone");
    expect(JSON.stringify(people)).not.toContain(`${A}@example.invalid`.replace(A, B));
    const bob = people.find((p) => p.userId === B)!;
    expect(bob).toMatchObject({ jobTitle: "", title: "" });
    await db.insert(orgChart).values({ id: CHART, name: "Company" });
    await db.insert(orgPosition).values({
      chartId: CHART,
      rank: "ceo",
      title: "Chief of staff",
      seat: "person",
      userId: B,
    });
    const again = (await (await call(A, "GET", "/api/people")).json()) as {
      items: { userId: string; jobTitle: string; title: string }[];
    };
    expect(again.items.find((p) => p.userId === B)).toMatchObject({
      jobTitle: "",
      title: "Chief of staff",
    });
    expect(again.items.find((p) => p.userId === A)?.title).toBe("Head of design");
  });

  test("/api/people narrows by name, title or department with ?q=, and needs an active member", async () => {
    const named = (await (await call(A, "GET", "/api/people?q=bob")).json()) as {
      items: { userId: string }[];
    };
    expect(named.items.map((p) => p.userId)).toContain(B);
    expect(named.items.map((p) => p.userId)).not.toContain(A);
    const byTitle = (await (await call(A, "GET", "/api/people?q=head%20of")).json()) as {
      items: { userId: string }[];
    };
    expect(byTitle.items.map((p) => p.userId)).toContain(A);
    expect((await call(UNENROLLED, "GET", "/api/people")).status).toBe(403);
  });

  test("/api/people is a page, with q and a cursor together, and reads one member by userId", async () => {
    const get = (path: string) => call(A, "GET", path);
    const all = await expectPage<{ userId: string }>(get, "/api/people");
    expect(all.map((p) => p.userId)).toEqual(expect.arrayContaining([A, B]));
    // Both are named "… Test": `q` narrows first, and the cursor walks what is left.
    const named = await expectPage<{ userId: string }>(get, "/api/people?q=%20test");
    expect(named.map((p) => p.userId)).toEqual(expect.arrayContaining([A, B]));
    expect(named.map((p) => p.userId)).not.toContain(UNENROLLED);
    const one = await expectPage<{ userId: string }>(get, `/api/people?userId=${B}`);
    expect(one.map((p) => p.userId)).toEqual([B]);
    expect(await expectPage(get, `/api/people?userId=${UNENROLLED}`)).toEqual([]);
  });

  test("a new name is trimmed, saved, and changes only that person", async () => {
    const res = await call(A, "PATCH", "/api/profile", { name: "  Ada Lovelace  " });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { profile: { name: string } }).profile.name).toBe("Ada Lovelace");
    expect((await profile(A)).name).toBe("Ada Lovelace");
    expect((await profile(B)).name).toBe("Bob Test");
  });

  test.each([
    ["an empty name", { name: "   " }],
    ["a name of 81 characters", { name: "a".repeat(81) }],
    ["a name with a control character", { name: "Ada\u0007" }],
    ["an email", { email: "other@example.invalid" }],
    ["an unknown key", { name: "Ada", role: "admin" }],
  ])("%s is refused", async (_what, body) => {
    const res = await call(A, "PATCH", "/api/profile", body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("INVALID_REQUEST");
    expect((await profile(A)).email).toBe(`${A}@example.invalid`);
  });

  test("a preset and an uploaded image are kept, and null clears the picture", async () => {
    const res = await call(A, "PATCH", "/api/profile", { avatar: PRESET });
    expect(res.status).toBe(200);
    expect((await profile(A)).avatar).toEqual(PRESET);
    // An uploaded picture is sent as a link to the stored file, not as base64 (see avatars.integration.test.ts).
    const uploaded = await call(A, "PATCH", "/api/profile", { avatar: IMAGE });
    expect(uploaded.status).toBe(200);
    expect((await profile(A)).avatar).toMatchObject({
      kind: "image",
      src: expect.stringMatching(new RegExp(`^/api/avatars/user/${A}\\?v=[a-z0-9]+$`)),
    });
    expect((await profile(B)).avatar).toBeNull();
    await call(A, "PATCH", "/api/profile", { avatar: null });
    expect((await profile(A)).avatar).toBeNull();
  });

  test.each([
    ["an SVG", { kind: "image", src: "data:image/svg+xml;base64,AA==" }],
    [
      "an image over the limit",
      { kind: "image", src: `data:image/png;base64,${"A".repeat(300_000)}` },
    ],
    ["five colors", { ...PRESET, colors: Array(5).fill("#336699") }],
    ["a plain URL", "https://example.invalid/a.png"],
  ])("%s is refused as a picture", async (_what, avatar) => {
    const res = await call(A, "PATCH", "/api/profile", { avatar });
    expect(res.status).toBe(400);
  });

  test("the picture is not part of the layout preferences", async () => {
    await call(A, "PATCH", "/api/profile", { avatar: PRESET });
    const res = await call(A, "GET", "/api/preferences");
    // Not a list of every key: it went stale each time a preference was added. The point is only that the picture stays out.
    expect(((await res.json()) as { preferences: object }).preferences).not.toHaveProperty(
      "avatar",
    );
    await call(A, "PATCH", "/api/profile", { avatar: null });
  });

  test("a write from an untrusted origin is refused", async () => {
    const res = await call(
      A,
      "PATCH",
      "/api/profile",
      { name: "Mallory" },
      { origin: "http://evil.test" },
    );
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("UNTRUSTED_ORIGIN");
    expect((await profile(A)).name).toBe("Ada Lovelace");
  });

  test("someone who has not joined yet has no profile to read or change", async () => {
    expect((await call(UNENROLLED, "GET", "/api/profile")).status).toBe(403);
    expect((await call(UNENROLLED, "PATCH", "/api/profile", { name: "Una" })).status).toBe(403);
    const [row] = await db.select({ name: user.name }).from(user).where(eq(user.id, UNENROLLED));
    expect(row?.name).toBe("Una Test");
  });

  test("the session list holds only this person's live sessions, this browser first, with no token", async () => {
    const res = await call(A, "GET", "/api/profile/sessions", undefined, {
      "x-test-session": S_THIS,
    });
    const { items: sessions } = (await res.json()) as { items: Record<string, unknown>[] };
    expect(sessions.map((s) => [s.id, s.device])).toEqual([
      [S_THIS, "this"],
      [S_OTHER, "other"],
    ]);
    expect(Object.keys(sessions[0]!).sort()).toEqual([
      "browser",
      "client",
      "createdAt",
      "device",
      "form",
      "id",
      "ipAddress",
      "lastActiveAt",
      "online",
      "os",
      "userAgent",
    ]);
    // Whatever else the row says, the token that signs a browser in is never part of it.
    expect(JSON.stringify(sessions)).not.toContain("token-");
  });

  test("a session says what device it is, and is online only while its live channel was touched lately", async () => {
    const list = async () =>
      (
        (await (
          await call(A, "GET", "/api/profile/sessions", undefined, { "x-test-session": S_THIS })
        ).json()) as {
          items: {
            id: string;
            online: boolean;
            browser: string;
            os: string;
            form: string;
            client: string;
          }[];
        }
      ).items;
    const byId = (rows: Awaited<ReturnType<typeof list>>, id: string) =>
      rows.find((r) => r.id === id)!;
    let rows = await list();
    expect(byId(rows, S_OTHER)).toMatchObject({
      browser: "Firefox",
      os: "macOS",
      form: "computer",
      client: "browser",
      online: false,
    });
    // This browser is the one asking, so it is online even before its own live channel opened.
    expect(byId(rows, S_THIS).online).toBe(true);
    await db.update(session).set({ lastActiveAt: new Date() }).where(eq(session.id, S_OTHER));
    expect(byId(await list(), S_OTHER).online).toBe(true);
    await db
      .update(session)
      .set({ lastActiveAt: new Date(Date.now() - 5 * 60_000) })
      .where(eq(session.id, S_OTHER));
    rows = await list();
    expect(byId(rows, S_OTHER).online).toBe(false);
    await db.update(session).set({ lastActiveAt: null }).where(eq(session.id, S_OTHER));
  });

  test("the session list is a page that keeps this browser first and never shows another person's", async () => {
    const rows = await expectPage<{ id: string }>(
      (path) => call(A, "GET", path, undefined, { "x-test-session": S_THIS }),
      "/api/profile/sessions",
    );
    expect(rows.map((s) => s.id)).toEqual([S_THIS, S_OTHER]);
    // The older one asking: it comes first although the other is newer.
    const fromOld = await expectPage<{ id: string }>(
      (path) => call(A, "GET", path, undefined, { "x-test-session": S_OTHER }),
      "/api/profile/sessions",
    );
    expect(fromOld.map((s) => s.id)).toEqual([S_OTHER, S_THIS]);
  });

  test("without a known current session every row is another device", async () => {
    const res = await call(B, "GET", "/api/profile/sessions");
    const { items: sessions } = (await res.json()) as {
      items: { id: string; device: string }[];
    };
    expect(sessions).toEqual([expect.objectContaining({ id: S_B, device: "other" })]);
  });
  describe("signing another device out", () => {
    const remove = (as: string, id: string, headers: Record<string, string> = {}) =>
      call(as, "DELETE", `/api/profile/sessions/${id}`, undefined, headers);
    const exists = async (id: string) =>
      (await db.select({ id: session.id }).from(session).where(eq(session.id, id))).length === 1;

    test("the session in use cannot be removed this way", async () => {
      const res = await remove(A, S_THIS, { "x-test-session": S_THIS });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        "CURRENT_SESSION",
      );
      expect(await exists(S_THIS)).toBe(true);
      expect(changed).toEqual([]);
    });

    test("someone else's session is not found, and stays", async () => {
      const res = await remove(A, S_B, { "x-test-session": S_THIS });
      expect(res.status).toBe(404);
      expect(await exists(S_B)).toBe(true);
      expect(changed).toEqual([]);
    });

    test("a request from an untrusted origin changes nothing", async () => {
      const res = await remove(A, S_OTHER, {
        "x-test-session": S_THIS,
        origin: "http://evil.test",
      });
      expect(res.status).toBe(403);
      expect(await exists(S_OTHER)).toBe(true);
    });

    test("another device is signed out: its row goes, the person's other devices are told, and it is audited", async () => {
      const res = await remove(A, S_OTHER, { "x-test-session": S_THIS });
      expect(res.status).toBe(200);
      expect(await exists(S_OTHER)).toBe(false);
      expect(await exists(S_THIS)).toBe(true);
      expect(await exists(S_B)).toBe(true);
      expect(changed).toEqual([A]);
      const audit = await db
        .select({ detail: auditEvent.detail, subjectId: auditEvent.subjectId })
        .from(auditEvent)
        .where(and(eq(auditEvent.ownerUserId, A), eq(auditEvent.kind, "connection")));
      expect(audit).toContainEqual({ detail: "session:revoked", subjectId: S_OTHER });
      // Gone for good: a second try finds nothing.
      expect((await remove(A, S_OTHER, { "x-test-session": S_THIS })).status).toBe(404);
    });
  });
});
