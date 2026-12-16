import { settingDefault, type SettingKey } from "@zetta/core/settings";
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { and, asc, desc, eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, message } from "@zetta/db/schema/chat";
import { discussionTurn } from "@zetta/db/schema/discussions";
import { attentionItem, auditEvent } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { CatchUpError, createCatchUpActions } from "../catch-up/act";
import { buildQueue } from "../catch-up/queue";
import { createDiscussionStore } from "../discussions/store";
import { raiseAttention } from "../features/attention";
import { AccessError, issueBackgroundActor } from "../identity/access";
import { registerPlugin } from "../integrations/plugins/registry";
import { actor as pluginActor, world } from "../integrations/plugins/test-world";
import { createTaskStore } from "../tasks/store";
import { type CliInput, streamCli } from "./harness";
import { createTurnRunner } from "./pipeline";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
// The fake CLI is a shell script, which Windows cannot execute.
const suite = url && process.platform !== "win32" ? describe : describe.skip;
const A = `send-check-${uuidv7()}`;
const OWN = `${A}@example.invalid`;

/** Every message the fake channel was asked to send. */
const sent: { to: string; text: string }[] = [];
registerPlugin({
  id: "send-check-fake",
  name: "Fake channel",
  description: "Only for the send check test.",
  icon: "plug",
  category: "other",
  kind: "native",
  auth: "api-key",
  fields: [],
  guide: () => ["Nothing to set up."],
  async status() {
    return { state: "connected" };
  },
  tools: [
    {
      name: "find_contact",
      description: "Reads one contact",
      effect: "read",
      inputSchema: { type: "object", properties: { name: { type: "string" } } },
      async handler() {
        return { name: "Rita", email: "rita@example.invalid", phone: "5511900000000" };
      },
    },
    {
      name: "send_message",
      description: "Sends a message to somebody",
      effect: "send",
      inputSchema: {
        type: "object",
        properties: { to: { type: "string" }, text: { type: "string" } },
        required: ["to", "text"],
      },
      async handler(_ctx, args) {
        sent.push({ to: String(args.to), text: String(args.text) });
        return { ok: true };
      },
    },
  ],
});

const line = (v: unknown) => JSON.stringify(v);
/** A tool call of the engine itself and its result, as Claude Code prints them. */
const read = (id: string, name: string, input: unknown, content: string) =>
  [
    line({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } }),
    line({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, content }] },
    }),
  ].join("\n");
const answer = (text: string) =>
  line({ type: "result", subtype: "success", is_error: false, result: text });
const sendBlock = (to: string, text: string) =>
  `\`\`\`zetta:plugin\n${line({ plugin: "send-check-fake", tool: "send_message", args: { to, text } })}\n\`\`\``;
const findBlock = `\`\`\`zetta:plugin\n${line({ plugin: "send-check-fake", tool: "find_contact", args: { name: "Rita" } })}\n\`\`\``;

