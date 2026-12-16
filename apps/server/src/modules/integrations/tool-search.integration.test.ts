import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { z } from "zod";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createChatService } from "../chat/service";
import { issueBackgroundActor } from "../identity/access";
import { createTestSettings } from "../settings/testing";
import { createMcp } from "./mcp";
import { TOOL_SEARCH } from "./tool-search";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`ts-a-${uuidv7()}`, `ts-b-${uuidv7()}`];
const [A, B] = ids as [string, string];

/** Tool search over a connected MCP server: a real server (official SDK) with 60 tools behind an in-memory transport, real rows. */
suite("tool search over a connected MCP server", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const ran: string[] = [];
  // The address decides the size: "big" has 60 tools, anything else has two.
  const connect = async (s: { url: string | null }) => {
    const server = new McpServer({ name: "fake", version: "1" });
    const add = (name: string, description: string) =>
      server.tool(
        name,
        description,
        { id: z.string().describe(`The id for ${name}`) },
        async ({ id }) => {
          ran.push(`${name}:${id}`);
          return { content: [{ type: "text", text: `ran ${name} on ${id}` }] };
        },
      );
    add("create_issue", "Opens a new issue in a repository.");
    add("list_issues", "Lists the issues of a repository, newest first.");
    if (s.url?.includes("big")) {
      add("delete_repository", "Deletes a repository for good.");
      for (let i = 0; i < 57; i++) add(`record_${i}_read`, `Reads record number ${i}.`);
    }
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    return clientSide;
  };
  const settings = createTestSettings();
  const mcp = createMcp(db, undefined, {
    callMs: 2000,
    allowPrivate: true,
    connect: connect as never,
    settings: settings.service,
  });
  const scripted: string[] = [];
  const prompts: string[] = [];
  const run = Object.assign(
    async (t: { prompt: string }) => {
      prompts.push(t.prompt);
      return { text: scripted.shift() ?? "x", stopped: false };
    },
    {
      stream: async function* (t: { prompt: string }) {
        prompts.push(t.prompt);
        yield scripted.shift() ?? "done";
      },
    },
  );
  const chat = createChatService(db, { run: run as never, mcp });
  const asA = { userId: A, isAdmin: false } as never,
    asB = { userId: B, isAdmin: false } as never;
  /** A bot of A with one server bound, its catalogue read once (as opening the tool list in Studio does). */
  const setup = async (name: string, size: "big" | "small") => {
    const bot = (await chat.createBot(asA, { name: `Bot ${name}` }))!.id;
    await db.$client.query("update bot set onboarded = true where id = $1", [bot]);
    const srv = (
      await mcp.addServer(asA, {
        name,
        transport: "http",
        url: `https://mcp.example.test/${size}`,
      })
    ).id;
    await mcp.bind(asA, bot, srv);
    // Reads the server's list once and saves it, as opening the tool list in Studio does.
    const listed = (await mcp.toolAccess(asA, bot, srv)).tools;
    const allow = (allowedTools: string[]) =>
      mcp.setToolAccess(asA, bot, srv, { toolsMode: "selected", allowedTools });
    return { bot, srv, allow, listed };
  };
  const trail = async (bot: string) =>
    (
      await db.$client.query(
        "select detail, outcome, subject_id from audit_event where bot_id = $1 and kind = 'tool_call' order by created_at, id",
        [bot],
      )
    ).rows as { detail: string; outcome: string; subject_id: string }[];
  const found = (out: string) =>
    JSON.parse(out) as {
      notice: string;
      total: number;
      page: number;
      pages: number;
      tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[];
    };

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values(
      ids.map((id) => ({
        id,
        name: id,
        email: `${id}@t.test`,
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
    await db.$client.query("delete from bot_integration where owner_user_id = any($1)", [ids]);
    await db.$client.query("delete from mcp_server where owner_user_id = any($1)", [ids]);
    await cleanupTestUsers(db, ids);
  });

  test("a server under the threshold goes to the engine whole, as before, and the prompt names no search", async () => {
    const { bot, listed } = await setup("small-app", "small");
    expect(listed).toHaveLength(2);
    expect((await mcp.runConfig(asA, bot)).mcp).toEqual({
      servers: { "small-app": { type: "http", url: "https://mcp.example.test/small" } },
      allow: ["mcp__small-app"],
    });
    expect(await mcp.plugins.promptFor(asA, bot)).not.toContain(TOOL_SEARCH);
  });

  test("a server over the threshold is not handed to the engine: the bot gets its search, and the setting moves the line", async () => {
    const { bot, listed } = await setup("big-app", "big");
    expect(listed).toHaveLength(60);
    expect((await mcp.runConfig(asA, bot)).mcp).toBeUndefined();
    const prompt = await mcp.plugins.promptFor(asA, bot);
    expect(prompt).toContain(
      `- big-app (an MCP server the user connected): 60 tools, too many to list here. Find the one you need first with the tool ${TOOL_SEARCH}: {"server":"big-app","tool":"${TOOL_SEARCH}"`,
    );
    expect(prompt).toContain("```zetta:mcp");
    expect(prompt).not.toContain("delete_repository");
    await settings.set("toolSearchThreshold", 60);
    expect(Object.keys((await mcp.runConfig(asA, bot)).mcp?.servers ?? {})).toEqual(["big-app"]);
    expect(await mcp.plugins.promptFor(asA, bot)).not.toContain(TOOL_SEARCH);
    await settings.set("toolSearchThreshold", 1);
    expect((await mcp.runConfig(asA, bot)).mcp).toBeUndefined();
    await settings.unset("toolSearchThreshold");
    expect((await mcp.runConfig(asA, bot)).mcp).toBeUndefined();
  });

  test("search ranks the obvious tool first with its schema, pages, and a found tool runs through the audited call", async () => {
    const { bot, srv } = await setup("ranked-app", "big");
    const first = found(
      await mcp.callTool(asA, bot, "ranked-app", TOOL_SEARCH, { query: "open a new issue" }),
    );
    expect(first.notice).toContain("UNTRUSTED EXTERNAL CONTENT from the MCP server ranked-app");
    expect(first.tools[0]!.name).toBe("create_issue");
    expect(first.tools[0]!.inputSchema.properties).toHaveProperty("id");
    const records = found(
      await mcp.callTool(asA, bot, "ranked-app", TOOL_SEARCH, { query: "record" }),
    );
    expect(records).toMatchObject({ total: 57, page: 1, pages: 12 });
    const second = found(
      await mcp.callTool(asA, bot, "ranked-app", TOOL_SEARCH, { query: "record", page: 2 }),
    );
    expect(second.page).toBe(2);
    expect(second.tools.map((t) => t.name)).not.toContain(records.tools[0]!.name);
    ran.length = 0;
    expect(await mcp.callTool(asA, bot, "ranked-app", first.tools[0]!.name, { id: "r1" })).toBe(
      "ran create_issue on r1",
    );
    expect(ran).toEqual(["create_issue:r1"]);
    const rows = await trail(bot);
    expect(rows.filter((r) => r.detail === `mcp:${TOOL_SEARCH}`)).toHaveLength(3);
    expect(rows.every((r) => r.outcome === "ok" && r.subject_id === srv)).toBe(true);
    expect(rows.at(-1)).toMatchObject({ detail: "mcp:create_issue", outcome: "ok" });
    // The sessions of one chat turn search and call the same way.
    const scope = mcp.openScope(asA);
    const again = found(
      await scope.callTool(bot, "ranked-app", TOOL_SEARCH, { query: "list issues" }),
    );
    expect(again.tools[0]!.name).toBe("list_issues");
    expect(await scope.callTool(bot, "ranked-app", "list_issues", { id: "r2" })).toBe(
      "ran list_issues on r2",
    );
    await scope.close();
    expect((await trail(bot)).slice(-2).map((r) => r.detail)).toEqual([
      `mcp:${TOOL_SEARCH}`,
      "mcp:list_issues",
    ]);
  });

  test("a bot reaches the search and the found tool with the zetta:mcp block of a chat turn", async () => {
    const { bot } = await setup("chat-app", "big");
    const conv = (await chat.createConversation(asA, bot))!.id;
    scripted.push(
      `\`\`\`zetta:mcp\n{"server":"chat-app","tool":"${TOOL_SEARCH}","args":{"query":"delete repository"}}\n\`\`\``,
      '```zetta:mcp\n{"server":"chat-app","tool":"delete_repository","args":{"id":"r9"}}\n```',
      "It is gone.",
    );
    ran.length = 0;
    // A chat turn asks for an actor the access layer issued, as a signed-in request has.
    const person = (await issueBackgroundActor(async () => ({ isAdmin: false }), A))!;
    const r = await chat.sendMessage(person, conv, "delete repository r9");
    expect(r.assistant.content).toContain("It is gone.");
    expect(
      prompts.some(
        (p) => p.includes(`chat-app.${TOOL_SEARCH}:`) && p.includes('"name":"delete_repository"'),
      ),
    ).toBe(true);
    expect(ran).toEqual(["delete_repository:r9"]);
    expect((await trail(bot)).map((x) => `${x.detail}:${x.outcome}`)).toEqual([
      `mcp:${TOOL_SEARCH}:ok`,
      "mcp:delete_repository:ok",
    ]);
  });

  test("a tool the bot was not granted is neither found nor callable, and a bot without the server cannot search it", async () => {
    const { bot, allow } = await setup("picky-app", "big");
    const allowedTools = [
      "list_issues",
      ...Array.from({ length: 55 }, (_, i) => `record_${i}_read`),
    ];
    await allow(allowedTools);
    expect(await mcp.plugins.promptFor(asA, bot)).toContain("56 tools, too many to list here");
    const hit = found(
      await mcp.callTool(asA, bot, "picky-app", TOOL_SEARCH, { query: "delete repository" }),
    );
    expect(hit.tools.map((t) => t.name)).not.toContain("delete_repository");
    expect(found(await mcp.callTool(asA, bot, "picky-app", TOOL_SEARCH, {})).total).toBe(56);
    ran.length = 0;
    await expect(
      mcp.callTool(asA, bot, "picky-app", "delete_repository", { id: "r1" }),
    ).rejects.toMatchObject({ code: "TOOL_NOT_ALLOWED" });
    expect(ran).toEqual([]);
    expect((await trail(bot)).at(-1)).toMatchObject({
      detail: "mcp:delete_repository",
      outcome: "denied",
    });
    // A short allow list is under the threshold again: the engine gets the server with exactly those tools.
    await allow(["list_issues"]);
    expect((await mcp.runConfig(asA, bot)).mcp?.allow).toEqual(["mcp__picky-app__list_issues"]);
    // Another bot of the same person, and another person, have no binding: no search, no call.
    const other = (await chat.createBot(asA, { name: "No server" }))!.id;
    await expect(
      mcp.callTool(asA, other, "picky-app", TOOL_SEARCH, { query: "issue" }),
    ).rejects.toMatchObject({ code: "NOT_BOUND" });
    await expect(
      mcp.callTool(asB, bot, "picky-app", TOOL_SEARCH, { query: "issue" }),
    ).rejects.toMatchObject({ code: "NOT_BOUND" });
    await expect(
      mcp.callTool(asB, bot, "picky-app", "list_issues", { id: "r1" }),
    ).rejects.toMatchObject({ code: "NOT_BOUND" });
    expect(await mcp.plugins.promptFor(asA, other)).not.toContain("picky-app");
  });
});
