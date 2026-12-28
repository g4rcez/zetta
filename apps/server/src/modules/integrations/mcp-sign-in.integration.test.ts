import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { uuidv7 } from "@zetta/core/uuid";
import { createDb, tenant } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { membership } from "@zetta/db/schema/identity";
import { workspace, workspaceMember } from "@zetta/db/schema/workspaces";

import { createApp } from "../../app";
import { cleanupTestUsers, dropTestWorkspaces } from "../../test-support/db-cleanup";
import { sealedFor } from "../../test-support/sealed";
import { createConnectionsService } from "../connections/service";
import { createConnectionStore } from "../connections/store";
import { createIdentityAccess, issueBackgroundActor } from "../identity/access";
import { createWorkspaceLookup } from "../workspaces/lookup";
import { createMcp, type McpConnect } from "./mcp";
import { fakeSignInPlugin, fakeVendor, ISSUER, MCP_URL } from "./plugins/mcp-oauth-vendor";
import { unregisterPlugin } from "./plugins/registry";
import { createSources } from "./sources";

/**
 * Sign-in to an MCP server through the real routes, the sealed store and the wall between workspaces: unrelated organizations share this
 * server, and one person may be in several of them with a different vendor account in each.
 */
const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url?.endsWith("/zetta_test") ? describe : describe.skip; // initializes a key check: only ever against the dedicated test database
const KEY = Buffer.alloc(32, 7).toString("base64");
const PLUGIN = "signin-tenant";
const tag = uuidv7().slice(-8);
/** In both workspaces, Acme first. */
const BOTH = `mso-both-${tag}`;
/** Administrators of Globex. */
const BOSS = `mso-boss-${tag}`;
const SECOND = `mso-second-${tag}`;
/** Only in Acme. */
const OUTSIDER = `mso-out-${tag}`;
const PEOPLE = [BOTH, BOSS, SECOND, OUTSIDER];
const ACME = uuidv7();
const GLOBEX = uuidv7();