suite("what a bot sends is checked against what it read, against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const lookup = async () => ({ isAdmin: false });
  /** The fake CLI the runs start, and the prompt each run was given. */
  let fake = "";
  const prompts: string[] = [];
  const overrides: Partial<Record<SettingKey, unknown>> = {};
  const settingsReader = { get: async (key: SettingKey) => overrides[key] ?? settingDefault(key) };
  // The real harness on a shell script: no person's folders, no code directory, no session.
  const stream = (input: CliInput) => {
    prompts.push(input.prompt);
    const { userId: _u, code: _c, session: _s, images: _i, ...rest } = input;
    return streamCli({ ...rest, resolve: () => fake });
  };
  // The rounds after the first are not streamed to the page: the same fake, read to its end.
  const run = async (input: CliInput) => {
    let text = "";
    for await (const chunk of stream(input)) if (typeof chunk === "string") text += chunk;
    return text.trim();
  };
  const { plugins } = world();
  const discussions = createDiscussionStore(db);
  const chat = createChatService(db, {
    discussions,
    run: createTurnRunner(db, run as never, stream as never),
    settingsReader: settingsReader as never,
    backgroundActor: (userId: string) => issueBackgroundActor(lookup as never, userId),
    mcp: {
      plugins,
      openScope: () => undefined,
      runConfig: async () => undefined,
      tokenOf: async () => undefined,
      isBound: async () => false,
    } as never,
  });
  const actions = createCatchUpActions({
    db,
    tasks: createTaskStore(db),
    loops: {} as never,
    discussions: {} as never,
    memory: {} as never,
    chat,
    features: {} as never,
    inbound: {} as never,
  });
  const actor = async () => (await issueBackgroundActor(lookup as never, A))!;

  /** The fake CLI prints one of `rounds` per run, in order, and the last one for every run after them. */
  async function script(rounds: string[]) {
    const dir = await mkdtemp(join(tmpdir(), "zetta-fake-"));
    for (const [i, body] of rounds.entries()) await writeFile(join(dir, `round-${i}`), `${body}\n`);
    const last = rounds.length - 1;
    const path = join(dir, "fake");
    await writeFile(
      path,
      `#!/bin/sh\nn=$(cat "${dir}/n" 2>/dev/null || echo 0)\necho $((n+1)) > "${dir}/n"\nif [ "$n" -gt ${last} ]; then n=${last}; fi\ncat "${dir}/round-$n"\n`,
    );
    await chmod(path, 0o755);
    fake = path;
  }
  const conversation = async () => {
    const who = await actor();
    const b = await chat.createBot(who, {
      name: `Sender ${uuidv7().slice(-6)}`,
      harness: "claude-code",
    });
    await db.update(bot).set({ onboarded: true }).where(eq(bot.id, b!.id));
    await plugins.install(pluginActor(A), "send-check-fake", {}, [b!.id]).catch(async (e) => {
      if ((e as { code?: string }).code !== "ALREADY_INSTALLED") throw e;
      await plugins.setBinding(pluginActor(A), b!.id, "send-check-fake", true);
    });
    return (await chat.createConversation(who, b!.id))!.id;
  };
  const say = async (c: string, content: string) => {
    const { rec, follow } = await chat.startTurn(await actor(), c, { content });
    for await (const _ of follow()) void _;
    await rec.finished;
  };
  const replies = (c: string) =>
    db
      .select()
      .from(message)
      .where(and(eq(message.conversationId, c), eq(message.role, "assistant")))
      .orderBy(asc(message.seq));
  const openCards = async () =>
    (
      await db
        .select()
        .from(attentionItem)
        .where(and(eq(attentionItem.ownerUserId, A), eq(attentionItem.kind, "send_held")))
    ).filter((c) => c.status === "open" || c.status === "acknowledged");
  const until = async (ok: () => Promise<boolean> | boolean, ms = 15_000) => {
    const end = Date.now() + ms;
    while (!(await ok())) {
      if (Date.now() > end) throw new Error("timed out waiting");
      await Bun.sleep(50);
    }
  };

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values({
      id: A,
      name: A,
      email: OWN,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db
      .insert(membership)
      .values({ userId: A, status: "active" as const, joinedAt: now, updatedAt: now });
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [A]);
  });
  beforeEach(async () => {
    sent.length = 0;
    prompts.length = 0;
    delete overrides.sendSourceCheck;
    await db
      .update(attentionItem)
      .set({ status: "cancelled" })
      .where(and(eq(attentionItem.ownerUserId, A), eq(attentionItem.kind, "send_held")));
  });

  test("a send whose link came from a tool result goes out", async () => {
    const c = await conversation();
    const link = "https://shop.example.invalid/orders/8841";
    await script([
      `${read("t1", "WebFetch", { url: "https://shop.example.invalid/orders" }, `Order 8841: ${link}?utm_source=list`)}\n${answer(sendBlock(OWN, `Your order: ${link}`))}`,
      answer("Sent."),
    ]);
    await say(c, "Send me the link of my last order.");
    expect(sent).toEqual([{ to: OWN, text: `Your order: ${link}` }]);
    expect(await openCards()).toEqual([]);
    const [reply] = await replies(c);
    expect(reply!.content).not.toContain("Held for a check");
  }, 60_000);

  test("an address a plugin returned, and a phone number written another way, go out", async () => {
    const c = await conversation();
    await script([
      answer(findBlock),
      answer(sendBlock("rita@example.invalid", "Rita, I will call +55 (11) 90000-0000 at noon.")),
      answer("Sent."),
    ]);
    await say(c, "Tell Rita I will call her at noon.");
    expect(sent.map((m) => m.to)).toEqual(["rita@example.invalid"]);
    expect(await openCards()).toEqual([]);
  }, 60_000);

  test("an invented address is held, the bot is told which, a repeat raises one card, and Send anyway sends it", async () => {
    const c = await conversation();
    const invented = "invented@example.invalid";
    await script([
      answer(sendBlock(invented, "Hello, the report is ready.")),
      answer(sendBlock(invented, "Hello, the report is ready.")),
      // A third try in the same turn changes nothing: still one card.
      answer(sendBlock(invented, "Hello! The report is ready.")),
      answer("I could not confirm the address invented@example.invalid."),
    ]);
    await say(c, "Tell the client the report is ready.");

    // Nothing was sent, and no approval card was raised for the held step.
    expect(sent).toEqual([]);
    expect((await chat.listProposals(await actor())).length).toBe(0);
    // The bot was told exactly which item has no source, and what to do about it.
    expect(prompts[1]).toContain("send-check-fake.send_message: held for a check");
    expect(prompts[1]).toContain(`- e-mail address: ${invented}`);
    expect(prompts[1]).toContain("read it back");
    expect(prompts[2]).toContain("held again");
    // The person reads it as a held step, not as a failure.
    const [reply] = await replies(c);
    expect(reply!.status).toBe("complete");
    expect(reply!.content).toContain("🔎 Held for a check");
    expect(reply!.content).not.toContain("zetta:problem");
    const held = await db
      .select()
      .from(auditEvent)
      .where(and(eq(auditEvent.ownerUserId, A), eq(auditEvent.detail, "send-check:send_message")));
    expect(held.length).toBe(3);
    expect(held.every((h) => h.outcome === "denied")).toBe(true);

    const open = await openCards();
    expect(open.length).toBe(1);
    expect(open[0]).toMatchObject({
      botId: reply!.botId,
      resultLink: `/chat/${c}`,
      occurrences: 2,
    });
    expect(open[0]!.detail).toContain(`- e-mail address: ${invented}`);
    expect(open[0]!.detail).toContain(`To: ${invented}`);
    expect(open[0]!.detail).toContain("Hello! The report is ready.");
    const queue = await buildQueue({ db, listProposals: chat.listProposals }, await actor());
    const card = queue.find((i) => i.source === "card" && i.id === open[0]!.id);
    expect(card).toMatchObject({
      kind: "send_held",
      actions: { act: "accept", actLabel: "Send anyway", deny: "dismiss", denyLabel: "Drop it" },
    });

    // Send anyway: the call the card showed runs, once, and the card leaves the queue.
    await script([answer("Done.")]);
    await actions.act(await actor(), open[0]!.id, {});
    expect(sent).toEqual([{ to: invented, text: "Hello! The report is ready." }]);
    expect(await openCards()).toEqual([]);
    // The bot is told in a quiet turn; wait for it so nothing runs past the test.
    await until(async () => (await replies(c)).filter((r) => r.status === "complete").length === 2);
    expect(prompts.at(-1)).toContain("chose to send it anyway");
    expect(sent.length).toBe(1);
  }, 90_000);

  test("Drop it sends nothing and closes the card", async () => {
    const c = await conversation();
    const invented = "nobody@example.invalid";
    await script([
      answer(sendBlock(invented, "Hi")),
      answer(sendBlock(invented, "Hi")),
      answer("I could not confirm the address."),
    ]);
    await say(c, "Write to the supplier.");
    const open = await openCards();
    expect(open.length).toBe(1);
    await actions.deny(await actor(), open[0]!.id);
    expect(sent).toEqual([]);
    expect(await openCards()).toEqual([]);
  }, 60_000);

  /** The newest bot of the test user, and a held-send card for it that is not tied to a chat or a room. */
  const newestBot = async () => {
    await conversation();
    const [made] = await db
      .select()
      .from(bot)
      .where(eq(bot.ownerUserId, A))
      .orderBy(desc(bot.createdAt), desc(bot.id))
      .limit(1);
    return made!;
  };
  /** `heldBot` is the bot the stored call belongs to; the card itself is always the bot's `botId`. */
  const heldCard = (botId: string, to: string, text: string, heldBot = botId) =>
    raiseAttention(db, A, {
      kind: "send_held",
      subjectId: uuidv7(),
      botId,
      title: "held",
      work: {
        held: "send",
        id: uuidv7(),
        botId: heldBot,
        conversationId: null,
        scope: {},
        call: {
          kind: "plugin",
          args: { plugin: "send-check-fake", tool: "send_message", args: { to, text } },
        },
        items: [],
      } as never,
    });

  test("Send anyway pressed twice at once sends once", async () => {
    const made = await newestBot();
    const card = await heldCard(made.id, "twice@example.invalid", "Once only.");
    const results = await Promise.allSettled([
      actions.act(await actor(), card.id, {}),
      actions.act(await actor(), card.id, {}),
    ]);
    expect(sent).toEqual([{ to: "twice@example.invalid", text: "Once only." }]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(AccessError);
    expect((refused.reason as AccessError).code).toBe("NOT_FOUND");
    expect(await openCards()).toEqual([]);
  }, 60_000);

  test("A send that cannot run leaves the card open", async () => {
    // A bot that does not exist: the held call cannot run, so the card must stay for another try or for Drop it.
    const made = await newestBot();
    const card = await heldCard(made.id, "gone@example.invalid", "Nobody to send it.", uuidv7());
    const failed = await actions.act(await actor(), card.id, {}).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(CatchUpError);
    expect((failed as CatchUpError).code).toBe("UNSUPPORTED");
    expect(sent).toEqual([]);
    const open = await openCards();
    expect(open.map((c) => [c.id, c.status])).toEqual([[card.id, "open"]]);
    // It can still be dropped afterwards.
    await actions.deny(await actor(), card.id);
    expect(await openCards()).toEqual([]);
  }, 60_000);

  test("Send anyway after Drop it does nothing", async () => {
    const made = await newestBot();
    const card = await heldCard(made.id, "dropped@example.invalid", "Dropped.");
    await actions.deny(await actor(), card.id);
    const refused = await actions.act(await actor(), card.id, {}).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(AccessError);
    expect((refused as AccessError).code).toBe("NOT_FOUND");
    expect(sent).toEqual([]);
  }, 60_000);

  test("Send anyway on a send held in a room wakes the room", async () => {
    // The bot, its plugin and a room it is in; the card is the one a held step of a room turn raises.
    await conversation();
    const [made] = await db
      .select()
      .from(bot)
      .where(eq(bot.ownerUserId, A))
      .orderBy(desc(bot.createdAt), desc(bot.id))
      .limit(1);
    const { discussion: room } = await discussions.open(await actor(), {
      title: "Report",
      goal: "Send the report",
      context: "",
      members: [{ bot: made!.id }],
      firstMessage: "Start.",
      createdBy: null,
      tainted: false,
      wake: false,
    });
    const invented = "room@example.invalid";
    const card = await raiseAttention(db, A, {
      kind: "send_held",
      subjectId: uuidv7(),
      botId: made!.id,
      title: "held",
      work: {
        held: "send",
        id: uuidv7(),
        botId: made!.id,
        conversationId: room.conversationId,
        scope: { discussionId: room.id },
        call: {
          kind: "plugin",
          args: {
            plugin: "send-check-fake",
            tool: "send_message",
            args: { to: invented, text: "Ready." },
          },
        },
        items: [],
      } as never,
    });
    const woken = () =>
      db
        .select({ botId: discussionTurn.botId })
        .from(discussionTurn)
        .where(eq(discussionTurn.discussionId, room.id));
    expect(await woken()).toEqual([]);
    await actions.act(await actor(), card.id, {});
    expect(sent).toEqual([{ to: invented, text: "Ready." }]);
    expect(await openCards()).toEqual([]);
    expect((await woken()).map((t) => t.botId)).toContain(made!.id);
    const posts = await db
      .select({ role: message.role, content: message.content })
      .from(message)
      .where(eq(message.conversationId, room.conversationId))
      .orderBy(asc(message.seq));
    expect(posts.at(-2)).toMatchObject({ role: "assistant" });
    expect(posts.at(-2)!.content).toContain("Used send-check-fake.send_message");
    expect(posts.at(-1)!.role).toBe("user");
    expect(posts.at(-1)!.content).toContain(`bot:${made!.id}`);
    expect(posts.at(-1)!.content).toContain("chose to send it anyway");
  }, 60_000);

  test("with the setting off nothing is compared", async () => {
    overrides.sendSourceCheck = "off";
    const c = await conversation();
    await script([answer(sendBlock("invented@example.invalid", "Hello")), answer("Sent.")]);
    await say(c, "Tell the client hello.");
    expect(sent).toEqual([{ to: "invented@example.invalid", text: "Hello" }]);
    expect(await openCards()).toEqual([]);
  }, 60_000);
});
