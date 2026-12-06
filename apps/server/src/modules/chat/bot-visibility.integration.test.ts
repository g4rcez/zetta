// A bot of visibility `people` (docs/decisions/bot-sharing.md): the owner and the people on its list see it, nobody else does. The list is
// written straight into `bot_share` here; the routes that write it have their own test (bot-sharing.integration.test.ts).
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { and, eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, botShare } from "@zetta/db/schema/chat";
import { membership } from "@zetta/db/schema/identity";
import { workspaceMember } from "@zetta/db/schema/workspaces";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess } from "../identity/access";
import { canSeeBot, filterVisibleBots } from "./bot-visibility";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const OWNER = `botvis-owner-${uuidv7()}`;
const LISTED = `botvis-listed-${uuidv7()}`;
const OUTSIDER = `botvis-outsider-${uuidv7()}`;

type Row = { id: string; canEdit: boolean; instructions: string };

suite("a bot shared with some people, against postgres", () => {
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
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat: createChatService(db, (async () => ({})) as never) },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const get = (as: string, path: string) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        headers: { "x-test-user": as, origin: "http://web.test" },
      }),
    );
  const listed = async (as: string) => {
    const res = await get(as, "/api/bots");
    expect(res.status).toBe(200);
    return ((await res.json()) as { items: (Row & { id: string })[] }).items;
  };

  let peopleBot = "";
  let teamBot = "";
  let privateBot = "";
  let workspaceId = "";
  const made = (name: string, visibility: "private" | "people" | "team") => ({
    ownerUserId: OWNER,
    name,
    slug: `bv-${uuidv7().slice(-12)}`,
    kind: "specialist" as const,
    visibility,
    instructions: "secret",
  });

  beforeAll(async () => {
    const now = new Date();
    const people = [OWNER, LISTED, OUTSIDER];
    await db.insert(user).values(
      people.map((id) => ({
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
        people.map((userId) => ({
          userId,
          status: "active" as const,
          joinedAt: now,
          updatedAt: now,
        })),
      );
    const rows = await db
      .insert(bot)
      .values([made("Some people", "people"), made("Everyone", "team"), made("Just me", "private")])
      .returning({ id: bot.id, name: bot.name, workspaceId: bot.workspaceId });
    peopleBot = rows.find((r) => r.name === "Some people")!.id;
    teamBot = rows.find((r) => r.name === "Everyone")!.id;
    privateBot = rows.find((r) => r.name === "Just me")!.id;
    workspaceId = rows[0]!.workspaceId;
    await db
      .insert(botShare)
      .values({ botId: peopleBot, userId: LISTED, grantedByUserId: OWNER, workspaceId });
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [OWNER, LISTED, OUTSIDER]);
  });

  test("the owner and the listed person see the bot, the outsider does not", async () => {
    for (const as of [OWNER, LISTED]) {
      const ids = (await listed(as)).map((b) => b.id);
      expect(ids).toContain(peopleBot);
      expect((await get(as, `/api/bots/${peopleBot}`)).status).toBe(200);
    }
    const outside = (await listed(OUTSIDER)).map((b) => b.id);
    expect(outside).not.toContain(peopleBot);
    expect(outside).toContain(teamBot);
    expect(outside).not.toContain(privateBot);
    expect((await get(OUTSIDER, `/api/bots/${peopleBot}`)).status).toBe(404);
  });

  test("a listed person uses the bot but never edits it and never reads its instructions", async () => {
    const read = async (as: string) =>
      ((await (await get(as, `/api/bots/${peopleBot}`)).json()) as { bot: Row }).bot;
    expect(await read(LISTED)).toMatchObject({ canEdit: false, instructions: "" });
    expect(await read(OWNER)).toMatchObject({ canEdit: true, instructions: "secret" });
  });

  test("a private bot stays the owner's even for a person who is on another bot's list", async () => {
    expect((await listed(LISTED)).map((b) => b.id)).not.toContain(privateBot);
    expect((await get(LISTED, `/api/bots/${privateBot}`)).status).toBe(404);
  });

  test("a bot that stops being `people` takes its list with it, whatever rows are left", async () => {
    await db.update(bot).set({ visibility: "private" }).where(eq(bot.id, peopleBot));
    expect((await listed(LISTED)).map((b) => b.id)).not.toContain(peopleBot);
    expect((await get(LISTED, `/api/bots/${peopleBot}`)).status).toBe(404);
    await db.update(bot).set({ visibility: "people" }).where(eq(bot.id, peopleBot));
    expect((await listed(LISTED)).map((b) => b.id)).toContain(peopleBot);
  });

  test("a share left behind by a person who was removed from the workspace opens nothing", async () => {
    await db.insert(workspaceMember).values({
      workspaceId,
      userId: LISTED,
      role: "member",
      status: "removed",
      removedAt: new Date(),
    });
    try {
      expect((await listed(LISTED)).map((b) => b.id)).not.toContain(peopleBot);
      expect((await get(LISTED, `/api/bots/${peopleBot}`)).status).toBe(404);
    } finally {
      await db
        .delete(workspaceMember)
        .where(
          and(eq(workspaceMember.userId, LISTED), eq(workspaceMember.workspaceId, workspaceId)),
        );
    }
  });

  test("the helpers used by the places that already hold a bot agree with the list", async () => {
    // The owner's own Chief is made on a first visit and is not one of the three.
    const rows = (await db.select().from(bot).where(eq(bot.ownerUserId, OWNER))).filter((r) =>
      [peopleBot, teamBot, privateBot].includes(r.id),
    );
    const by = async (as: string) =>
      (await filterVisibleBots(db, as, rows)).map((r) => r.id).sort();
    expect(await by(OWNER)).toEqual([peopleBot, teamBot, privateBot].sort());
    expect(await by(LISTED)).toEqual([peopleBot, teamBot].sort());
    expect(await by(OUTSIDER)).toEqual([teamBot]);
    const row = rows.find((r) => r.id === peopleBot)!;
    expect(await canSeeBot(db, LISTED, row)).toBe(true);
    expect(await canSeeBot(db, OUTSIDER, row)).toBe(false);
  });
});
