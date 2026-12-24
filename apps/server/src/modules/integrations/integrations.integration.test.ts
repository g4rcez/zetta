import { uuidv7 } from "@zetta/core/uuid";
import { connection } from "@zetta/db/schema/connections";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { z } from "zod";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { sealedFor } from "../../test-support/sealed";
import { createChatService } from "../chat/service";
import { createIdentityAccess, requireOwned, type ActiveActor } from "../identity/access";
import { createMcp } from "./mcp";
import { createTestSettings } from "../settings/testing";
import { createSources, parseFeed } from "./sources";
import { createFeaturesService } from "../features/service";

void Client;
const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`int-a-${uuidv7()}`, `int-b-${uuidv7()}`];
const [A, B] = ids as [string, string];

describe("parseFeed", () => {
  test("reads RSS and Atom, strips markup and bounds output", () => {
    const rss = `<rss><channel><item><title><![CDATA[Hello <b>World</b>]]></title><link>https://x.test/1</link><description>First &amp; best</description></item><item><title>Two</title><link>https://x.test/2</link></item></channel></rss>`;
    expect(parseFeed(rss)).toEqual([
      { title: "Hello World", link: "https://x.test/1", summary: "First & best" },
      { title: "Two", link: "https://x.test/2", summary: "" },
    ]);
    const atom = `<feed><entry><title>A1</title><link href="https://y.test/a"/><summary>sum</summary></entry></feed>`;
    expect(parseFeed(atom)[0]).toMatchObject({
      title: "A1",
      link: "https://y.test/a",
      summary: "sum",
    });
    expect(
      parseFeed("<rss>" + "<item><title>t</title></item>".repeat(50) + "</rss>", 10),
    ).toHaveLength(10);
  });
});

