/**
 * The Chief (on a CLI engine, scripted here) moves a bot onto one of the person's AG-UI agents with its usual `zetta:bot` card. It
 * knows agents by name and framework only: their ids, addresses and headers never reach its prompt or the card.
 */
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createChatService } from "../chat/service";
import { createConnectionsService } from "../connections/service";
import { createConnectionStore } from "../connections/store";
import { createIdentityAccess, issueBackgroundActor } from "../identity/access";
import { createAguiAgents } from "./agents";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const A = `agui-chief-a-${uuidv7()}`;
const B = `agui-chief-b-${uuidv7()}`;
// The key the connection suites use: one test database holds one key check.
const KEY = Buffer.alloc(32, 7).toString("base64");
const AGENT_URL = "https://agents.example.invalid/run";

suite("the Chief and AG-UI agents", () => {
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
  let script: string[] = [];
  const prompts: string[] = [];
  const fakeRun = Object.assign(
    async (t: { prompt: string }) => {
      prompts.push(t.prompt);
      return { text: script.shift() ?? "done", stopped: false };
    },
    {
      stream: async function* (t: { prompt: string }) {
        prompts.push(t.prompt);
        yield script.shift() ?? "done";
      },
    },
  );
  let app: ReturnType<typeof createApp>;
  let agentId = "";
  let purge: () => Promise<unknown> = async () => undefined;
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

  beforeAll(async () => {
    const store = await createConnectionStore(db, {
      configuration: { key: KEY, keyId: "v1" },
      allowedProviders: ["anthropic", "ag-ui"],
      initializeEmpty: true,
    });
    const connections = createConnectionsService(db, store);
    purge = async () => {
      await connections.purgeOwner(A);
      await connections.purgeOwner(B);
    };
    const agents = createAguiAgents({ db, connections, allowPrivate: () => true });
    app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      chat: { access, chat: createChatService(db, { run: fakeRun as never, connections }) },
      webOrigin: "http://web.test",
      desktopOrigins: [],
      drain: () => {},
    });
    const now = new Date();
    for (const id of [A, B]) {
      await db.insert(user).values({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      });
      await db
        .insert(membership)
        .values({ userId: id, status: "active" as const, joinedAt: now, updatedAt: now });
    }
    const actor = (id: string) =>
      issueBackgroundActor(async () => ({ isAdmin: false }) as never, id).then((a) => a!);
    agentId = (
      await agents.register(await actor(A), {
        name: "Research agent",
        url: AGENT_URL,
        framework: "Python graph",
        header: "Bearer sk-test-agui-3333333333",
      })
    ).id;
    // Someone else's agent with the same name: the Chief never reaches it.
    await agents.register(await actor(B), { name: "Research agent", url: AGENT_URL });
  });
  afterAll(async () => {
    await db.$client
      .query("delete from bot where owner_user_id = any($1)", [[A, B]])
      .catch(() => undefined);
    await purge().catch(() => undefined);
    await cleanupTestUsers(db, [A, B]).catch(() => undefined);
  });

  const chiefChat = async () => {
    const found = ((await call(A, "GET", "/api/bots?kind=chief")).json.items as any[]).find(
      (b) => b.kind === "chief",
    );
    const chief = (
      await call(A, "PATCH", `/api/bots/${found.id}`, {
        expectedVersion: found.version,
        patch: { harness: "codex" },
      })
    ).json.bot;
    const c = (await call(A, "POST", "/api/conversations", { botId: chief.id })).json.conversation
      .id as string;
    return async (reply: string[], content: string) => {
      script = reply;
      return (await call(A, "POST", `/api/conversations/${c}/messages`, { content })).json.assistant
        .content as string;
    };
  };
  const bot = async (name: string) =>
    ((await call(A, "GET", "/api/bots?limit=100")).json.items as any[]).find(
      (b) => b.name === name,
    );

  test("bot.list names the person's agents by name and framework only", async () => {
    const say = await chiefChat();
    prompts.length = 0;
    await say(['```zetta:bot\n{"action":"list"}\n```'], "which agents do I have?");
    const all = prompts.join("\n");
    expect(all).toContain('"name":"Research agent","framework":"Python graph"');
    expect(all).not.toContain(agentId);
    expect(all).not.toContain(AGENT_URL);
    expect(all).not.toContain("sk-test-agui");
  });

  test("switching a bot onto an agent is a card that shows the agent's name, and applies once approved", async () => {
    await call(A, "POST", "/api/bots", { name: "Scout", harness: "fixture" });
    const say = await chiefChat();
    await say(
      ['```zetta:bot\n{"action":"update","bot":"Scout","agent":"Research agent"}\n```'],
      "put Scout on my research agent",
    );
    expect((await bot("Scout")).harness).toBe("fixture");
    const [card] = (await call(A, "GET", "/api/proposals")).json.items as any[];
    expect(card.kind).toBe("chief_action");
    expect(card.diff).toContainEqual({ field: "agent", from: null, to: "Research agent" });
    expect(JSON.stringify(card.diff)).not.toContain(agentId);
    expect(
      (await call(A, "POST", `/api/proposals/${card.id}/decision`, { approve: true })).json.status,
    ).toBe("approved");
    expect(await bot("Scout")).toMatchObject({ harness: "ag-ui", model: agentId });
  });

  test("an agent the person does not have is refused, with no card", async () => {
    const say = await chiefChat();
    prompts.length = 0;
    await say(
      ['```zetta:bot\n{"action":"update","bot":"Scout","agent":"Writing agent"}\n```'],
      "put Scout on my writing agent",
    );
    expect(prompts.join("\n")).toContain('no AG-UI agent called "Writing agent"');
    expect((await call(A, "GET", "/api/proposals")).json.items).toEqual([]);
  });
});
