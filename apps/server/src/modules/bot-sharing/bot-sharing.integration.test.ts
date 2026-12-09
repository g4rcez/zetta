// Sharing a bot with chosen people through the API (docs/decisions/bot-sharing.md), against Postgres. Run with ZETTA_TEST_DB=embedded.
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { and, eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, botRevision, botShare } from "@zetta/db/schema/chat";
import { membership } from "@zetta/db/schema/identity";
import { workspaceMember } from "@zetta/db/schema/workspaces";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createChatService } from "../chat/service";
import { createIdentityAccess } from "../identity/access";
import { adminLifecycleHooks } from "../workspaces/identity-hooks";
import { createWorkspaceService } from "../workspaces/service";
import { createBotSharing } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const OWNER = `share-owner-${tag}`;
const ADMIN = `share-admin-${tag}`;
const LISTED = `share-listed-${tag}`;
const OUTSIDER = `share-outsider-${tag}`;
const GONE = `share-gone-${tag}`;
const ALL = [OWNER, ADMIN, LISTED, OUTSIDER, GONE];

type Sharing = {
  visibility: string;
  version: number;
  people: { items: { userId: string; name: string }[]; nextCursor: string | null };
};

suite("sharing a bot with chosen people, against postgres", () => {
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
    async (userId) => ({ isAdmin: userId === ADMIN }),
  );
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat: createChatService(db, { run: (async () => ({})) as never }) },
    botSharing: { access, botSharing: createBotSharing(db) },
    workspaces: { access, workspaces: createWorkspaceService(db) },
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
  const sharing = async (as: string, botId: string, query = "") => {
    const res = await call(as, "GET", `/api/bots/${botId}/sharing${query}`);
    return { status: res.status, body: (await res.json()) as Sharing };
  };
  const share = (
    as: string,
    botId: string,
    version: number,
    visibility: string,
    userIds?: string[],
  ) =>
    call(as, "PUT", `/api/bots/${botId}/sharing`, {
      expectedVersion: version,
      visibility,
      userIds,
    });
  const versionOf = async (id: string) =>
    (await db.select({ v: bot.version }).from(bot).where(eq(bot.id, id)))[0]!.v;
  const listOf = async (botId: string) =>
    (await db.select({ id: botShare.userId }).from(botShare).where(eq(botShare.botId, botId)))
      .map((r) => r.id)
      .sort();
  const sees = async (as: string, botId: string) =>
    (await call(as, "GET", `/api/bots/${botId}`)).status === 200;

  let workspaceId = "";
  let mine = "";
  let secret = "";
  let chief = "";
  let open = "";
  const make = (
    name: string,
    visibility: "private" | "team",
    kind: "specialist" | "chief" = "specialist",
  ) => ({
    ownerUserId: OWNER,
    name,
    slug: `sh-${uuidv7().slice(-12)}`,
    kind,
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
        make("Shared bot", "private"),
        make("Closed bot", "private"),
        make("Owner chief", "private", "chief"),
        make("Open bot", "team"),
      ])
      .returning({ id: bot.id, name: bot.name, workspaceId: bot.workspaceId });
    mine = rows.find((r) => r.name === "Shared bot")!.id;
    secret = rows.find((r) => r.name === "Closed bot")!.id;
    chief = rows.find((r) => r.name === "Owner chief")!.id;
    open = rows.find((r) => r.name === "Open bot")!.id;
    workspaceId = rows[0]!.workspaceId;
    await db.insert(workspaceMember).values(
      ALL.map((userId) => ({
        workspaceId,
        userId,
        role: userId === ADMIN ? ("admin" as const) : ("member" as const),
        status: userId === GONE ? ("removed" as const) : ("active" as const),
        removedAt: userId === GONE ? now : null,
      })),
    );
  });
  afterAll(async () => {
    await cleanupTestUsers(db, ALL);
  });

  test("the owner shares a private bot with a person: they see it, nobody else does", async () => {
    expect(await sees(LISTED, mine)).toBe(false);
    const res = await share(OWNER, mine, await versionOf(mine), "people", [LISTED]);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ visibility: "people" });
    expect(await sees(LISTED, mine)).toBe(true);
    expect(await sees(OUTSIDER, mine)).toBe(false);
    // Managing the list is not using the bot: an administrator who is not on it does not see the bot.
    expect(await sees(ADMIN, mine)).toBe(false);
    const listed = (await (await call(LISTED, "GET", "/api/bots")).json()) as {
      items: { id: string }[];
    };
    expect(listed.items.map((b) => b.id)).toContain(mine);
  });

  test("every change is a new version of the bot with its own revision", async () => {
    const revisions = await db
      .select({ v: botRevision.version, by: botRevision.changedByUserId })
      .from(botRevision)
      .where(eq(botRevision.botId, mine));
    expect(revisions).toEqual([{ v: await versionOf(mine), by: OWNER }]);
  });

  test("bots say who may change their sharing", async () => {
    const read = async (as: string, id: string) =>
      ((await (await call(as, "GET", `/api/bots/${id}`)).json()) as { bot: { canShare: boolean } })
        .bot.canShare;
    expect(await read(OWNER, mine)).toBe(true);
    expect(await read(LISTED, mine)).toBe(false);
    // The owner, and an administrator for a bot they can open that is not private; never a Chief.
    expect(await read(OWNER, open)).toBe(true);
    expect(await read(ADMIN, open)).toBe(true);
    expect(await read(LISTED, open)).toBe(false);
    expect(await read(OWNER, chief)).toBe(false);
    expect((await call(ADMIN, "GET", `/api/bots/${secret}`)).status).toBe(404);
  });

  test("the list comes a page at a time, by name", async () => {
    await share(OWNER, mine, await versionOf(mine), "people", [LISTED, OUTSIDER]);
    const all = await sharing(OWNER, mine);
    expect(all.body.visibility).toBe("people");
    expect(all.body.people.items.map((p) => p.userId).sort()).toEqual([LISTED, OUTSIDER].sort());
    const first = await sharing(OWNER, mine, "?limit=1");
    expect(first.body.people.items).toHaveLength(1);
    expect(first.body.people.nextCursor).not.toBeNull();
    const second = await sharing(OWNER, mine, `?limit=1&cursor=${first.body.people.nextCursor}`);
    expect(second.body.people.items).toHaveLength(1);
    expect(second.body.people.items[0]!.userId).not.toBe(first.body.people.items[0]!.userId);
    expect(second.body.people.nextCursor).toBeNull();
  });

  test("a listed person can neither read nor change the list; a stranger does not know the bot", async () => {
    const version = await versionOf(mine);
    expect((await sharing(LISTED, mine)).status).toBe(403);
    expect((await share(LISTED, mine, version, "team")).status).toBe(403);
    expect((await sharing(OUTSIDER, secret)).status).toBe(404);
    expect((await share(OUTSIDER, secret, 1, "team")).status).toBe(404);
    // A person who is on no list of this one does not even learn it exists.
    await share(OWNER, mine, version, "people", [LISTED]);
    expect((await sharing(OUTSIDER, mine)).status).toBe(404);
    expect(await listOf(mine)).toEqual([LISTED]);
  });

  test("an administrator changes the list of a bot that is not private, and nothing about a private one", async () => {
    const version = await versionOf(mine);
    const res = await share(ADMIN, mine, version, "people", [LISTED, OUTSIDER]);
    expect(res.status).toBe(200);
    expect(await listOf(mine)).toEqual([LISTED, OUTSIDER].sort());
    expect((await sharing(ADMIN, secret)).status).toBe(404);
    expect((await share(ADMIN, secret, 1, "team")).status).toBe(404);
    expect(await sees(ADMIN, secret)).toBe(false);
  });

  test("people who stay on the list keep their row, people who leave it lose the bot", async () => {
    const before = await db.select().from(botShare).where(eq(botShare.botId, mine));
    const kept = before.find((r) => r.userId === LISTED)!;
    await share(OWNER, mine, await versionOf(mine), "people", [LISTED]);
    const after = await db.select().from(botShare).where(eq(botShare.botId, mine));
    expect(after.map((r) => r.userId)).toEqual([LISTED]);
    expect(after[0]!.createdAt.getTime()).toBe(kept.createdAt.getTime());
    expect(await sees(OUTSIDER, mine)).toBe(false);
  });

  test("a list is refused when it is empty, names a stranger, or does not belong with the visibility", async () => {
    const version = await versionOf(mine);
    expect((await share(OWNER, mine, version, "people", [])).status).toBe(400);
    // The owner alone is no list: they already have the bot.
    expect((await share(OWNER, mine, version, "people", [OWNER])).status).toBe(400);
    expect((await share(OWNER, mine, version, "people", [GONE])).status).toBe(400);
    expect((await share(OWNER, mine, version, "people", ["nobody-by-this-id"])).status).toBe(400);
    expect((await share(OWNER, mine, version, "team", [LISTED])).status).toBe(400);
    expect((await share(OWNER, mine, version, "everyone" as never)).status).toBe(400);
    expect(await listOf(mine)).toEqual([LISTED]);
    expect(await versionOf(mine)).toBe(version);
  });

  test("a stale version is a conflict, and a Chief cannot be shared this way", async () => {
    const version = await versionOf(mine);
    expect((await share(OWNER, mine, version - 1, "team")).status).toBe(409);
    expect((await share(OWNER, chief, 1, "people", [LISTED])).status).toBe(400);
    expect(await sees(LISTED, chief)).toBe(false);
  });

  test("making the bot team or private takes the list with it", async () => {
    await share(OWNER, mine, await versionOf(mine), "team");
    expect(await listOf(mine)).toEqual([]);
    expect(await sees(OUTSIDER, mine)).toBe(true);
    await share(OWNER, mine, await versionOf(mine), "people", [LISTED]);
    expect(await sees(OUTSIDER, mine)).toBe(false);
    const patched = await call(OWNER, "PATCH", `/api/bots/${mine}`, {
      expectedVersion: await versionOf(mine),
      patch: { visibility: "private" },
    });
    expect(patched.status).toBe(200);
    expect(await listOf(mine)).toEqual([]);
    expect(await sees(LISTED, mine)).toBe(false);
    // Widening it to people again starts from an empty list: nobody comes back by themselves.
    await share(OWNER, mine, await versionOf(mine), "people", [OUTSIDER]);
    expect(await sees(LISTED, mine)).toBe(false);
    expect(await sees(OUTSIDER, mine)).toBe(true);
  });

  test("the ordinary bot routes do not make a bot `people`", async () => {
    const res = await call(OWNER, "PATCH", `/api/bots/${mine}`, {
      expectedVersion: await versionOf(mine),
      patch: { visibility: "people" },
    });
    expect(res.status).toBe(400);
  });

  test("a person who was removed and comes back gets none of the bots shared with them", async () => {
    await db
      .insert(botShare)
      .values({ botId: mine, userId: GONE, grantedByUserId: OWNER, workspaceId });
    await db.update(bot).set({ visibility: "people" }).where(eq(bot.id, mine));
    // While removed, the row they were left on opens nothing and is not listed.
    expect(await sees(GONE, mine)).toBe(false);
    expect((await sharing(OWNER, mine)).body.people.items.map((p) => p.userId)).not.toContain(GONE);
    await db.transaction((tx) =>
      adminLifecycleHooks.replaced!(tx as never, { previous: GONE, next: OWNER }),
    );
    const back = await db
      .select({ status: workspaceMember.status })
      .from(workspaceMember)
      .where(and(eq(workspaceMember.userId, GONE), eq(workspaceMember.workspaceId, workspaceId)));
    expect(back[0]!.status).toBe("active");
    expect(await listOf(mine)).not.toContain(GONE);
    expect(await sees(GONE, mine)).toBe(false);
  });

  test("anyone in the workspace can look up people to share with, without e-mail addresses or removed people", async () => {
    const res = await call(OUTSIDER, "GET", `/api/workspace/people?q=${tag}&limit=100`);
    expect(res.status).toBe(200);
    const page = (await res.json()) as { items: { userId: string; isYou: boolean }[] };
    const ids = page.items.map((p) => p.userId);
    expect(ids).toContain(LISTED);
    expect(ids).toContain(OUTSIDER);
    expect(page.items.find((p) => p.userId === OUTSIDER)!.isYou).toBe(true);
    expect(JSON.stringify(page)).not.toContain("example.invalid");
    const narrowed = (await (
      await call(OUTSIDER, "GET", `/api/workspace/people?q=share-listed-${tag}`)
    ).json()) as { items: { userId: string }[] };
    expect(narrowed.items.map((p) => p.userId)).toEqual([LISTED]);
    const anonymous = await app.handle(new Request("http://localhost/api/workspace/people"));
    expect(anonymous.status).toBe(401);
  });
});
