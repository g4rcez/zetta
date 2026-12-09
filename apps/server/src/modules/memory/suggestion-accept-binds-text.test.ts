import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess } from "../identity/access";
import { createMemory, MemoryError } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const A = `sabt-${uuidv7()}`;

suite("accepting a memory suggestion applies the text the owner read", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const memory = createMemory(db);
  const person = { by: "user" } as const;
  let botId = "";
  const asBot = () => ({ by: "bot" as const, botId });
  const lookup = async () => ({ isAdmin: false });
  const access = createIdentityAccess(
    {
      api: {
        async getSession({ headers }) {
          const id = headers.get("x-test-user");
          return id ? { user: { id } } : null;
        },
      },
    },
    lookup,
  );
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    memory: { access, memory },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  } as never);
  const decide = async (id: string, body: unknown) => {
    const r = await app.handle(
      new Request(`http://localhost/api/memory-suggestions/${id}/decision`, {
        method: "POST",
        headers: {
          "x-test-user": A,
          origin: "http://web.test",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values({
      id: A,
      name: A,
      email: `${A}@example.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db
      .insert(membership)
      .values({ userId: A, status: "active" as const, joinedAt: now, updatedAt: now });
    botId = (
      await db
        .insert(bot)
        .values({
          ownerUserId: A,
          kind: "specialist",
          visibility: "private",
          name: "Scribe",
          slug: `scribe-${uuidv7().slice(-8)}`,
          harness: "claude-code",
        })
        .returning({ id: bot.id })
    )[0]!.id;
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [A]);
  });

  const open = async (slug: string) =>
    (await memory.suggestions(A)).incoming.find((s) => s.slug === slug)!;
  const text = async (slug: string) => (await memory.read(A, slug))!.page.content;
  const refusal = async (work: Promise<unknown>) =>
    work.then(
      () => "accepted",
      (e: unknown) => (e instanceof MemoryError ? e.code : String(e)),
    );

  test("a suggestion replaced after it was read is refused with the old token and applied with the new one", async () => {
    await memory.write(A, { slug: "pay-rule", title: "Pay rule", content: "old text" }, person);
    await memory.patch(A, "pay-rule", "old text", "reviewed text", asBot());
    const reviewed = await open("pay-rule");
    expect(reviewed.content).toBe("reviewed text");
    // Before the owner decides, the same bot changes its open suggestion: same row, same id.
    await memory.patch(A, "pay-rule", "reviewed text", "replacement text", asBot());
    const now = await open("pay-rule");
    expect(now.id).toBe(reviewed.id);
    expect(now.content).toBe("replacement text");
    expect(+new Date(now.createdAt)).toBeGreaterThan(+new Date(reviewed.createdAt));

    expect(await refusal(memory.decide(A, reviewed.id, "accept", reviewed.createdAt))).toBe(
      "SUGGESTION_CHANGED",
    );
    expect(await text("pay-rule")).toBe("old text");
    // The suggestion is still open: the owner reads the new text and decides again.
    expect(await refusal(memory.decide(A, now.id, "accept", now.createdAt))).toBe("accepted");
    expect(await text("pay-rule")).toBe("replacement text");
  });

  test("an accept without the token is refused, and a reject needs none", async () => {
    await memory.write(A, { slug: "tone", title: "Tone", content: "plain" }, person);
    await memory.patch(A, "tone", "plain", "friendly", asBot());
    const s = await open("tone");
    expect(await refusal(memory.decide(A, s.id, "accept"))).toBe("SUGGESTION_CHANGED");
    expect(await text("tone")).toBe("plain");
    expect((await memory.decide(A, s.id, "reject")).status).toBe("rejected");
  });

  test("the route needs the token for an accept, answers 409 when it is stale, and applies the text that was read", async () => {
    await memory.write(A, { slug: "greeting", title: "Greeting", content: "hello" }, person);
    await memory.patch(A, "greeting", "hello", "hi there", asBot());
    const read = await open("greeting");
    expect((await decide(read.id, { decision: "accept" })).status).toBe(400);
    await memory.patch(A, "greeting", "hi there", "hey you", asBot());
    const stale = await decide(read.id, { decision: "accept", seen: read.createdAt });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe("SUGGESTION_CHANGED");
    expect(stale.json.error.message).toContain("changed after you read it");
    expect(await text("greeting")).toBe("hello");
    // Control: the ordinary flow, reading the list and accepting what it showed.
    const fresh = await open("greeting");
    const ok = await decide(fresh.id, { decision: "accept", seen: fresh.createdAt });
    expect(ok.status).toBe(200);
    expect(await text("greeting")).toBe("hey you");
  });
});
