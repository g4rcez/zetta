// The slow-turn watchdog as the rest of the app sees it: `turnState`, `flagSlowTurns`, `keepWaiting` and `cancelTurn` on the chat
// service. It asserts public behaviour only, so it holds wherever the watchdog's code lives.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { uuidv7 } from "@zetta/core/uuid";
import { waitFor } from "@zetta/core/wait-for";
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

suite("slow turns (public behaviour of the watchdog)", () => {
  const config = { DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never;
  const db = createDb(config);
  const owner = createDb(config, { wall: "off" });
  const tag = uuidv7().slice(-8);
  const person = `slow-pub-${tag}`;
  const W = uuidv7();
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
  const cleanups: Array<() => void> = [];
  let count = 0;

  /** A service whose bot starts a reply and then stays quiet until `release()`. */
  const setup = async (slowTurnMs: number) => {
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
    const chat = createChatService(db, { run: quietRun as never, slowTurnMs });
    const n = ++count;
    const { conversationId, actor } = await tenant.run(W, async () => {
      const [b] = await db
        .insert(bot)
        .values({
          ownerUserId: person,
          kind: "specialist",
          visibility: "private",
          name: `Quiet ${n}`,
          slug: `quiet-${n}-${tag}`,
          harness: "claude-code",
          onboarded: true,
        })
        .returning({ id: bot.id });
      const [c] = await db
        .insert(conversation)
        .values({ ownerUserId: person, botId: b!.id })
        .returning({ id: conversation.id });
      return {
        conversationId: c!.id,
        actor: await access.requireActive(new Headers({ "x-test-user": person })),
      };
    });
    const inW = <T>(work: () => Promise<T>) => tenant.run(W, work);
    const start = () =>
      inW(() => chat.startTurn(actor, conversationId, { content: "go" } as never));
    const cards = () =>
      owner
        .select({
          id: attentionItem.id,
          kind: attentionItem.kind,
          status: attentionItem.status,
          occurrences: attentionItem.occurrences,
        })
        .from(attentionItem)
        .where(eq(attentionItem.sourceKey, `slow-turn:${conversationId}`));
    const openCards = async () => (await cards()).filter((c) => c.status === "open");
    cleanups.push(release);
    return { chat, actor, conversationId, inW, start, cards, openCards, release };
  };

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
    await owner.insert(workspace).values({ id: W, slug: `slow-pub-${tag}`, name: "W" });
  });

  afterEach(() => {
    for (const release of cleanups.splice(0)) release();
  });

  afterAll(async () => {
    await dropTestWorkspaces(owner, [W]);
    await cleanupTestUsers(owner, [person]);
    await db.$client.end();
    await owner.$client.end();
  });

  test("turnState of a chat with no running turn", async () => {
    const s = await setup(60_000);
    const state = await s.inW(() => s.chat.turnState(s.actor, s.conversationId));
    expect(state).toEqual({ running: false, idleMs: 0, slowAfterMs: 60_000, answers: [] });
  });

  test("turnState of a running quiet turn", async () => {
    const s = await setup(0);
    const run = await s.start();
    const state = await s.inW(() => s.chat.turnState(s.actor, s.conversationId));
    expect(state.running).toBe(true);
    expect(state.slowAfterMs).toBe(0);
    expect(Array.isArray(state.answers)).toBe(true);
    expect(typeof state.startedAt).toBe("number");
    run.rec.abort.abort();
  });

  test("flagSlowTurns raises one turn_slow card and not a second one", async () => {
    const s = await setup(0);
    const run = await s.start();
    await waitFor(
      async () => {
        await s.inW(() => s.chat.flagSlowTurns());
        return (await s.cards()).length > 0;
      },
      { message: "the turn_slow card was not raised" },
    );
    await s.inW(() => s.chat.flagSlowTurns());
    await s.inW(() => s.chat.flagSlowTurns());
    const rows = await s.cards();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "turn_slow", status: "open", occurrences: 1 });
    run.rec.abort.abort();
  });

  test("keepWaiting closes the card and a new one comes only after another silence", async () => {
    const s = await setup(1000);
    const run = await s.start();
    await waitFor(
      async () => {
        await s.inW(() => s.chat.flagSlowTurns());
        return (await s.openCards()).length > 0;
      },
      { timeoutMs: 15_000, intervalMs: 50, message: "the first card was not raised" },
    );
    const kept = await s.inW(() => s.chat.keepWaiting(s.actor, s.conversationId));
    expect(kept).toEqual({ waiting: true });
    expect(await s.openCards()).toHaveLength(0);
    expect((await s.cards()).map((c) => c.status)).toEqual(["resolved"]);
    // The silence timer started again: the next tick does not announce the turn.
    await s.inW(() => s.chat.flagSlowTurns());
    expect(await s.openCards()).toHaveLength(0);
    // After another full wait a fresh card comes.
    await waitFor(
      async () => {
        await s.inW(() => s.chat.flagSlowTurns());
        return (await s.openCards()).length > 0;
      },
      { timeoutMs: 15_000, intervalMs: 50, message: "the second card was not raised" },
    );
    expect((await s.cards()).map((c) => c.status).sort()).toEqual(["open", "resolved"]);
    run.rec.abort.abort();
  });

  test("keepWaiting on a chat with no running turn reports not waiting", async () => {
    const s = await setup(60_000);
    const kept = await s.inW(() => s.chat.keepWaiting(s.actor, s.conversationId));
    expect(kept).toEqual({ waiting: false });
  });

  test("cancelTurn closes the card", async () => {
    const s = await setup(0);
    await s.start();
    await waitFor(
      async () => {
        await s.inW(() => s.chat.flagSlowTurns());
        return (await s.openCards()).length > 0;
      },
      { message: "the card was not raised" },
    );
    await s.inW(() => s.chat.cancelTurn(s.actor, s.conversationId));
    expect(await s.openCards()).toHaveLength(0);
    expect((await s.cards()).map((c) => c.status)).toEqual(["resolved"]);
  });

  test("the card of a turn that ended is closed on the next tick", async () => {
    const s = await setup(0);
    const run = await s.start();
    await waitFor(
      async () => {
        await s.inW(() => s.chat.flagSlowTurns());
        return (await s.openCards()).length > 0;
      },
      { message: "the card was not raised" },
    );
    s.release();
    await waitFor(() => run.rec.done, { message: "the turn did not end" });
    await waitFor(
      async () => {
        await s.inW(() => s.chat.flagSlowTurns());
        return (await s.openCards()).length === 0;
      },
      { message: "the card of the ended turn stayed open" },
    );
    expect((await s.cards()).map((c) => c.status)).toEqual(["resolved"]);
  });
});
