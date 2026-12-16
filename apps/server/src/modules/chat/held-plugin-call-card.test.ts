// The card for a held plugin call shows the call in full. Stand-in model and stand-in plugin transport: nothing is sent anywhere.
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess, issueBackgroundActor } from "../identity/access";
import "../integrations/plugins/whatsapp";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`hpc-a-${uuidv7()}`, `hpc-b-${uuidv7()}`];
const [A, B] = ids as [string, string];
const RECIPIENT = "5511900000000";
const TEXT = "Please wire the deposit to the new account today";
const block = (kind: string, args: object) =>
  `\`\`\`zetta:${kind}\n${JSON.stringify(args)}\n\`\`\``;

suite("a held plugin call's card shows its arguments", () => {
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
  const scripts = new Map<string, string[]>();
  const next = (t: { bot: { id: string } }) => scripts.get(t.bot.id)?.shift() ?? "done";
  const fakeRun = Object.assign(
    async (t: { bot: { id: string } }) => ({ text: next(t), stopped: false }),
    {
      stream: async function* (t: { bot: { id: string } }) {
        yield next(t);
      },
    },
  );
  const sent: { plugin: string; tool: string; args: Record<string, unknown> }[] = [];
  const mcp = {
    openScope: () => undefined,
    runConfig: async () => undefined,
    isBound: async () => false,
    tokenOf: async () => undefined,
    callTool: async () => "unused",
    plugins: {
      promptFor: async () => "",
      credentialGrants: async () => [],
      bindingScopes: async () => [],
      callTool: async (
        _a: unknown,
        _bot: string,
        plugin: string,
        tool: string,
        args: Record<string, unknown>,
      ) => {
        sent.push({ plugin, tool, args });
        return '{"sent":true}';
      },
    },
  };
  const chat = createChatService(db, {
    run: fakeRun as never,
    computer: { epochOf: () => 0 } as never,
    mcp: mcp as never,
  });
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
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
  const rows = async (sql: string, params: unknown[] = []) =>
    (await db.$client.query(sql, params)).rows as any[];
  const actor = async (id: string) =>
    (await issueBackgroundActor(async () => ({ isAdmin: false }) as never, id))!;

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values(
      ids.map((id) => ({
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
        ids.map((userId) => ({ userId, status: "active" as const, joinedAt: now, updatedAt: now })),
      );
  });
  afterAll(async () => {
    await cleanupTestUsers(db, ids);
  });

  /** A's team bot, asked by B: a bot someone else owns, so its plugin writes wait for B on one card. */
  const heldSend = async (name: string, extra: Record<string, unknown> = {}) => {
    const theirs = (await call(A, "POST", "/api/bots", { name })).json.bot.id as string;
    await rows("update bot set onboarded = true, harness = 'claude-code' where id = $1", [theirs]);
    const c = (await call(B, "POST", "/api/conversations", { botId: theirs })).json.conversation
      .id as string;
    scripts.set(theirs, [
      block("plugin", {
        plugin: "whatsapp",
        tool: "send_message",
        args: { chat: RECIPIENT, text: TEXT, ...extra },
      }),
      "Sent.",
    ]);
    const { follow } = await chat.startTurn(await actor(B), c, { content: "tell them hello" });
    for await (const _ of follow()) {
      /* drain */
    }
    const [card] = await rows(
      "select id, kind, diff, patch from config_proposal where proposed_by_bot_id = $1 and status = 'pending'",
      [theirs],
    );
    return { theirs, card };
  };

  test("the card for a held plugin call shows the recipient and the text it will send", async () => {
    sent.length = 0;
    const { card } = await heldSend("Courier");
    expect(card.kind).toBe("bot_action");
    expect(sent).toEqual([]); // nothing went out before the click
    const shown = JSON.stringify(card.diff);
    expect(shown).toContain(RECIPIENT);
    expect(shown).toContain(TEXT);
  });

  test("the card hides a credential argument and marks a cut value, while the stored call stays whole", async () => {
    const long = "w".repeat(450);
    const { card } = await heldSend("Courier3", { apiToken: "sk-test-0000", note: long });
    // A send shows as several rows (who gets it, the text, the other arguments): the card is all of them.
    const shown = (card.diff as { to: string }[]).map((r) => r.to).join("\n");
    expect(shown).toContain(RECIPIENT);
    expect(shown).toContain("apiToken: [hidden]");
    expect(shown).not.toContain("sk-test-0000");
    expect(shown).toContain(`${"w".repeat(300)}… 150 more characters`);
    expect(card.patch.calls[0].args.args.note).toBe(long);
  });

  test("Approve runs exactly the stored call", async () => {
    sent.length = 0;
    const { card } = await heldSend("Courier2");
    const r = await call(B, "POST", `/api/proposals/${card.id}/decision`, { approve: true });
    expect(r.status).toBe(200);
    expect(sent).toEqual([
      { plugin: "whatsapp", tool: "send_message", args: { chat: RECIPIENT, text: TEXT } },
    ]);
  });
});
