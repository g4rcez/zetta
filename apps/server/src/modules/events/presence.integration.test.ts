// Marking a sign-in session online (`last_active_at`), against Postgres. Run with ZETTA_TEST_DB=embedded.
import { SESSION_ONLINE_SECONDS } from "@zetta/core/session-client";
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { session, user } from "@zetta/db/schema/auth";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createSessionPresence, isOnline } from "./presence";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const A = `pres-a-${tag}`;
const B = `pres-b-${tag}`;
const S_A = `pres-sess-a-${tag}`;
const S_OLD = `pres-sess-old-${tag}`;
const S_B = `pres-sess-b-${tag}`;
const BEGUN = new Date("2026-06-01T12:00:00.000Z");

suite("session presence, against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  let now = BEGUN;
  const presence = createSessionPresence(db, () => now);
  const at = (seconds: number) => new Date(BEGUN.getTime() + seconds * 1000);
  const read = async (id: string) => (await db.select().from(session).where(eq(session.id, id)))[0];

  beforeAll(async () => {
    await db.insert(user).values(
      [A, B].map((id) => ({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: BEGUN,
        updatedAt: BEGUN,
      })),
    );
    const row = (id: string, userId: string, expiresAt: Date) => ({
      id,
      userId,
      token: `token-${id}`,
      createdAt: BEGUN,
      updatedAt: BEGUN,
      expiresAt,
    });
    await db
      .insert(session)
      .values([row(S_A, A, at(86_400)), row(S_OLD, A, at(-60)), row(S_B, B, at(86_400))]);
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [A, B]);
  });

  test("the first touch brings a session online, a touch soon after does not say so again", async () => {
    now = BEGUN;
    expect(await presence.touch(A, S_A)).toEqual({ alive: true, cameOnline: true });
    expect((await read(S_A))!.lastActiveAt).toEqual(BEGUN);
    now = at(30);
    expect(await presence.touch(A, S_A)).toEqual({ alive: true, cameOnline: false });
    expect((await read(S_A))!.lastActiveAt).toEqual(at(30));
  });

  test("after the online window a touch brings it online again", async () => {
    now = at(30 + SESSION_ONLINE_SECONDS + 1);
    expect(await presence.touch(A, S_A)).toEqual({ alive: true, cameOnline: true });
  });

  test("Better Auth's own updated_at is left alone", async () => {
    expect((await read(S_A))!.updatedAt).toEqual(BEGUN);
  });

  test("an expired session, somebody else's session and a missing one are not alive, and nothing is written", async () => {
    now = at(10);
    expect(await presence.touch(A, S_OLD)).toEqual({ alive: false, cameOnline: false });
    expect(await presence.touch(A, S_B)).toEqual({ alive: false, cameOnline: false });
    expect(await presence.touch(A, "missing")).toEqual({ alive: false, cameOnline: false });
    expect((await read(S_OLD))!.lastActiveAt).toBeNull();
    expect((await read(S_B))!.lastActiveAt).toBeNull();
  });

  test("a revoked session is not alive on the very next touch", async () => {
    await db.delete(session).where(eq(session.id, S_A));
    expect(await presence.touch(A, S_A)).toEqual({ alive: false, cameOnline: false });
  });
});

test("isOnline: never touched, just now, at the edge and past it", () => {
  const edge = new Date(BEGUN.getTime() - SESSION_ONLINE_SECONDS * 1000);
  expect(isOnline(null, BEGUN)).toBe(false);
  expect(isOnline(undefined, BEGUN)).toBe(false);
  expect(isOnline(BEGUN, BEGUN)).toBe(true);
  expect(isOnline(new Date(edge.getTime() + 1), BEGUN)).toBe(true);
  expect(isOnline(edge, BEGUN)).toBe(false);
});
