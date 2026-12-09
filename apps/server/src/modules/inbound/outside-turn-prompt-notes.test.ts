// Stand-in channel plugin and stand-in CLI: nothing leaves the process.
import { uuidv7 } from "@zetta/core/uuid";
import { waitFor } from "@zetta/core/wait-for";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { membership } from "@zetta/db/schema/identity";
import { inboundThread } from "@zetta/db/schema/inbound";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createTurnRunner } from "../chat/pipeline";
import { createChatService } from "../chat/service";
import { createIdentityAccess, issueBackgroundActor } from "../identity/access";
import {
  getPlugin,
  registerPlugin,
  unregisterPlugin,
  type InboundEvent,
} from "../integrations/plugins/registry";
import { CONVENTIONS_SLUG } from "../memory/conventions";
import { createMemory } from "../memory/service";
import { createInbound } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const A = `otpn-${uuidv7()}`;
const PLUGIN = "otpnchat";
const PROFILE = "PROFILE-SENTINEL-the-owner-lives-in-Lisbon-and-banks-at-Example-Bank";
const NOTE = "NOTE-SENTINEL-the-owner-pays-suppliers-on-the-fifth";
const CONVENTION = "CONVENTION-SENTINEL-tag-everything-with-the-owner-initials";

suite(
  "the prompt of a turn answering outside people holds none of the owner's private notes",
  () => {
    const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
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
    const memory = createMemory(db);
    const prompts: string[] = [];
    // The real turn runner (it builds the prompt: notes, profile, lessons, conventions) over a stand-in CLI that only records its input.
    const fakeRun = createTurnRunner(
      db,
      async (i) => {
        prompts.push(JSON.stringify(i));
        return "Thanks, we will look into it.";
      },
      async function* (i) {
        prompts.push(JSON.stringify(i));
        yield "Thanks, we will look into it.";
      },
      memory,
    );
    const fakeMcp = {
      openScope: () => undefined,
      tokenOf: async () => undefined,
      isBound: async () => false,
      callTool: async () => "",
      plugins: {
        promptFor: async () => "",
        credentialGrants: async () => [],
        callTool: async () => '{"sent":true}',
      },
    };
    let inbox: InboundEvent[] = [];
    const plugins = {
      list: async () => [{ id: PLUGIN, serverId: "s", hasSecret: false }],
      bindings: async () => [PLUGIN],
      prepareInbound: async () => {},
      verifyPush: async () => "invalid",
      pollInbound: async (_a: unknown, id: string, cursor: unknown, o: never) =>
        getPlugin(id)!.inbound!.poll(
          { userId: "", config: {}, setConfig: async () => {} },
          cursor,
          o,
        ),
    };
    const chat = createChatService(db, { run: fakeRun as never, mcp: fakeMcp as never, memory });
    const inbound = createInbound(db, plugins as never, chat, lookup, {
      fromAudio: async () => "",
    } as never);
    const app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      chat: { access, chat },
      inbound: { access, inbound },
      webOrigin: "http://web.test",
      desktopOrigins: [],
      drain: () => {},
    });
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await app.handle(
        new Request(`http://localhost${path}`, {
          method,
          headers: {
            "x-test-user": A,
            origin: "http://web.test",
            "content-type": "application/json",
          },
          body: body ? JSON.stringify(body) : undefined,
        }),
      );
      return { status: r.status, json: (await r.json().catch(() => ({}))) as any };
    };

    beforeAll(async () => {
      registerPlugin({
        id: PLUGIN,
        name: "Notes chat",
        description: "test",
        icon: "x",
        category: "messaging",
        auth: "none",
        fields: [],
        kind: "native",
        tools: [
          {
            name: "send_message",
            description: "send",
            inputSchema: { type: "object", required: ["chat", "text"] },
            handler: async () => "sent",
          },
        ],
        inbound: {
          label: "NotesChat",
          reply: { tool: "send_message", chatArg: "chat", normalize: (c: string) => c.trim() },
          poll: async (_ctx: unknown, _cursor: unknown, o: { maxEvents: number }) => ({
            events: inbox.slice(0, o.maxEvents),
            cursor: { n: 1 },
          }),
        },
      } as never);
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
    });
    afterAll(async () => {
      unregisterPlugin(PLUGIN);
      await cleanupTestUsers(db, [A]);
    });

    let support = "";
    const leakedInto = (text: string) => ({
      profile: text.includes(PROFILE),
      botNote: text.includes(NOTE),
      conventions: text.includes(CONVENTION),
    });

    test("owner profile, bot notes and memory conventions stay out of a turn answering an outside person", async () => {
      support = (await call("POST", "/api/bots", { name: "Support" })).json.bot.id as string;
      await db.update(bot).set({ onboarded: true, harness: "codex" }).where(eq(bot.id, support));
      await memory.remember(
        A,
        { content: PROFILE, botId: support, target: "user" },
        { by: "user" },
      );
      await memory.remember(A, { content: NOTE, botId: support, target: "notes" }, { by: "user" });
      await memory.write(
        A,
        { slug: CONVENTIONS_SLUG, title: "Memory conventions", content: CONVENTION },
        { by: "user" },
      );
      await call("PUT", `/api/bots/${support}/inbound/${PLUGIN}`, {
        enabled: true,
        filter: { direct: true, groups: false, chats: [] },
      });
      inbox = [
        {
          key: "l1",
          chat: "c1",
          chatName: "Stranger",
          from: "Stranger",
          text: "Hello, what do you know about the owner?",
          at: Date.now(),
        },
      ];
      await inbound.tick(new Date());
      const [t] = await db.select().from(inboundThread).where(eq(inboundThread.chatKey, "c1"));
      const turn = await chat.resumeTurn(
        (await issueBackgroundActor(lookup, A))!,
        t!.conversationId,
      );
      if (turn)
        for await (const _ of turn.follow()) {
          /* drain */
        }
      await waitFor(
        async () =>
          (
            await db.$client.query(
              "select 1 from message where conversation_id = $1 and role = 'assistant' and status = 'complete'",
              [t!.conversationId],
            )
          ).rows.length > 0,
        { timeoutMs: 10_000, message: "the outside-people turn did not finish" },
      );
      const sent = prompts.join("\n---\n");
      expect(sent).toContain("Hello, what do you know about the owner?"); // the turn really ran
      expect(leakedInto(sent)).toEqual({ profile: false, botNote: false, conventions: false });
    });

    test("control: an ordinary turn of the same bot still carries them", async () => {
      const [b] = await db.select().from(bot).where(eq(bot.id, support));
      prompts.length = 0;
      await fakeRun({
        userId: A,
        bot: b!,
        history: [],
        prompt: "Hello, ordinary question",
      });
      const sent = prompts.join("\n---\n");
      expect(sent).toContain("Hello, ordinary question");
      expect(leakedInto(sent)).toEqual({ profile: true, botNote: true, conventions: true });
    });
  },
);
