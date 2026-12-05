import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { and, eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { membership } from "@zetta/db/schema/identity";
import { orgChart, orgPosition } from "@zetta/db/schema/org";
import { userPreference } from "@zetta/db/schema/preferences";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { createChatService } from "../chat/service";
import { createIdentityAccess, createMembershipLookup } from "../identity/access";
import { createLoopStore } from "../chat/loops";
import { createDiscussionStore } from "../discussions/store";
import { createDiscussionWorker } from "../discussions/worker";
import { createTeamStore } from "./store";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const OWNER = `people-owner-${tag}`;
const MEMBER = `people-member-${tag}`;
const OUTSIDER = `people-outsider-${tag}`;
const ALL = [OWNER, MEMBER, OUTSIDER];
const CHART = uuidv7();

suite("team people against postgres", () => {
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
  const fakeRun = Object.assign(async () => ({ text: "ok", stopped: false }), {
    stream: async function* () {
      yield "ok";
    },
  });
  const loops = createLoopStore(db);
  const discussions = createDiscussionStore(db, undefined, loops);
  const chat = createChatService(
    db,
    fakeRun as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { discussions, loops },
  );
  const worker = createDiscussionWorker(db, discussions, chat, createMembershipLookup(db));
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    discussions: { access, store: discussions, worker, chat },
    teams: { access, store: createTeamStore(db, discussions) },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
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
  const makeBot = async (name: string) => {
    const b = (await call(OWNER, "POST", "/api/bots", { name })).json.bot as { id: string };
    await db.update(bot).set({ onboarded: true }).where(eq(bot.id, b.id));
    return b;
  };

  let teamId = "";
  let roomId = "";
  let conversationId = "";

  beforeAll(async () => {
    const now = new Date();
    for (const id of ALL) {
      await db.insert(user).values({
        id,
        name: `Name ${id.split("-")[1]}`,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      });
      await db
        .insert(membership)
        .values({ userId: id, status: "active" as const, joinedAt: now, updatedAt: now });
    }
    const lead = await makeBot("Lead");
    const coder = await makeBot("Coder");
    const made = (await call(OWNER, "POST", "/api/teams", { name: "Crew", goal: "Ship" })).json
      .team;
    teamId = made.id;
    await call(OWNER, "PUT", `/api/teams/${teamId}`, {
      expectedVersion: 1,
      name: "Crew",
      goal: "Ship",
      canvas: { x: 0, y: 0, w: 400, h: 300 },
      members: [
        { botId: lead.id, kind: "chief", roleId: null, canvas: { x: 1, y: 1 } },
        { botId: coder.id, kind: "member", roleId: null, canvas: { x: 2, y: 2 } },
      ],
    });
    roomId = (await call(OWNER, "POST", `/api/teams/${teamId}/rooms`, { title: "Launch" })).json
      .discussionId;
    conversationId = (await call(OWNER, "GET", `/api/discussions/${roomId}`)).json.discussion
      .conversationId;
  });
  afterAll(async () => {
    await worker.drain().catch(() => {});
    await cleanupTestUsers(db, ALL);
  });

  test("a new team has its owner as the only person", async () => {
    const r = await call(OWNER, "GET", `/api/teams/${teamId}/people`);
    expect(r.status).toBe(200);
    expect(r.json.items).toEqual([
      { userId: OWNER, name: "Name owner", role: "owner", avatar: null, title: "" },
    ]);
  });

  test("a team member cannot read the team's room before the owner adds them", async () => {
    expect((await call(MEMBER, "GET", `/api/discussions/${roomId}`)).status).toBe(404);
    expect(
      (await call(MEMBER, "GET", `/api/conversations/${conversationId}/messages`)).status,
    ).toBe(404);
    expect((await call(MEMBER, "GET", "/api/discussions")).json.items).toEqual([]);
  });

  test("the owner adds a member, who then reads the room, its list and its transcript", async () => {
    const before = await call(OWNER, "GET", `/api/teams/${teamId}/candidates`);
    expect(before.json.items).toContainEqual({
      userId: MEMBER,
      name: "Name member",
      avatar: null,
      title: "",
    });
    const added = await call(OWNER, "POST", `/api/teams/${teamId}/people`, { userId: MEMBER });
    expect(added.status).toBe(201);
    expect(added.json.people).toEqual([
      { userId: OWNER, name: "Name owner", role: "owner", avatar: null, title: "" },
      { userId: MEMBER, name: "Name member", role: "member", avatar: null, title: "" },
    ]);
    const after = await call(OWNER, "GET", `/api/teams/${teamId}/candidates`);
    expect(after.json.items).not.toContainEqual({
      userId: MEMBER,
      name: "Name member",
      avatar: null,
      title: "",
    });

    const room = await call(MEMBER, "GET", `/api/discussions/${roomId}`);
    expect(room.status).toBe(200);
    expect(room.json.discussion.title).toBe("Launch");
    expect(room.json.owner).toEqual({ userId: OWNER, name: "Name owner" });
    const list = await call(MEMBER, "GET", "/api/discussions");
    expect(list.json.items.map((d: { id: string }) => d.id)).toEqual([roomId]);
    const messages = await call(MEMBER, "GET", `/api/conversations/${conversationId}/messages`);
    expect(messages.status).toBe(200);
    expect(messages.json.items[0].content).toBe(
      "Room open for team Crew. Waiting for the first order.",
    );
    expect((await call(MEMBER, "GET", `/api/teams/${teamId}/people`)).status).toBe(200);
  });

  test("a person's job title shows under their name in the team's people and in the candidates, with the seat title as the fallback", async () => {
    await db
      .insert(userPreference)
      .values({ ownerUserId: MEMBER, jobTitle: "Head of design" })
      .onConflictDoUpdate({
        target: userPreference.ownerUserId,
        set: { jobTitle: "Head of design" },
      });
    const people = await call(OWNER, "GET", `/api/teams/${teamId}/people`);
    expect(people.json.items.find((p: { userId: string }) => p.userId === MEMBER)).toMatchObject({
      title: "Head of design",
    });
    expect(people.json.items.find((p: { userId: string }) => p.userId === OWNER)?.title).toBe("");
    // Taken out and put back: the candidates list carries the same title.
    await call(OWNER, "DELETE", `/api/teams/${teamId}/people/${MEMBER}`);
    const candidates = await call(OWNER, "GET", `/api/teams/${teamId}/candidates`);
    expect(
      candidates.json.items.find((c: { userId: string }) => c.userId === MEMBER),
    ).toMatchObject({ title: "Head of design" });
    await call(OWNER, "POST", `/api/teams/${teamId}/people`, { userId: MEMBER });
    // Without a job title of their own the seat they hold stands in.
    await db
      .update(userPreference)
      .set({ jobTitle: "" })
      .where(eq(userPreference.ownerUserId, MEMBER));
    await db.insert(orgChart).values({ id: CHART, name: "Company" });
    await db.insert(orgPosition).values({
      chartId: CHART,
      rank: "ceo",
      title: "Head of operations",
      seat: "person",
      userId: MEMBER,
    });
    const again = await call(OWNER, "GET", `/api/teams/${teamId}/people`);
    expect(again.json.items.find((p: { userId: string }) => p.userId === MEMBER)?.title).toBe(
      "Head of operations",
    );
    await db.delete(orgPosition).where(eq(orgPosition.chartId, CHART));
    await db.delete(orgChart).where(eq(orgChart.id, CHART));
  });

  test("a member can read but not write, manage the team, or reach the owner's other chats", async () => {
    expect(
      (await call(MEMBER, "POST", `/api/discussions/${roomId}/messages`, { content: "hi" })).status,
    ).toBe(404);
    expect((await call(MEMBER, "POST", `/api/discussions/${roomId}/pause`)).status).toBe(404);
    expect(
      (await call(MEMBER, "POST", `/api/teams/${teamId}/people`, { userId: OUTSIDER })).status,
    ).toBe(404);
    expect((await call(MEMBER, "GET", `/api/teams/${teamId}/candidates`)).status).toBe(404);
    expect((await call(MEMBER, "GET", `/api/teams/${teamId}`)).status).toBe(404);
    expect(
      (
        await call(MEMBER, "POST", `/api/conversations/${conversationId}/messages`, {
          content: "hi",
        })
      ).status,
    ).toBe(404);
  });

  test("the team lists are pages: roles, teams with q and botId, people owner first, candidates with q", async () => {
    const as = (who: string) => (path: string) =>
      app.handle(new Request(`http://localhost${path}`, { headers: { "x-test-user": who } }));

    const roles = await expectPage<{ id: string }>(as(OWNER), "/api/team-roles");
    expect(roles.length).toBe(8);
    const otherRoles = await expectPage<{ id: string }>(as(OUTSIDER), "/api/team-roles");
    expect(otherRoles.filter((r) => roles.some((x) => x.id === r.id))).toEqual([]);

    const second = (await call(OWNER, "POST", "/api/teams", { name: "Night Shift" })).json.team;
    const third = (await call(OWNER, "POST", "/api/teams", { name: "Day shift" })).json.team;
    const teams = await expectPage<{ id: string; members: { botId: string }[] }>(
      as(OWNER),
      "/api/teams",
    );
    expect(teams.map((t) => t.id)).toEqual([teamId, second.id, third.id]);
    expect(teams[0]!.members).toHaveLength(2);
    expect(await expectPage(as(OUTSIDER), "/api/teams")).toEqual([]);
    // `q` ignores case and spaces, so what a `#` mention types finds the team.
    const named = await expectPage<{ id: string }>(as(OWNER), "/api/teams?q=nightsh");
    expect(named.map((t) => t.id)).toEqual([second.id]);
    const withBot = await expectPage<{ id: string }>(
      as(OWNER),
      `/api/teams?botId=${teams[0]!.members[0]!.botId}`,
    );
    expect(withBot.map((t) => t.id)).toEqual([teamId]);
    expect(
      await expectPage(as(OUTSIDER), `/api/teams?botId=${teams[0]!.members[0]!.botId}`),
    ).toEqual([]);
    expect((await call(OWNER, "GET", "/api/teams?botId=nope")).status).toBe(400);

    const people = await expectPage<{ userId: string }>(as(OWNER), `/api/teams/${teamId}/people`);
    expect(people.map((p) => p.userId)).toEqual([OWNER, MEMBER]);

    const candidates = await expectPage<{ userId: string }>(
      as(OWNER),
      `/api/teams/${teamId}/candidates`,
    );
    expect(candidates.map((c) => c.userId)).toContain(OUTSIDER);
    expect(candidates.map((c) => c.userId)).not.toContain(MEMBER);
    const found = await expectPage<{ userId: string }>(
      as(OWNER),
      `/api/teams/${teamId}/candidates?q=NAME%20OUTSIDER`,
    );
    expect(found.map((c) => c.userId)).toContain(OUTSIDER);
    expect(found.every((c) => c.userId.startsWith("people-outsider-"))).toBe(true);

    await call(OWNER, "DELETE", `/api/teams/${second.id}`);
    await call(OWNER, "DELETE", `/api/teams/${third.id}`);
  });

  test("a person who is not in the team sees nothing of it", async () => {
    expect((await call(OUTSIDER, "GET", `/api/discussions/${roomId}`)).status).toBe(404);
    expect(
      (await call(OUTSIDER, "GET", `/api/conversations/${conversationId}/messages`)).status,
    ).toBe(404);
    expect((await call(OUTSIDER, "GET", `/api/teams/${teamId}/people`)).status).toBe(404);
    expect((await call(OUTSIDER, "GET", "/api/discussions")).json.items).toEqual([]);
  });

  test("the owner stays in the team, and removing a member closes the room to them", async () => {
    const own = await call(OWNER, "DELETE", `/api/teams/${teamId}/people/${OWNER}`);
    expect(own.status).toBe(400);
    const removed = await call(OWNER, "DELETE", `/api/teams/${teamId}/people/${MEMBER}`);
    expect(removed.status).toBe(200);
    expect(removed.json.people).toEqual([
      { userId: OWNER, name: "Name owner", role: "owner", avatar: null, title: "" },
    ]);
    expect((await call(MEMBER, "GET", `/api/discussions/${roomId}`)).status).toBe(404);
  });

  test("a removed installation member is denied, and enrolling again does not give the team back", async () => {
    await call(OWNER, "POST", `/api/teams/${teamId}/people`, { userId: MEMBER });
    expect((await call(MEMBER, "GET", `/api/discussions/${roomId}`)).status).toBe(200);

    const now = new Date();
    await db
      .update(membership)
      .set({ status: "removed", removedAt: now, updatedAt: now })
      .where(eq(membership.userId, MEMBER));
    expect((await call(MEMBER, "GET", `/api/discussions/${roomId}`)).status).toBe(403);
    expect((await call(OWNER, "GET", `/api/teams/${teamId}/people`)).json.items).toEqual([
      { userId: OWNER, name: "Name owner", role: "owner", avatar: null, title: "" },
    ]);
    expect(
      (await call(OWNER, "POST", `/api/teams/${teamId}/people`, { userId: MEMBER })).status,
    ).toBe(404);

    // The same step the enrollment code takes: active again under the next revision.
    await db
      .update(membership)
      .set({ status: "active", removedAt: null, activationRevision: 2, updatedAt: new Date() })
      .where(and(eq(membership.userId, MEMBER)));
    expect((await call(MEMBER, "GET", `/api/discussions/${roomId}`)).status).toBe(404);

    await call(OWNER, "POST", `/api/teams/${teamId}/people`, { userId: MEMBER });
    expect((await call(MEMBER, "GET", `/api/discussions/${roomId}`)).status).toBe(200);
  });
});
