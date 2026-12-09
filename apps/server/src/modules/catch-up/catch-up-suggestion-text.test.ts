import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { CatchUpCardItem, CatchUpItem } from "@zetta/core/catch-up";
import { createDb } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { attentionItem } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess } from "../identity/access";
import { createMemory } from "../memory/service";
import { createCatchUpActions } from "./act";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const A = `cust-${uuidv7()}`;

suite("the catch-up card shows the suggested text and accept applies that text", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const memory = createMemory(db);
  const person = { by: "user" } as const;
  let botId = "";
  const asBot = () => ({ by: "bot" as const, botId });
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
  // Only the memory service is real: the other kinds are not used here.
  const actions = createCatchUpActions({
    db,
    memory,
    tasks: {},
    loops: {},
    discussions: {},
    chat: {},
    features: {},
    inbound: {},
  } as never);
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    catchUp: { access, catchUp: { db, listProposals: async () => [] }, actions },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  } as never);
  const call = async (path: string, init: RequestInit = {}) => {
    const r = await app.handle(
      new Request(`http://localhost${path}`, {
        ...init,
        headers: {
          "x-test-user": A,
          origin: "http://web.test",
          "content-type": "application/json",
        },
      }),
    );
    return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
  };
  const post = (path: string, body?: unknown) =>
    call(path, { method: "POST", body: body ? JSON.stringify(body) : undefined });
  const act = (id: string, body?: unknown) => post(`/api/catch-up/${id}/act`, body);
  const deny = (id: string) => post(`/api/catch-up/${id}/deny`);
  /** The card for a page, as the queue builds it now. */
  const cardOf = async (slug: string) => {
    const page = (await memory.read(A, slug))!.page;
    const items = ((await call("/api/catch-up")).json.items ?? []) as CatchUpItem[];
    const found = items.find(
      (i): i is CatchUpCardItem => i.source === "card" && i.subjectId === page.id,
    );
    return found!;
  };
  const text = async (slug: string) => (await memory.read(A, slug))!.page.content;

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
    await db.delete(attentionItem).where(eq(attentionItem.ownerUserId, A));
    await cleanupTestUsers(db, [A]);
  });

  test("an accept applies the text the card showed, and a replacement made after the card was read is refused", async () => {
    await memory.write(A, { slug: "pay-rule", title: "Pay rule", content: "old text" }, person);
    await memory.patch(A, "pay-rule", "old text", "reviewed text", asBot());
    const read = await cardOf("pay-rule");
    expect(read.context.suggestion?.text).toContain("reviewed text");
    // Before the person decides, the same bot changes its open suggestion: same row, new text.
    await memory.patch(A, "pay-rule", "reviewed text", "replacement text", asBot());

    const stale = await act(read.id, { seen: read.context.suggestion?.seen });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe("SUGGESTION_CHANGED");
    expect(stale.json.error.message).toContain("changed after you read it");
    expect(await text("pay-rule")).toBe("old text");
    expect(
      (await db.select().from(attentionItem).where(eq(attentionItem.id, read.id)))[0]!.status,
    ).toBe("open");

    // The queue now shows the new text, and an accept with the new token applies it.
    const fresh = await cardOf("pay-rule");
    expect(fresh.context.suggestion?.text).toContain("replacement text");
    expect(fresh.context.suggestion?.seen).not.toBe(read.context.suggestion?.seen);
    expect((await act(fresh.id, { seen: fresh.context.suggestion?.seen })).status).toBe(200);
    expect(await text("pay-rule")).toBe("replacement text");
  });

  test("control: an accept with no replacement applies the text that was shown", async () => {
    await memory.write(A, { slug: "tone", title: "Tone", content: "plain" }, person);
    await memory.patch(A, "tone", "plain", "friendly", asBot());
    const read = await cardOf("tone");
    expect((await act(read.id, { seen: read.context.suggestion?.seen })).status).toBe(200);
    expect(await text("tone")).toBe("friendly");
  });

  test("the card carries the text with every field an accept writes, and the token is the row's createdAt", async () => {
    await memory.write(A, { slug: "greeting", title: "Greeting", content: "hello" }, person);
    await memory.patch(A, "greeting", "hello", "hi there", asBot());
    const read = await cardOf("greeting");
    const open = (await memory.suggestions(A)).incoming.find((s) => s.slug === "greeting")!;
    const s = read.context.suggestion!;
    expect(s.seen).toBe(new Date(open.createdAt).toISOString());
    expect(s.text).toContain("Title: Greeting");
    expect(s.text).toContain("How to use:");
    expect(s.text).toContain("Tags:");
    expect(s.text.endsWith("hi there")).toBe(true);
  });

  test("a long suggestion is cut with a visible note of how much is left out", async () => {
    await memory.write(A, { slug: "long", title: "Long", content: "short" }, person);
    await memory.patch(A, "long", "short", "x".repeat(5000), asBot());
    const s = (await cardOf("long")).context.suggestion!;
    expect(s.text).toMatch(/… \d+ more characters$/);
    expect(s.text.length).toBeLessThan(4100);
  });

  test("an accept with no token is refused and applies nothing; a reject needs no token", async () => {
    await memory.write(A, { slug: "notoken", title: "No token", content: "plain" }, person);
    await memory.patch(A, "notoken", "plain", "changed", asBot());
    const read = await cardOf("notoken");
    const refused = await act(read.id);
    expect(refused.status).toBe(409);
    expect(refused.json.error.code).toBe("SUGGESTION_CHANGED");
    expect(await text("notoken")).toBe("plain");
    expect(await deny(read.id).then((r) => r.status)).toBe(200);
    expect(await text("notoken")).toBe("plain");
    expect(
      (await db.select().from(attentionItem).where(eq(attentionItem.id, read.id)))[0]!.status,
    ).toBe("resolved");
  });
});
