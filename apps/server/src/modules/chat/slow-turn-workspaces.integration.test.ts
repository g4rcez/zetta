// Running turns live in one registry for the whole process. A turn that goes quiet is announced in its own workspace, whichever
// workspace the ticker happens to stand in.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { uuidv7 } from "@zetta/core/uuid";
import { createDb, tenant } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, conversation } from "@zetta/db/schema/chat";
import { attentionItem } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { workspace } from "@zetta/db/schema/workspaces";
import { cleanupTestUsers, dropTestWorkspaces } from "../../test-support/db-cleanup";
import { createIdentityAccess } from "../identity/access";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("slow turns across workspaces", () => {
  const config = { DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never;
  const db = createDb(config);
  const owner = createDb(config, { wall: "off" });
  const tag = uuidv7().slice(-8);
  const person = `slow-ws-${tag}`;
  const [A, B] = [uuidv7(), uuidv7()];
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
  let release!: () => void;
  const held = new Promise<void>((r) => {
    release = r;
  });
  const quietRun = Object.assign(async () => ({ text: "reply", stopped: false }), {
    stream: async function* () {
      yield "Working";
      await held;
    },
  });
  const chat = createChatService(
    db,
    quietRun as never,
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
    { slowTurnMs: 0 },
  );

  beforeAll(async () => {
    const now = new Date();
    await owner.insert(user).values({
      id: person,
      name: person,
      email: `${person}@example.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await owner
      .insert(membership)
      .values({ userId: person, status: "active", joinedAt: now, updatedAt: now });
    await owner.insert(workspace).values([
      { id: A, slug: `slow-a-${tag}`, name: "A" },
      { id: B, slug: `slow-b-${tag}`, name: "B" },
    ]);
  });

  afterAll(async () => {
    release();
    await dropTestWorkspaces(owner, [A, B]);
    await cleanupTestUsers(owner, [person]);
    await db.$client.end();
    await owner.$client.end();
  });

  test("the card is raised in the workspace of the turn", async () => {
    const { botId, run } = await tenant.run(B, async () => {
      const [b] = await db
        .insert(bot)
        .values({
          ownerUserId: person,
          kind: "specialist",
          visibility: "private",
          name: "Slow",
          slug: `slow-${tag}`,
          harness: "claude-code",
          onboarded: true,
        })
        .returning({ id: bot.id });
      const [c] = await db
        .insert(conversation)
        .values({ ownerUserId: person, botId: b!.id })
        .returning({ id: conversation.id });
      const actor = await access.requireActive(new Headers({ "x-test-user": person }));
      return { botId: b!.id, run: await chat.startTurn(actor, c!.id, { content: "go" } as never) };
    });
    await Bun.sleep(20);
    await tenant.run(A, () => chat.flagSlowTurns());

    const cards = await owner
      .select({ workspaceId: attentionItem.workspaceId, botId: attentionItem.botId })
      .from(attentionItem)
      .where(eq(attentionItem.ownerUserId, person));
    expect(cards).toEqual([{ workspaceId: B, botId }]);
    run.rec.abort.abort();
  });

  test("a card that failed to raise is retried on the next tick", async () => {
    // The same service over a database whose next read fails once, as a dropped connection would.
    let failNext = false;
    let failed = 0;
    const flaky = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "select" && failNext) {
          failNext = false;
          failed++;
          throw new Error("transient");
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const service = createChatService(
      flaky,
      quietRun as never,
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
      { slowTurnMs: 0 },
    );
    const { conversationId, run } = await tenant.run(B, async () => {
      const [b] = await db
        .insert(bot)
        .values({
          ownerUserId: person,
          kind: "specialist",
          visibility: "private",
          name: "Flaky",
          slug: `flaky-${tag}`,
          harness: "claude-code",
          onboarded: true,
        })
        .returning({ id: bot.id });
      const [c] = await db
        .insert(conversation)
        .values({ ownerUserId: person, botId: b!.id })
        .returning({ id: conversation.id });
      const actor = await access.requireActive(new Headers({ "x-test-user": person }));
      return {
        conversationId: c!.id,
        run: await service.startTurn(actor, c!.id, { content: "go" } as never),
      };
    });
    const slowCards = () =>
      owner
        .select({ id: attentionItem.id })
        .from(attentionItem)
        .where(eq(attentionItem.sourceKey, `slow-turn:${conversationId}`));
    await Bun.sleep(20);
    failNext = true;
    await tenant.run(B, () => service.flagSlowTurns());
    expect(failed).toBe(1);
    expect(await slowCards()).toHaveLength(0);

    await tenant.run(B, () => service.flagSlowTurns());
    expect(await slowCards()).toHaveLength(1);
    // Announced now: a third tick does not raise it again.
    await tenant.run(B, () => service.flagSlowTurns());
    expect(await slowCards()).toHaveLength(1);
    run.rec.abort.abort();
  });
});