suite("MCP integrations and sources against compose postgres", () => {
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
  let opened = 0,
    closed = 0,
    slow = false;
  // A real MCP server (official SDK) behind an in-memory transport; sessions are counted to prove they are always closed.
  const connect = async () => {
    const server = new McpServer({ name: "fake", version: "1" });
    server.tool("echo", "echoes text", { text: z.string() }, async ({ text }) => ({
      content: [{ type: "text", text: `echo:${text}` }],
    }));
    server.tool("slow", "never answers in time", {}, async () => {
      await Bun.sleep(slow ? 60_000 : 1);
      return { content: [{ type: "text", text: "late" }] };
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    opened++;
    const close = clientSide.close.bind(clientSide);
    let done = false;
    clientSide.close = async () => {
      if (!done) {
        done = true;
        closed++;
      }
      await close();
    };
    return clientSide;
  };
  // Plugins with settings (Google's OAuth client) seal them in the connection store; the secrets stay in memory here, the rows are real.
  const sealed = new Map<string, { owner: string; secret: string }>();
  const connections = {
    configured: () => true,
    create: async (
      a: { userId: string },
      v: { secret: string; provider: string; label: string },
    ) => {
      const id = uuidv7(),
        now = new Date();
      await db.insert(connection).values({
        id,
        ownerUserId: a.userId,
        kind: "api-key",
        provider: v.provider,
        label: v.label,
        state: "active",
        revision: 1,
        createdAt: now,
        updatedAt: now,
        revokedAt: null,
        currentCredentialVersion: 1,
      });
      sealed.set(id, { owner: a.userId, secret: v.secret });
      return { id };
    },
    list: async (a: { userId: string }) =>
      [...sealed].filter(([, c]) => c.owner === a.userId).map(([id]) => ({ id, revision: 1 })),
    revoke: async (_a: unknown, id: string) => {
      sealed.delete(id);
    },
    secretFor: async (a: { userId: string }, id: string) => {
      const c = sealed.get(id);
      if (!c || c.owner !== a.userId) throw new Error("nope");
      return Buffer.from(c.secret);
    },
  } as never;
  const mcp = createMcp(db, connections, {
    callMs: 400,
    allowPrivate: true,
    stdioAllowlist: [{ command: "/usr/bin/true", args: [] }],
    connect,
    memberStdio: true,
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
  const features = createFeaturesService(
    db,
    run as never,
    undefined,
    undefined,
    createSources(db, undefined, {
      allowPrivate: true,
      fetcher: async (u) =>
        u.includes("bad")
          ? Promise.reject(new Error("down"))
          : `<rss><item><title>Item from ${u}</title><link>${u}/1</link></item></rss>`,
    }) as never,
  );
  const sources = createSources(db, undefined, {
    allowPrivate: true,
    fetcher: async (u) =>
      u.includes("bad")
        ? Promise.reject(new Error("down"))
        : `<rss><item><title>Item from ${u}</title><link>${u}/1</link></item></rss>`,
  });
  const chat = createChatService(db, {
    run: run as never,
    mcp,
  });
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    features: { access, features },
    integrations: { access, mcp, sources },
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
    await db.$client.query("delete from source where owner_user_id = any($1)", [ids]);
    await cleanupTestUsers(db, ids);
  });

  test("a local (stdio) server is for the administrator unless members are allowed", async () => {
    const strict = createMcp(db, undefined, {
      stdioAllowlist: [{ command: "/usr/bin/true", args: [] }],
      connect,
      memberStdio: false,
    });
    const member = await strict
      .addServer(
        { userId: A, isAdmin: false },
        { name: "local", transport: "stdio", command: "/usr/bin/true" },
      )
      .catch((e) => e);
    expect(member).toMatchObject({ code: "STDIO_NOT_ALLOWED" });
    expect(
      await strict.addServer(
        { userId: A, isAdmin: true },
        { name: "local-admin", transport: "stdio", command: "/usr/bin/true" },
      ),
    ).toMatchObject({ name: "local-admin" });
  });
  describe("local commands follow the settings mcpMemberStdio and mcpAllowlist", () => {
    const admin = { userId: A, isAdmin: true };
    const member = { userId: B, isAdmin: false };
    const add = (m: ReturnType<typeof createMcp>, who: typeof admin, name: string) =>
      m.addServer(who, { name, transport: "stdio", command: "/usr/bin/true" }).then(
        () => "added",
        (e) => (e as { code?: string }).code ?? String(e),
      );
    afterAll(() => db.$client.query("delete from mcp_server where owner_user_id = any($1)", [ids]));
    const fresh = () => {
      const settings = createTestSettings();
      return { settings, mcp: createMcp(db, undefined, { connect, settings: settings.service }) };
    };

    test("the allowlist is read on every call: a command appears and disappears with no restart", async () => {
      const { settings, mcp: m } = fresh();
      expect(await add(m, admin, "al-1")).toBe("STDIO_NOT_ALLOWED"); // nothing stored: the default is an empty list
      await settings.set("mcpAllowlist", ["/usr/bin/true"]);
      expect(await add(m, admin, "al-2")).toBe("added");
      await settings.set("mcpAllowlist", ["/usr/bin/false"]);
      expect(await add(m, admin, "al-3")).toBe("STDIO_NOT_ALLOWED");
      await settings.set("mcpAllowlist", ["/usr/bin/false", "/usr/bin/true"]);
      expect(await add(m, admin, "al-4")).toBe("added");
      await settings.unset("mcpAllowlist");
      expect(await add(m, admin, "al-5")).toBe("STDIO_NOT_ALLOWED");
    });

    test("members are refused until the setting mcpMemberStdio is on, and again when it goes off", async () => {
      const { settings, mcp: m } = fresh();
      await settings.set("mcpAllowlist", ["/usr/bin/true"]);
      expect(await add(m, member, "ms-1")).toBe("STDIO_NOT_ALLOWED"); // the default is off
      await settings.set("mcpMemberStdio", "on");
      expect(await add(m, member, "ms-2")).toBe("added");
      await settings.set("mcpMemberStdio", "off");
      expect(await add(m, member, "ms-3")).toBe("STDIO_NOT_ALLOWED");
      expect(await add(m, admin, "ms-4")).toBe("added"); // the administrator never needed it
    });

    test("the old variables ZETTA_MCP_ALLOWLIST and ZETTA_MCP_MEMBER_STDIO have no effect", async () => {
      const was = {
        list: process.env.ZETTA_MCP_ALLOWLIST,
        stdio: process.env.ZETTA_MCP_MEMBER_STDIO,
      };
      try {
        process.env.ZETTA_MCP_ALLOWLIST = "/usr/bin/true";
        process.env.ZETTA_MCP_MEMBER_STDIO = "1";
        const { settings, mcp: m } = fresh();
        // Set before the service was built, and still nothing allows it: no stored value, so the defaults count.
        expect(await add(m, admin, "ev-1")).toBe("STDIO_NOT_ALLOWED");
        await settings.set("mcpAllowlist", ["/usr/bin/true"]);
        expect(await add(m, member, "ev-2")).toBe("STDIO_NOT_ALLOWED"); // the variable's 1 does not open it to members
        // A stored list wins over the variable's.
        process.env.ZETTA_MCP_ALLOWLIST = "/usr/bin/true";
        await settings.set("mcpAllowlist", ["/usr/bin/false"]);
        expect(await add(m, admin, "ev-3")).toBe("STDIO_NOT_ALLOWED");
        process.env.ZETTA_MCP_MEMBER_STDIO = "0";
        await settings.set("mcpAllowlist", ["/usr/bin/true"]);
        await settings.set("mcpMemberStdio", "on");
        expect(await add(m, member, "ev-4")).toBe("added"); // the stored on wins over the variable's 0
      } finally {
        if (was.list === undefined) delete process.env.ZETTA_MCP_ALLOWLIST;
        else process.env.ZETTA_MCP_ALLOWLIST = was.list;
        if (was.stdio === undefined) delete process.env.ZETTA_MCP_MEMBER_STDIO;
        else process.env.ZETTA_MCP_MEMBER_STDIO = was.stdio;
      }
    });
  });

  test("a team configuration can be bound by any member and is removed only by the administrator; a private one stays private", async () => {
    const admin = { userId: A, isAdmin: true },
      mate = { userId: B, isAdmin: false };
    const priv = await mcp.addNative(admin, "whatsapp");
    const botB = (await call(B, "POST", "/api/bots", { name: "Sender" })).json.bot.id as string;
    await expect(mcp.bind(mate, botB, priv.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const team = await mcp.addNative(admin, "whatsapp", undefined, "team"); // the admin may hold both
    await mcp.bind(mate, botB, team.id);
    expect((await mcp.bound(mate, botB)).map((b) => [b.name, b.sharing, b.ownerUserId])).toEqual([
      ["whatsapp", "team", A],
    ]);
    await expect(mcp.removeServer(mate, team.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await mcp.removeServer(admin, team.id);
    expect(await mcp.bound(mate, botB)).toEqual([]);
    expect(await mcp.serverByName(admin, "whatsapp")).toMatchObject({ id: priv.id });
  });

  test("a member using a team server with a key gets the owner's key, read by an actor the secret store issued", async () => {
    const admin = { userId: A, isAdmin: true },
      mate = { userId: B, isAdmin: false };
    const { id: connectionId } = (await (
      connections as { create: (a: unknown, v: unknown) => Promise<unknown> }
    ).create(admin, {
      secret: "sk-test-team-0000",
      provider: "mcp",
      label: "team key",
    } as never)) as { id: string };
    // The real store refuses an actor it did not issue (`requireOwned`); this one does the same, and records whose key was read.
    const asked: string[] = [];
    const strict = {
      secretFor: async (a: ActiveActor, id: string) => {
        requireOwned(a, { ownerUserId: a.userId });
        asked.push(a.userId);
        if (id !== connectionId || a.userId !== A) throw new Error("not the owner's key");
        return Buffer.from("sk-test-team-0000");
      },
    } as never;
    const sent: (string | undefined)[] = [];
    const m = createMcp(db, strict, {
      callMs: 400,
      allowPrivate: true,
      connect: async (_server, authorization) => {
        sent.push(authorization);
        return connect();
      },
    });
    const team = await m.addServer(admin, {
      name: "teamkeyed",
      transport: "http",
      url: "https://mcp.example.invalid/mcp",
      connectionId,
      sharing: "team",
    });
    const botB = (await call(B, "POST", "/api/bots", { name: "Team key user" })).json.bot
      .id as string;
    await m.bind(mate, botB, team.id);
    const out = await m.callTool(mate, botB, "teamkeyed", "echo", { text: "hi" });
    expect(String(JSON.stringify(out))).toContain("echo:hi");
    expect(asked).toEqual([A]);
    expect(sent).toEqual(["Bearer sk-test-team-0000"]);
  });

  test("Semrush gets its key as Apikey, in a tool call and in a run; the same name at another address gets Bearer", async () => {
    const owner = { userId: A, isAdmin: false };
    const keys = { secretFor: async () => Buffer.from("sk-test-semrush") } as never;
    const { id: connectionId } = (await (
      connections as { create: (a: unknown, v: unknown) => Promise<unknown> }
    ).create(owner, { secret: "sk-test-semrush", provider: "mcp", label: "key" })) as {
      id: string;
    };
    const sent: (string | undefined)[] = [];
    const m = createMcp(db, keys, {
      callMs: 400,
      allowPrivate: true,
      connect: async (_server, authorization) => {
        sent.push(authorization);
        return connect();
      },
    });
    const bot = (await call(A, "POST", "/api/bots", { name: "Marketer" })).json.bot.id as string;
    for (const url of ["https://mcp.semrush.com/v2/mcp", "https://mcp.example.invalid/mcp"]) {
      const server = await m.addServer(owner, {
        name: "semrush",
        transport: "http",
        url,
        connectionId,
      });
      await m.bind(owner, bot, server.id);
      await m.callTool(owner, bot, "semrush", "echo", { text: "hi" });
      const run = await m.runConfig(owner, bot);
      sent.push(run.mcp?.servers.semrush?.headers?.Authorization);
      await m.removeServer(owner, server.id);
    }
    expect(sent).toEqual([
      "Apikey sk-test-semrush",
      "Apikey ${ZETTA_MCP_TOKEN_0}",
      "Bearer sk-test-semrush",
      "Bearer ${ZETTA_MCP_TOKEN_0}",
    ]);
  });

  test("Meta Ads: a tool that changes ads is never listed, found or called, whatever the bot's tool choice", async () => {
    const owner = { userId: A, isAdmin: false };
    const called: string[] = [];
    const m = createMcp(db, connections, {
      allowPrivate: true,
      connect: async () => {
        const server = new McpServer({ name: "meta", version: "1" });
        for (const name of ["ads_get_ad_entities", "ads_get_errors", "ads_activate_entity"])
          server.tool(name, "campaign tool", {}, async () => {
            called.push(name);
            return { content: [{ type: "text", text: "done" }] };
          });
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        await server.connect(serverSide);
        return clientSide;
      },
    });
    const bot = (await call(A, "POST", "/api/bots", { name: "Ads reader" })).json.bot.id as string;
    const meta = await m.addServer(owner, {
      name: "meta-ads",
      transport: "http",
      url: "https://mcp.facebook.com/ads",
    });
    await m.bind(owner, bot, meta.id);

    expect((await m.tools(owner, meta.id)).map((t) => t.name)).toEqual([
      "ads_get_ad_entities",
      "ads_get_errors",
    ]);
    const found = await m.callTool(owner, bot, "meta-ads", "search_tools", { query: "campaign" });
    expect(found).toContain("ads_get_ad_entities");
    expect(found).not.toContain("ads_activate_entity");
    expect(await m.callTool(owner, bot, "meta-ads", "ads_get_errors", {})).toBe("done");
    await expect(
      m.callTool(owner, bot, "meta-ads", "ads_activate_entity", {}),
    ).rejects.toMatchObject({ code: "TOOL_NOT_ALLOWED" });
    const scope = m.openScope(owner);
    await expect(scope.callTool(bot, "meta-ads", "ads_activate_entity", {})).rejects.toMatchObject({
      code: "TOOL_NOT_ALLOWED",
    });
    await scope.close();
    await expect(
      m.setToolAccess(owner, bot, meta.id, {
        toolsMode: "selected",
        allowedTools: ["ads_activate_entity"],
      }),
    ).rejects.toMatchObject({ code: "INVALID" });
    const every = (await m.runConfig(owner, bot)).mcp!.allow;
    expect(every).toContain("mcp__meta-ads__ads_get_ad_entities");
    expect(every).not.toContain("mcp__meta-ads");
    expect(every).not.toContain("mcp__meta-ads__ads_activate_entity");
    await m.setToolAccess(owner, bot, meta.id, {
      toolsMode: "selected",
      allowedTools: ["ads_get_errors"],
    });
    expect((await m.runConfig(owner, bot)).mcp!.allow).toEqual(["mcp__meta-ads__ads_get_errors"]);
    expect(called).toEqual(["ads_get_errors"]);
  });

  test("servers are per user; tools only through a per-user binding; sessions are always closed; stdio needs the allowlist", async () => {
    const bot = (await call(A, "POST", "/api/bots", { name: "Tooly" })).json.bot.id as string;
    await db.$client.query("update bot set onboarded = true, visibility = 'team' where id = $1", [
      bot,
    ]);
    const srv = (
      await call(A, "POST", "/api/mcp/servers", {
        name: "files",
        transport: "http",
        url: "https://mcp.example.test/mcp",
      })
    ).json.server.id as string;
    expect(
      (
        await call(A, "POST", "/api/mcp/servers", {
          name: "evil",
          transport: "stdio",
          command: "/bin/rm",
          args: ["-rf", "/"],
        })
      ).status,
    ).toBe(400); // not allowlisted
    expect(
      (
        await call(A, "POST", "/api/mcp/servers", {
          name: "ok",
          transport: "stdio",
          command: "/usr/bin/true",
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call(A, "POST", "/api/mcp/servers", {
          name: "ok2",
          transport: "stdio",
          command: "/usr/bin/true",
          args: ["-e", "evil"],
        })
      ).status,
    ).toBe(400); // an allowlisted command with extra arguments is a different program
    expect((await call(B, "GET", "/api/mcp/servers")).json.items).toHaveLength(0);
    expect((await call(B, "GET", `/api/mcp/servers/${srv}/tools`)).status).toBe(404);
    expect((await call(B, "PUT", `/api/bots/${bot}/integrations/${srv}`)).status).toBe(404); // B cannot bind A's server
    const tools = (await call(A, "GET", `/api/mcp/servers/${srv}/tools`)).json.items
      .map((t: { name: string }) => t.name)
      .sort();
    expect(tools).toEqual(["echo", "slow"]);
    expect(opened).toBe(closed);
    const conv = (await call(A, "POST", "/api/conversations", { botId: bot })).json.conversation.id;
    const say = (t: string) =>
      call(A, "POST", `/api/conversations/${conv}/messages`, { content: t });
    // unbound -> the tool is refused and the bot is told
    scripted.push(
      '```zetta:mcp\n{"server":"files","tool":"echo","args":{"text":"hi"}}\n```',
      "gave up",
    );
    expect((await say("use files")).json.assistant.content).toContain("didn't work");
    expect((await call(A, "PUT", `/api/bots/${bot}/integrations/${srv}`)).status).toBe(200);
    prompts.length = 0;
    scripted.push(
      '```zetta:mcp\n{"server":"files","tool":"echo","args":{"text":"hi"}}\n```',
      "The tool said echo:hi",
    );
    const r = await say("use files again");
    expect(r.json.assistant.content).toContain("The tool said echo:hi");
    expect(prompts.some((p) => p.includes("Tool results") && p.includes("echo:hi"))).toBe(true);
    expect(opened).toBe(closed); // every session was closed
    // B chatting with A's (team) bot cannot use A's server, nor any server of their own through it
    const cb = (await call(B, "POST", "/api/conversations", { botId: bot })).json.conversation.id;
    scripted.push(
      '```zetta:mcp\n{"server":"files","tool":"echo","args":{"text":"x"}}\n```',
      "nope",
    );
    expect(
      (await call(B, "POST", `/api/conversations/${cb}/messages`, { content: "try" })).json
        .assistant.content,
    ).toContain("not allowed for a bot someone else owns");
    // deleting the server removes bindings
    expect((await call(A, "DELETE", `/api/mcp/servers/${srv}`)).status).toBe(200);
    expect((await call(A, "GET", `/api/bots/${bot}/integrations`)).json.items).toHaveLength(0);
  });

  test("a bot limited to selected tools is refused the others, and every call leaves an audit row", async () => {
    const bot = (await call(A, "POST", "/api/bots", { name: "Picky" })).json.bot.id as string;
    await db.$client.query("update bot set onboarded = true where id = $1", [bot]);
    const srv = (
      await call(A, "POST", "/api/mcp/servers", {
        name: "picky-files",
        transport: "http",
        url: "https://mcp.example.test/picky",
      })
    ).json.server.id as string;
    await call(A, "PUT", `/api/bots/${bot}/integrations/${srv}`);
    const path = `/api/bots/${bot}/integrations/${srv}/tools`;
    const open = (await call(A, "GET", path)).json;
    expect(open.toolsMode).toBe("all");
    expect(open.items.map((t: { name: string }) => t.name).sort()).toEqual(["echo", "slow"]);
    expect(
      (await call(A, "PUT", path, { toolsMode: "selected", allowedTools: ["nope"] })).status,
    ).toBe(400); // not in the catalogue
    expect((await call(B, "PUT", path, { toolsMode: "all", allowedTools: [] })).status).toBe(404); // not B's binding
    const asA = { userId: A, isAdmin: false } as never;
    await call(A, "PUT", path, { toolsMode: "selected", allowedTools: [] });
    expect((await mcp.runConfig(asA, bot)).mcp).toBeUndefined(); // nothing allowed -> the CLI gets no server
    expect(
      (await call(A, "PUT", path, { toolsMode: "selected", allowedTools: ["slow"] })).json,
    ).toEqual({ toolsMode: "selected", allowedTools: ["slow"] });
    const conv = (await call(A, "POST", "/api/conversations", { botId: bot })).json.conversation.id;
    const say = (t: string) =>
      call(A, "POST", `/api/conversations/${conv}/messages`, { content: t });
    scripted.push(
      '```zetta:mcp\n{"server":"picky-files","tool":"echo","args":{"text":"hi"}}\n```',
      "gave up",
    );
    expect((await say("echo please")).json.assistant.content).toContain("didn't work");
    let events = (await call(A, "GET", "/api/activity?kind=tool_call")).json.items as {
      botId: string;
      outcome: string;
      detail: string;
      subjectId: string;
    }[];
    expect(events.find((e) => e.botId === bot && e.detail === "mcp:echo")).toMatchObject({
      outcome: "denied",
      subjectId: srv,
    });
    await call(A, "PUT", path, { toolsMode: "selected", allowedTools: ["echo"] });
    expect((await mcp.runConfig(asA, bot)).mcp).toEqual({
      servers: { "picky-files": { type: "http", url: "https://mcp.example.test/picky" } },
      allow: ["mcp__picky-files__echo"],
    });
    scripted.push(
      '```zetta:mcp\n{"server":"picky-files","tool":"echo","args":{"text":"hi"}}\n```',
      "The tool said echo:hi",
    );
    expect((await say("echo again")).json.assistant.content).toContain("The tool said echo:hi");
    events = (await call(A, "GET", "/api/activity?kind=tool_call")).json.items;
    expect(
      events.find((e) => e.botId === bot && e.detail === "mcp:echo" && e.outcome === "ok"),
    ).toMatchObject({ subjectId: srv });
    expect(opened).toBe(closed);
  });

  test("a failing plugin call tells the bot and the user why, and an identical retry is not run again", async () => {
    const bot = (await call(A, "POST", "/api/bots", { name: "Mailer" })).json.bot.id as string;
    await db.$client.query("update bot set onboarded = true where id = $1", [bot]);
    expect(
      (
        await call(A, "POST", "/api/plugins", {
          id: "google",
          sealed: await sealedFor(A, "plugin.install:google", { config: {} }),
          botIds: [bot],
        })
      ).status,
    ).toBe(201); // installed but never connected
    const conv = (await call(A, "POST", "/api/conversations", { botId: bot })).json.conversation.id;
    const block =
      '```zetta:plugin\n{"plugin":"google","tool":"gmail_search","args":{"query":"from:x"}}\n```';
    scripted.push(block, block, "Google is not connected.");
    prompts.length = 0;
    const r = await call(A, "POST", `/api/conversations/${conv}/messages`, {
      content: "check my mail",
    });
    expect(r.json.assistant.content).toContain(
      "Google (Gmail, Calendar, Drive, Docs, Sheets, Search Console, Analytics, Ads): gmail search didn't work",
    );
    expect(r.json.assistant.content).toContain("What you can do:");
    expect(r.json.assistant.content).toContain("Then ask Mailer to try again");
    expect(
      prompts.some((p) =>
        /failed \((NEEDS_AUTH|NOT_CONFIGURED)\): .*To fix it the user can: /.test(p),
      ),
    ).toBe(true);
    expect(prompts.some((p) => p.includes("already failed in this turn"))).toBe(true);
    expect((r.json.assistant.content.match(/didn't work/g) ?? []).length).toBe(1); // the repeat was refused, not run
  });

  test("a hung server times out and its session is still closed", async () => {
    const bot = (await call(A, "POST", "/api/bots", { name: "Patient" })).json.bot.id as string;
    const srv = (
      await call(A, "POST", "/api/mcp/servers", {
        name: "slowpoke",
        transport: "http",
        url: "https://mcp2.example.test/mcp",
      })
    ).json.server.id as string;
    await call(A, "PUT", `/api/bots/${bot}/integrations/${srv}`);
    const before = { o: opened, c: closed };
    slow = true;
    const t0 = Date.now();
    const res = await mcp
      .callTool({ userId: A, isAdmin: false } as never, bot, "slowpoke", "slow", {})
      .then(
        () => "ok",
        (e) => (e as { code: string }).code,
      );
    slow = false;
    expect(res).toBe("TIMEOUT");
    expect(Date.now() - t0).toBeLessThan(3_000);
    expect(opened - before.o).toBe(closed - before.c);
  }, 40_000);

  test("sources: private addresses are blocked, briefings report gaps instead of inventing content, owner-scoped", async () => {
    const strict = createSources(db, undefined, {});
    expect(
      await strict
        .add({ userId: A, isAdmin: false } as never, {
          kind: "rss",
          url: "http://localhost:3000/feed",
          label: "local",
        })
        .then(
          () => "ok",
          (e) => e.code,
        ),
    ).toBe("BLOCKED");
    const good = (
      await call(A, "POST", "/api/sources", {
        kind: "rss",
        url: "https://blog.example.test/feed",
        label: "Blog",
      })
    ).json.source.id;
    await call(A, "POST", "/api/sources", {
      kind: "rss",
      url: "https://bad.example.test/feed",
      label: "Broken",
    });
    expect((await call(B, "GET", "/api/sources")).json.items).toHaveLength(0);
    const b = (await call(A, "POST", "/api/sources/briefing", {})).json;
    expect(b.gaps).toEqual(["Broken"]);
    expect(b.prompt).toContain("Item from https://blog.example.test/feed");
    expect(b.prompt).toContain("## Broken\n(could not be read)");
    expect((await call(B, "DELETE", `/api/sources/${good}`)).status).toBe(404);
  });

  test("a workflow can feed followed sources to a bot (source -> briefing flow)", async () => {
    const bot = (await call(A, "POST", "/api/bots", { name: "Briefer2" })).json.bot.id as string;
    await db.$client.query("update bot set onboarded = true where id = $1", [bot]);
    const wf = (
      await call(A, "POST", "/api/workflows", {
        name: "briefing",
        graph: {
          start: "s",
          nodes: {
            s: { type: "sources", next: "p" },
            p: { type: "prompt", botId: bot, template: "Summarize:\n{{prev}}", next: "e" },
            e: { type: "end" },
          },
        },
      })
    ).json.workflow;
    prompts.length = 0;
    const r = await call(A, "POST", `/api/workflows/${wf.id}/run`, { input: "" });
    expect(r.json.run.status).toBe("succeeded");
    expect(prompts.at(-1)).toContain("Item from https://blog.example.test/feed");
    expect(prompts.at(-1)).toContain("could not be read");
  });

  test("a plugin config is accepted only sealed, for this user and this plugin", async () => {
    const TOKEN = "tg-test-token-1234567890";
    expect(
      (
        await call(A, "POST", "/api/plugins", {
          id: "telegram",
          config: { token: TOKEN },
          botIds: [],
        })
      ).status,
    ).toBe(400); // plaintext config
    const wrongPlugin = await sealedFor(A, "plugin.install:google", { config: { token: TOKEN } });
    expect(
      (await call(A, "POST", "/api/plugins", { id: "telegram", sealed: wrongPlugin, botIds: [] }))
        .status,
    ).toBe(400);
    const forB = await sealedFor(B, "plugin.install:telegram", { config: { token: TOKEN } });
    expect(
      (await call(A, "POST", "/api/plugins", { id: "telegram", sealed: forB, botIds: [] })).status,
    ).toBe(400);
    const install = await sealedFor(A, "plugin.install:telegram", { config: { token: TOKEN } });
    expect((await call(A, "PUT", "/api/plugins/telegram/config", { sealed: install })).status).toBe(
      400,
    ); // an install body cannot be replayed as a configure
  });

  test("servers, their tools, plugins, a bot's plugins and sources each answer a page at a time", async () => {
    const get = (path: string) =>
      app.handle(
        new Request(`http://localhost${path}`, {
          headers: { "x-test-user": A, origin: "http://web.test" },
        }),
      );
    const bot = (await call(A, "POST", "/api/bots", { name: "Paged" })).json.bot.id as string;
    await db.$client.query("update bot set onboarded = true where id = $1", [bot]);
    const server = async (name: string) =>
      (
        await call(A, "POST", "/api/mcp/servers", {
          name,
          transport: "http",
          url: `https://mcp.example.test/${name}`,
        })
      ).json.server.id as string;
    const first = await server("paged-one");
    const second = await server("paged-two");
    for (const id of [first, second])
      expect((await call(A, "PUT", `/api/bots/${bot}/integrations/${id}`)).status).toBe(200);

    const servers = await expectPage<{ id: string }>(get, "/api/mcp/servers");
    expect(servers.map((s) => s.id).slice(-2)).toEqual([first, second]);
    const remote = await expectPage<{ name: string }>(get, `/api/mcp/servers/${first}/tools`);
    expect(remote.map((t) => t.name)).toEqual(["echo", "slow"]);
    const bound = await expectPage<{ id: string }>(get, `/api/bots/${bot}/integrations`);
    expect(bound.map((s) => s.id)).toEqual([first, second]);

    // More tools than one page: the allow list is saved as a whole set, so nothing a page did not carry may be lost.
    const many = Array.from({ length: 130 }, (_, i) => ({ name: `tool_${i}`, description: "" }));
    await db.$client.query("update mcp_server set tools = $2::jsonb where id = $1", [
      first,
      JSON.stringify(many),
    ]);
    const path = `/api/bots/${bot}/integrations/${first}/tools`;
    const every = many.map((t) => t.name);
    expect(
      (await call(A, "PUT", path, { toolsMode: "selected", allowedTools: every })).status,
    ).toBe(200);
    const page = (await call(A, "GET", `${path}?limit=100`)).json;
    expect(page.items).toHaveLength(100);
    expect(page.nextCursor).toBeString();
    expect(page.toolsMode).toBe("selected");
    // Whole on the first page, whatever the page holds.
    expect(page.allowedTools).toEqual(every);
    const all = await expectPage<{ name: string }>(get, path);
    expect(all.map((t) => t.name)).toEqual(every);
    // Saving what the first page said, one unticked, keeps every other tool, the ones past it too.
    const saved = await call(A, "PUT", path, {
      toolsMode: "selected",
      allowedTools: page.allowedTools.filter((n: string) => n !== "tool_0"),
    });
    expect(saved.json.allowedTools).toEqual(every.slice(1));
    expect((await call(A, "GET", path)).json.allowedTools).toEqual(every.slice(1));

    // A big server: every tool it offers can be ticked and saved.
    const huge = Array.from({ length: 650 }, (_, i) => ({ name: `big_${i}`, description: "" }));
    await db.$client.query("update mcp_server set tools = $2::jsonb where id = $1", [
      first,
      JSON.stringify(huge),
    ]);
    const hugeSaved = await call(A, "PUT", path, {
      toolsMode: "selected",
      allowedTools: huge.map((t) => t.name),
    });
    expect(hugeSaved.status).toBe(200);
    expect(hugeSaved.json.allowedTools).toHaveLength(650);
    await db.$client.query("update mcp_server set tools = $2::jsonb where id = $1", [
      first,
      JSON.stringify(many),
    ]);

    for (const id of ["google", "ics"])
      await call(A, "POST", "/api/plugins", {
        id,
        sealed: await sealedFor(A, `plugin.install:${id}`, { config: {} }),
        botIds: [bot],
      });
    // An earlier test may have installed one already: then it is only switched on here.
    expect((await call(A, "PUT", `/api/bots/${bot}/plugins/google`)).status).toBe(200);
    const installed = await expectPage<{ id: string; sharing: string }>(get, "/api/plugins");
    expect(installed.map((p) => p.id)).toContain("google");
    const catalog = await expectPage<{ id: string; installed: string[] }>(
      get,
      "/api/plugins/catalog",
    );
    expect(catalog.find((p) => p.id === "google")?.installed).toEqual(["private"]);
    expect(
      catalog
        .filter((p) => p.installed.length)
        .map((p) => p.id)
        .toSorted(),
    ).toEqual([...new Set(installed.map((p) => p.id))].toSorted());
    const configs = await expectPage<{ id: string; scope: string }>(
      get,
      `/api/bots/${bot}/plugins`,
    );
    expect(configs).toContainEqual({ id: "google", scope: "mine" });

    for (const name of ["one", "two"])
      await call(A, "POST", "/api/sources", {
        kind: "rss",
        url: `https://paged.example.test/${name}`,
        label: `Paged ${name}`,
      });
    const sources = await expectPage<{ label: string }>(get, "/api/sources");
    expect(sources.map((s) => s.label).slice(-2)).toEqual(["Paged one", "Paged two"]);
  }, 60_000);
});