suite("MCP sign-in across workspaces", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const lookup = createWorkspaceLookup(db);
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
  const realFetch = globalThis.fetch;
  const saved = process.env.ZETTA_OAUTH_REDIRECT_BASE;
  let vendor = fakeVendor();
  let mcp: ReturnType<typeof createMcp>;
  let connections: ReturnType<typeof createConnectionsService>;
  let app: ReturnType<typeof createApp>;
  /** What the MCP server was sent as its authorization, one entry a session. */
  const sent: (string | undefined)[] = [];
  let answer401 = false;
  const connect: McpConnect = async (_server, authorization) => {
    sent.push(authorization);
    if (answer401)
      return new StreamableHTTPClientTransport(new URL(MCP_URL), {
        fetch: async () => new Response("secret-detail", { status: 401 }),
      });
    const server = new McpServer({ name: "fake", version: "1" });
    server.tool("ping", "answers", {}, async () => ({ content: [{ type: "text", text: "pong" }] }));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    return clientSide;
  };
  const call = async (
    who: string,
    where: string | undefined,
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const r = await app.handle(
      new Request(`http://api.test${path}`, {
        method,
        headers: {
          "x-test-user": who,
          origin: "http://web.test",
          "content-type": "application/json",
          ...(where ? { "x-zetta-workspace": where } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return {
      status: r.status,
      location: r.headers.get("location"),
      json: (await r.json().catch(() => ({}))) as any,
    };
  };
  const install = async (who: string, where: string, scope = "mine") =>
    call(who, where, "POST", `/api/plugins?scope=${scope}`, {
      id: PLUGIN,
      sealed: await sealedFor(who, `plugin.install:${PLUGIN}`, { config: {} }),
    });
  const startAt = async (who: string, where: string, scope = "mine") =>
    (await call(who, where, "POST", `/api/plugins/${PLUGIN}/connect?scope=${scope}`, {})).json
      .authorizeUrl as string;
  /** The browser comes back from the vendor: a navigation, so no header says which workspace. */
  const comeBack = (who: string, query: URLSearchParams) =>
    call(who, undefined, "GET", `/api/plugins/${PLUGIN}/callback?${query}`);
  const signIn = async (who: string, where: string, scope = "mine") =>
    comeBack(who, vendor.approve(await startAt(who, where, scope)));
  const state = async (who: string, where: string, scope = "mine") =>
    (await call(who, where, "POST", `/api/plugins/${PLUGIN}/test?scope=${scope}`)).json.status
      ?.state as string | undefined;
  /** Runs as this person in this workspace, the way a turn does. */
  const as = <T>(
    who: string,
    where: string,
    work: (a: NonNullable<Awaited<ReturnType<typeof issueBackgroundActor>>>) => Promise<T>,
  ) => tenant.run(where, async () => work((await issueBackgroundActor(lookup, who))!));
  const newBot = async (owner: string, where: string) =>
    tenant.run(where, async () => {
      const [row] = await db
        .insert(bot)
        .values({
          ownerUserId: owner,
          kind: "specialist",
          visibility: "team",
          name: "Shipper",
          slug: `shipper-${uuidv7().slice(-12)}`,
        })
        .returning({ id: bot.id });
      return row!.id;
    });
  /** The token a Claude Code run of this person's bot gets, or undefined when the server is left out. */
  const runToken = (who: string, where: string, botId: string) =>
    as(who, where, async (a) => (await mcp.runConfig(a, botId)).env.ZETTA_MCP_TOKEN_0);

  beforeAll(async () => {
    process.env.ZETTA_OAUTH_REDIRECT_BASE = "https://zetta.example.invalid";
    fakeSignInPlugin(PLUGIN);
    const store = await createConnectionStore(db, {
      configuration: { key: KEY, keyId: "v1" },
      allowedProviders: ["plugin"],
      initializeEmpty: true,
    });
    connections = createConnectionsService(db, store);
    mcp = createMcp(db, connections, { connect });
    app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      integrations: { access, mcp, sources: createSources(db) },
      webOrigin: "http://web.test",
      desktopOrigins: [],
    });
    const now = new Date();
    await db.insert(user).values(
      PEOPLE.map((id) => ({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await db.insert(membership).values(
      PEOPLE.map((userId) => ({
        userId,
        status: "active" as const,
        joinedAt: now,
        updatedAt: now,
      })),
    );
    await db.insert(workspace).values([
      { id: ACME, slug: `acme-${tag}`, name: "Acme" },
      { id: GLOBEX, slug: `globex-${tag}`, name: "Globex" },
    ]);
    const later = new Date(now.getTime() + 1000);
    await db.insert(workspaceMember).values([
      { workspaceId: ACME, userId: BOTH, role: "member", status: "active", joinedAt: now },
      { workspaceId: ACME, userId: OUTSIDER, role: "member", status: "active", joinedAt: now },
      { workspaceId: GLOBEX, userId: BOTH, role: "member", status: "active", joinedAt: later },
      { workspaceId: GLOBEX, userId: BOSS, role: "owner", status: "active", joinedAt: now },
      { workspaceId: GLOBEX, userId: SECOND, role: "admin", status: "active", joinedAt: now },
    ]);
  });
  afterAll(async () => {
    if (saved === undefined) delete process.env.ZETTA_OAUTH_REDIRECT_BASE;
    else process.env.ZETTA_OAUTH_REDIRECT_BASE = saved;
    unregisterPlugin(PLUGIN);
    await dropTestWorkspaces(db, [ACME, GLOBEX]);
    await cleanupTestUsers(db, PEOPLE);
    globalThis.fetch = realFetch;
  });
  beforeEach(() => {
    vendor = fakeVendor();
    // Only the vendor's two addresses are faked.
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
      /^https:\/\/(1\.1\.1\.1|8\.8\.8\.8)\//.test(
        input instanceof Request ? input.url : String(input),
      )
        ? vendor.fetch(input, init)
        : realFetch(input, init)) as typeof fetch;
    sent.length = 0;
    answer401 = false;
  });

  test("a sign-in started in a person's second workspace ends there, and the first one gets nothing", async () => {
    expect((await install(BOTH, ACME)).status).toBe(201);
    expect((await install(BOTH, GLOBEX)).status).toBe(201);
    expect(await state(BOTH, GLOBEX)).toBe("needs-auth");
    const back = await signIn(BOTH, GLOBEX);
    expect(back.status).toBe(303);
    expect(back.location).toBe(
      `http://web.test/plugins/${PLUGIN}?plugin=${PLUGIN}&status=ok&w=${GLOBEX}`,
    );
    expect(await state(BOTH, GLOBEX)).toBe("connected");
    expect(await state(BOTH, ACME)).toBe("needs-auth");
    expect(sent).toEqual(["Bearer at-1"]); // Acme's check sent nothing at all
  });

  test("each workspace uses its own account, also when both tokens end at the same moment", async () => {
    const acmeBot = await newBot(BOTH, ACME);
    const globexBot = await newBot(BOTH, GLOBEX);
    vendor.expiresIn = 1;
    await signIn(BOTH, ACME); // at-1
    await signIn(BOTH, GLOBEX); // at-2
    vendor.expiresIn = 3600;
    await as(BOTH, ACME, (a) => mcp.plugins.setBinding(a, acmeBot, PLUGIN, true));
    await as(BOTH, GLOBEX, (a) => mcp.plugins.setBinding(a, globexBot, PLUGIN, true));
    // Which refresh token was exchanged for which new pair.
    const [acme, globex] = await Promise.all([
      runToken(BOTH, ACME, acmeBot),
      runToken(BOTH, GLOBEX, globexBot),
    ]);
    expect(new Set([acme, globex])).toEqual(new Set(["at-3", "at-4"]));
    expect(vendor.refreshes).toBe(2);
    expect(await runToken(BOTH, ACME, acmeBot)).toBe(acme);
    expect(await runToken(BOTH, GLOBEX, globexBot)).toBe(globex);
    // Ending one leaves the other.
    await call(BOTH, ACME, "POST", `/api/plugins/${PLUGIN}/disconnect`, {});
    expect(vendor.revoked.at(-1)).toBe(acme!.replace("at", "rt"));
    expect(await runToken(BOTH, ACME, acmeBot)).toBeUndefined();
    expect(await runToken(BOTH, GLOBEX, globexBot)).toBe(globex);
  });

  test("a person who is not in the workspace a sign-in names finishes nothing there", async () => {
    await call(BOTH, GLOBEX, "POST", `/api/plugins/${PLUGIN}/disconnect`, {});
    const back = vendor.approve(await startAt(BOTH, GLOBEX));
    // Waiting for the person is not a fault: no detail beside the state.
    const waiting = await call(BOTH, GLOBEX, "POST", `/api/plugins/${PLUGIN}/test`);
    expect(waiting.json.status).toEqual({ state: "needs-auth" });
    const out = await comeBack(OUTSIDER, back);
    expect(out.location).toContain("status=error&reason=NOT_FOUND");
    // Same person, the workspace in the state changed by hand: it is no longer the state that was made.
    const forged = new URLSearchParams(back);
    forged.set("state", back.get("state")!.replace(GLOBEX, ACME));
    expect((await comeBack(BOTH, forged)).location).toContain("reason=INVALID_STATE");
    expect((await comeBack(BOTH, back)).location).toContain("status=ok");
  });

  test("ten tool calls together with an expired token: one refresh, and all of them work", async () => {
    const botId = await newBot(BOTH, GLOBEX);
    await as(BOTH, GLOBEX, (a) => mcp.plugins.setBinding(a, botId, PLUGIN, true));
    vendor.expiresIn = 1;
    await signIn(BOTH, GLOBEX);
    vendor.expiresIn = 3600;
    const out = await as(BOTH, GLOBEX, (a) =>
      Promise.all(Array.from({ length: 10 }, () => mcp.callTool(a, botId, PLUGIN, "ping", {}))),
    );
    expect(out).toEqual(Array.from({ length: 10 }, () => "pong"));
    expect(vendor.refreshes).toBe(1);
    expect(new Set(sent)).toEqual(new Set(["Bearer at-2"]));
  });

  test("a team sign-in: members use it, only administrators change it, and a second administrator can", async () => {
    expect((await install(BOTH, GLOBEX, "team")).status).toBe(403);
    expect((await install(BOSS, GLOBEX, "team")).status).toBe(201);
    vendor.expiresIn = 1;
    expect((await signIn(BOSS, GLOBEX, "team")).location).toContain("status=ok");
    vendor.expiresIn = 3600;
    // A member's bot uses the team's sign-in, and their call refreshes it for everyone.
    const botId = await newBot(SECOND, GLOBEX);
    await as(SECOND, GLOBEX, (a) => mcp.plugins.setBinding(a, botId, PLUGIN, true, "team"));
    expect(await as(SECOND, GLOBEX, (a) => mcp.callTool(a, botId, PLUGIN, "ping", {}))).toBe(
      "pong",
    );
    expect(sent.at(-1)).toBe("Bearer at-2");
    expect(await state(BOSS, GLOBEX, "team")).toBe("connected");
    expect(vendor.refreshes).toBe(1);
    const path = `/api/plugins/${PLUGIN}`;
    expect((await call(BOTH, GLOBEX, "POST", `${path}/disconnect?scope=team`, {})).status).toBe(
      403,
    );
    // Another administrator than the one who installed it.
    expect((await signIn(SECOND, GLOBEX, "team")).location).toContain("status=ok");
    expect(vendor.revoked).toEqual(["rt-2"]);
    expect((await call(SECOND, GLOBEX, "POST", `${path}/disconnect?scope=team`, {})).status).toBe(
      200,
    );
    expect(vendor.revoked).toEqual(["rt-2", "rt-3"]);
    expect(await state(BOSS, GLOBEX, "team")).toBe("needs-auth");
    // The other organization has no team configuration of it.
    expect(await state(OUTSIDER, ACME, "team")).toBeUndefined();
  });

  test("a sign-in the vendor ended is reported as one, and a server without one is not handed to a run", async () => {
    const botId = await newBot(BOTH, GLOBEX);
    await as(BOTH, GLOBEX, (a) => mcp.plugins.setBinding(a, botId, PLUGIN, true));
    await signIn(BOTH, GLOBEX);
    answer401 = true;
    const refused = await call(BOTH, GLOBEX, "POST", `/api/plugins/${PLUGIN}/test`);
    expect(refused.json.status).toEqual({
      state: "needs-auth",
      detail: "Vendor refused the saved sign-in or key.",
    });
    answer401 = false;
    await call(BOTH, GLOBEX, "POST", `/api/plugins/${PLUGIN}/disconnect`, {});
    sent.length = 0;
    await as(BOTH, GLOBEX, async (a) => {
      expect(await mcp.runConfig(a, botId)).toEqual({ env: {} });
      await expect(mcp.callTool(a, botId, PLUGIN, "ping", {})).rejects.toMatchObject({
        code: "NEEDS_AUTH",
      });
    });
    expect(sent).toEqual([]);
  });

  test("a server a person added by hand under the plugin's name keeps working, with its key or without one", async () => {
    const use = async (where: string, url: string, secret?: string) => {
      const botId = await newBot(OUTSIDER, where);
      return as(OUTSIDER, where, async (a) => {
        const saved = secret
          ? await connections.create(a, { provider: "plugin", label: "mine", secret })
          : undefined;
        const server = await mcp.addServer(a, {
          name: PLUGIN,
          transport: "http",
          url,
          ...(saved ? { connectionId: saved.id } : {}),
        });
        await mcp.bind(a, botId, server.id);
        const out = await mcp.callTool(a, botId, PLUGIN, "ping", {});
        const run = await mcp.runConfig(a, botId);
        await mcp.removeServer(a, server.id);
        return {
          out,
          key: run.env.ZETTA_MCP_TOKEN_0,
          servers: Object.keys(run.mcp?.servers ?? {}),
        };
      });
    };
    expect(await use(ACME, MCP_URL, "napi_old")).toEqual({
      out: "pong",
      key: "napi_old",
      servers: [PLUGIN],
    });
    expect(await use(ACME, "https://9.9.9.9/mcp")).toEqual({
      out: "pong",
      key: undefined,
      servers: [PLUGIN],
    });
    expect(sent).toEqual(["Bearer napi_old", undefined]);
  });

  test("the client document needs no session, and says the same whichever workspace asks", async () => {
    const read = async (headers: Record<string, string>, id = PLUGIN) => {
      const r = await app.handle(
        new Request(`http://api.test/api/plugins/${id}/client.json`, { headers }),
      );
      return { status: r.status, text: await r.text() };
    };
    const nobody = await read({});
    expect(nobody.status).toBe(200);
    expect(JSON.parse(nobody.text)).toEqual({
      client_id: `https://zetta.example.invalid/api/plugins/${PLUGIN}/client.json`,
      client_name: "Zetta",
      redirect_uris: [`https://zetta.example.invalid/api/plugins/${PLUGIN}/callback`],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    expect(await read({ "x-test-user": BOTH, "x-zetta-workspace": GLOBEX })).toEqual(nobody);
    expect(await read({ "x-test-user": OUTSIDER, "x-zetta-workspace": ACME })).toEqual(nobody);
    expect((await read({}, "github")).status).toBe(404);
    expect((await read({}, "no-such-plugin")).status).toBe(404);
  });

  test("two workspaces that share the client document keep their sign-ins apart", async () => {
    vendor.metadata = { client_id_metadata_document_supported: true };
    vendor.intercept = (u) =>
      u.pathname === "/register"
        ? Response.json({ error: "invalid_redirect_uri" }, { status: 400 })
        : undefined;
    const acmeBot = await newBot(BOTH, ACME);
    const globexBot = await newBot(BOTH, GLOBEX);
    await as(BOTH, ACME, (a) => mcp.plugins.setBinding(a, acmeBot, PLUGIN, true));
    await as(BOTH, GLOBEX, (a) => mcp.plugins.setBinding(a, globexBot, PLUGIN, true));
    expect((await signIn(BOTH, ACME)).location).toContain(`status=ok&w=${ACME}`);
    expect((await signIn(BOTH, GLOBEX)).location).toContain(`status=ok&w=${GLOBEX}`);
    expect(await runToken(BOTH, ACME, acmeBot)).toBe("at-1");
    expect(await runToken(BOTH, GLOBEX, globexBot)).toBe("at-2");
    await call(BOTH, ACME, "POST", `/api/plugins/${PLUGIN}/disconnect`, {});
    expect(vendor.revoked).toEqual(["rt-1"]);
    expect(await runToken(BOTH, GLOBEX, globexBot)).toBe("at-2");
    await call(BOTH, GLOBEX, "POST", `/api/plugins/${PLUGIN}/disconnect`, {});
  });

  test("removing the plugin ends the sign-in at the vendor", async () => {
    await signIn(BOTH, GLOBEX);
    expect((await call(BOTH, GLOBEX, "DELETE", `/api/plugins/${PLUGIN}`)).status).toBe(200);
    expect(vendor.revoked).toEqual(["rt-1"]);
    expect(vendor.calls.every((c) => c.url.startsWith(ISSUER) || c.url.includes("1.1.1.1"))).toBe(
      true,
    );
  });
});
