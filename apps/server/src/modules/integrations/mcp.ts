import { canSeeBot } from "../chat/bot-visibility";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Database } from "@zetta/db";
import { and, asc, eq, getTableColumns, inArray, ne, or } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";
import { botIntegration, mcpServer } from "@zetta/db/schema/features";
import { assertPublicUrl, ComputerError } from "../computer/service";
import type { ConnectionsService } from "../connections/service";
import { audit, auditToolDetail } from "../features/audit";
import type { McpRun } from "../chat/harness";
import { privateAllowed, type PrivateNetwork } from "../settings/private-network";
import { readSetting, type SettingsReader } from "../settings/service";
import {
  AccessError,
  createMembershipLookup,
  issueBackgroundActor,
  type ActiveActor,
} from "../identity/access";
import { keyset, type PageInput } from "../pagination";
import { authScheme, catalogStdio, onlyToolsOf, toolOffered } from "./plugins/catalog";
import { needsSignIn, readSealed, signInOf, usableToken, writeSealed } from "./plugins/mcp-oauth";
import { getPlugin, PluginError } from "./plugins/registry";
import { toolAllowed } from "./tool-access";
import { resolveAccounts } from "./account-use";
import { createAccountUse, takesAccountUse } from "./account-use-store";
import {
  allowedCount,
  isToolSearch,
  overThreshold,
  searchableServer,
  searchTools,
  TOOL_SEARCH,
} from "./tool-search";
import { configureMail } from "./plugins/mail"; // importing registers the plugin
import { configureWhatsapp, type WahaInstallation } from "./plugins/whatsapp"; // importing registers the plugin
import { configureHomeAssistant } from "./plugins/homeassistant"; // importing registers the plugin
import "./plugins/google"; // importing registers the plugin
import "./plugins/microsoft"; // importing registers the plugin
import "./plugins/slack";
import "./plugins/telegram"; // importing registers the plugin
import "./plugins/reddit"; // importing registers the plugin
import "./plugins/project-stats"; // importing registers the plugin (npm and GitHub statistics)
import "./plugins/x"; // importing registers the plugin (X, formerly Twitter)
import "./plugins/composio"; // importing registers the plugin
import "./plugins/trello"; // importing registers the plugin
import "./plugins/elevenlabs"; // importing registers the plugin
import "./plugins/vercel"; // importing registers the plugin
import { configureFirecrawl } from "./plugins/firecrawl"; // importing registers the plugin
import "./plugins/supabase"; // importing registers the plugin
import "./plugins/obsidian"; // importing registers the plugin (local installs)
import "./plugins/apple"; // importing registers the plugin (local installs on macOS)
import "./plugins/canva"; // importing registers the plugin
import "./plugins/figma"; // importing registers the plugin
import "./plugins/webhook"; // importing registers the plugin (an outgoing webhook: one POST to a public address)
import "./plugins/ytdlp"; // importing registers the plugin (yt-dlp: the computer's own, or a checked copy in Zetta's folder)
import "./plugins/video-transcribe"; // importing registers the plugin (a video link or file to text: captions first, else the server's speech to text)
import "./plugins/ics"; // importing registers the plugin
import "./plugins/apps"; // importing registers the plugin
import "./plugins/br-tax"; // importing registers the plugin (Brazilian income tax, from attached documents)
import "./plugins/mailbox"; // importing registers the plugin (read access to the person's mailboxes)
import "./plugins/botmail"; // importing registers the plugin (a bot's own address answers the people it allowed)
import "../phone/live"; // importing registers the plugin (the two tools an outside caller's phone turn has)
import { configureVault } from "./plugins/vault"; // importing registers 1Password, Bitwarden and OpenBao
import {
  createPlugins,
  NATIVE_URL_PREFIX,
  githubWithoutToken,
  pickBinding,
  type McpCore,
  type Scope,
} from "./plugins/service";

export class McpError extends Error {
  constructor(
    readonly code:
      | "STDIO_NOT_ALLOWED"
      | "BLOCKED_URL"
      | "NOT_BOUND"
      | "USE_GH"
      | "TOOL_NOT_ALLOWED"
      | "TIMEOUT"
      | "FAILED"
      | "INVALID",
  ) {
    super(code);
  }
}
type Server = typeof mcpServer.$inferSelect;
export type McpConnect = (server: Server, authorization?: string) => Promise<Transport>;
const CALL_MS = 20_000,
  MAX_TEXT = 8000,
  RUN_TOKEN_MS = 10 * 60_000;

/** An allowlisted stdio server is a COMPLETE argv chosen by the administrator; users can only pick one, never supply arguments. */
export type StdioEntry = { command: string; args: string[] };
export type McpOptions = {
  callMs?: number;
  /** Private addresses: a fixed answer (tests), or a function asked at every check (the setting `allowPrivateNetwork`). */
  allowPrivate?: PrivateNetwork;
  /** The shared WhatsApp server (the setting `wahaUrl` and its sealed key), read when the WhatsApp plugin makes a call. */
  wahaServer?: WahaInstallation;
  /** The address of the Firecrawl this server runs (the setting `firecrawlUrl`), read when the Firecrawl plugin makes a call. */
  firecrawlUrl?: () => Promise<string>;
  stdioAllowlist?: StdioEntry[];
  connect?: McpConnect;
  /** Lets members, not only the administrator, run local (stdio) servers. Without it the setting `mcpMemberStdio` decides, on every call. */
  memberStdio?: boolean;
  /** Where the settings `mcpMemberStdio`, `mcpAllowlist` and `toolSearchThreshold` are read, on every call (a change in Studio applies at once). */
  settings?: SettingsReader;
};
/** Entries separated by `;`, each a space-separated argv (no shell), e.g. `/usr/bin/npx -y chrome-devtools-mcp@latest --headless`. */
export const parseAllowlist = (raw = ""): StdioEntry[] => parseAllowlistEntries(raw.split(";"));
/** The setting `mcpAllowlist`: one entry per item, each a space-separated argv (no shell). */
export const parseAllowlistEntries = (entries: readonly string[]): StdioEntry[] =>
  entries
    .map((e) => e.trim().split(/\s+/).filter(Boolean))
    .filter((a) => a.length > 0)
    .map(([command, ...args]) => ({ command: command!, args }));

/** Production transports: streamable HTTP (public addresses only) or an administrator-allowlisted local command with a minimal environment. */
const defaultConnect: McpConnect = async (s, authorization) => {
  if (s.transport === "http")
    return new StreamableHTTPClientTransport(new URL(s.url!), {
      requestInit: {
        redirect: "error",
        ...(authorization ? { headers: { Authorization: authorization } } : {}),
      },
    });
  // Neutral working directory: package managers must not pick up the server's own workspace configuration.
  return new StdioClientTransport({
    command: s.command!,
    args: s.args,
    cwd: tmpdir(),
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
    stderr: "ignore",
  });
};

/**
 * MCP integration (RFC-042/043/044). Servers belong to one user and are bound to bots per user. Every operation opens a fresh
 * session, applies a deadline, and always closes it. Local stdio servers run only for commands the administrator allowlisted
 * (the setting `mcpAllowlist`); HTTP servers must be public addresses. Secrets come from the sealed connection store at call time.
 */
export function createMcp(db: Database, connections?: ConnectionsService, opts: McpOptions = {}) {
  // Catalog entries are the only built-in local commands; the administrator may add more with the setting `mcpAllowlist`, read on every
  // call, so a change in Studio applies without a restart. The organization id is passed here when workspaces exist.
  const allowed = async (): Promise<StdioEntry[]> =>
    opts.stdioAllowlist ?? [
      ...catalogStdio(),
      ...parseAllowlistEntries(await readSetting(opts.settings, "mcpAllowlist")),
    ];
  const connect = opts.connect ?? defaultConnect;
  // A local server is a process on the host with the server's OS user (browsers that can reach the host network and files), outside the
  // address policy. Only the administrator who runs the server may use one, unless they open it to members.
  const stdioOk = async (a: ActiveActor) =>
    a.isAdmin ||
    (opts.memberStdio ?? (await readSetting(opts.settings, "mcpMemberStdio")) === "on");
  /** A server the user may change: their own, or the team's when they are the administrator. */
  const owned = async (a: ActiveActor, id: string) => {
    const [s] = await db.select().from(mcpServer).where(eq(mcpServer.id, id));
    if (!s || !(s.sharing === "team" ? a.isAdmin : s.ownerUserId === a.userId))
      throw new AccessError("NOT_FOUND");
    return s;
  };

  /** A server the user may use: their own, or the workspace's team configuration. */
  const visible = async (a: ActiveActor, id: string) => {
    const [s] = await db.select().from(mcpServer).where(eq(mcpServer.id, id));
    if (!s || !(s.sharing === "team" || s.ownerUserId === a.userId))
      throw new AccessError("NOT_FOUND");
    return s;
  };
  const membership = createMembershipLookup(db);
  /**
   * The sealed secret of a server. A team configuration's secret belongs to its owner, whoever calls it, so it is read as the owner:
   * an actor issued for them now (their membership checked), since the secret store refuses an actor it did not issue. Undefined when
   * there is no secret, or the owner is no longer a member: the caller then fails closed. For a server the person signs in to, it is
   * their access token, refreshed when it has less than `minLeftMs` to live; it throws NEEDS_AUTH when they must sign in again.
   */
  const serverSecret = async (
    a: ActiveActor,
    s: Server,
    connectionId: string,
    minLeftMs?: number,
  ) => {
    if (!connections) return undefined;
    const owner =
      s.sharing === "team" && s.ownerUserId !== a.userId
        ? await issueBackgroundActor(membership, s.ownerUserId)
        : a;
    if (!owner) return undefined;
    const d = getPlugin(s.name);
    if (!d || !signInOf(d))
      return connections.secretFor(owner, connectionId).catch(() => undefined);
    const key = d.fields.find((f) => f.secret)?.key;
    // Read from the row each time: a connect or disconnect that just finished has put another connection there.
    const connectionNow = async () =>
      (
        await db
          .select({ id: mcpServer.connectionId })
          .from(mcpServer)
          .where(eq(mcpServer.id, s.id))
      )[0]?.id;
    const token = await usableToken(
      d,
      {
        serverId: s.id,
        url: s.url!,
        async read() {
          const id = await connectionNow();
          const sealed = id
            ? await connections.secretFor(owner, id).catch(() => undefined)
            : undefined;
          if (!sealed) return undefined;
          const config = readSealed(sealed.toString("utf8"), key);
          sealed.fill(0);
          return config;
        },
        async write(next) {
          const id = await connectionNow();
          const revision = id ? await connections.revisionOf(owner, id) : undefined;
          const text = writeSealed(next, key);
          if (!id || revision === undefined || !text) throw new McpError("FAILED");
          await connections.replace(owner, id, revision, text);
        },
      },
      minLeftMs,
    );
    return Buffer.from(token);
  };
  /** A server that needs the person's sign-in and has none: nothing is sent to it. */
  const signedOut = (s: Server) => {
    const d = getPlugin(s.name);
    // A server the person added by hand may carry the plugin's name with another address; that one may need no sign-in.
    return (
      !s.connectionId && d?.mcp?.transport === "http" && Boolean(signInOf(d)) && s.url === d.mcp.url
    );
  };
  /** What a failed session is reported as. A server the person signed in to that answers 401 no longer takes that sign-in. */
  const failure = (s: Server, e: unknown) => {
    if (e instanceof McpError || e instanceof PluginError) return e;
    const d = getPlugin(s.name);
    return d && signInOf(d) && (e as { code?: unknown } | undefined)?.code === 401
      ? needsSignIn(d.name, "refused")
      : new McpError("FAILED");
  };

  /** Checks the server may be used by this person, resolves its credential, and builds a client and transport that are not connected yet. */
  async function prepare(a: ActiveActor, s: Server) {
    if (s.url?.startsWith(NATIVE_URL_PREFIX)) throw new McpError("INVALID"); // in-process plugins have no MCP session
    // A team server was added by the administrator, who chose to let members use it.
    if (s.transport === "stdio" && s.sharing !== "team" && !(await stdioOk(a)))
      throw new McpError("STDIO_NOT_ALLOWED");
    let auth: string | undefined;
    if (signedOut(s)) throw needsSignIn(getPlugin(s.name)!.name);
    if (s.connectionId) {
      // Fails closed: a revoked/missing connection means the call does not happen, and no other credential is tried.
      const secret = await serverSecret(a, s, s.connectionId);
      if (!secret) throw new McpError("FAILED");
      auth = `${authScheme(s)} ${secret.toString("utf8")}`;
      secret.fill(0);
    }
    // Re-validate the address at call time (the registration-time check can be outdated by a DNS change).
    if (s.transport === "http" && !(await privateAllowed(opts.allowPrivate)))
      await assertPublicUrl(s.url!).catch(() => {
        throw new McpError("BLOCKED_URL");
      });
    return {
      client: new Client({ name: "zetta", version: "1" }),
      transport: await connect(s, auth),
    };
  }
  /** Opens one connected session (credentials resolved now). The caller must close it. */
  async function openSession(a: ActiveActor, s: Server) {
    const { client, transport } = await prepare(a, s);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new McpError("TIMEOUT")), opts.callMs ?? CALL_MS);
      });
      await Promise.race([client.connect(transport), deadline]);
    } catch (e) {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
      throw failure(s, e);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return {
      client,
      close: async () => {
        await client.close().catch(() => {});
        await transport.close().catch(() => {});
      },
    };
  }
  /** One request on a session that stays open, under the call deadline. */
  async function within<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new McpError("TIMEOUT")), opts.callMs ?? CALL_MS);
      });
      return await Promise.race([work, deadline]);
    } catch (e) {
      throw e instanceof McpError ? e : new McpError("FAILED");
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  const callWith = (client: Client, tool: string, args: Record<string, unknown>) =>
    within(client.callTool({ name: tool, arguments: args }));
  async function withClient<T>(
    a: ActiveActor,
    s: Server,
    work: (c: Client) => Promise<T>,
  ): Promise<T> {
    const { client, transport } = await prepare(a, s);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new McpError("TIMEOUT")), opts.callMs ?? CALL_MS);
      });
      return await Promise.race([
        (async () => {
          await client.connect(transport);
          return work(client);
        })(),
        deadline,
      ]);
    } catch (e) {
      throw failure(s, e);
    } finally {
      if (timer) clearTimeout(timer);
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
    }
  }
  /** Every tool of a server, following its pages (a server with hundreds of tools may answer a page at a time). */
  async function listAll(c: Client) {
    const out: Awaited<ReturnType<Client["listTools"]>>["tools"] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const r = await c.listTools(cursor ? { cursor } : undefined);
      out.push(...r.tools);
      cursor = r.nextCursor;
      if (!cursor) break;
    }
    return out;
  }
  /** What is saved and shown of a server's tools: never one the catalog leaves out. */
  const catalogue = (s: Server, tools: Awaited<ReturnType<typeof listAll>>) =>
    tools
      .filter((t) => toolOffered(s, t.name))
      .map((t) => ({ name: t.name, description: (t.description ?? "").slice(0, 300) }));
  const threshold = () => readSetting(opts.settings, "toolSearchThreshold");
  /**
   * The search of one server's tools for a bot (see tool-search.ts): reads the server's list now, keeps the saved catalogue current, and
   * answers with the tools this binding allows and nothing else. The names and descriptions are the server's own words, so the answer is
   * framed as untrusted data.
   */
  async function search(
    hit: { name: string; toolsMode: "all" | "selected"; allowedTools: string[] },
    s: Server,
    args: Record<string, unknown>,
    list: () => Promise<Awaited<ReturnType<typeof listAll>>>,
  ) {
    const all = await list();
    await db
      .update(mcpServer)
      .set({ tools: catalogue(s, all) })
      .where(eq(mcpServer.id, s.id));
    return searchTools(
      all.filter((t) => toolAllowed(hit, t.name) && toolOffered(s, t.name)),
      args,
      { source: `the MCP server ${hit.name}`, origin: "outside", block: "mcp", id: hit.name },
    );
  }
  const text = (r: unknown) => {
    const content = (r as { content?: { type: string; text?: string }[] }).content ?? [];
    return content
      .map((c) => (c.type === "text" ? (c.text ?? "") : `[${c.type}]`))
      .join("\n")
      .slice(0, MAX_TEXT);
  };

  const boundRows = (a: ActiveActor, botId: string) =>
    db
      .select({ s: mcpServer, i: botIntegration })
      .from(botIntegration)
      .innerJoin(mcpServer, eq(mcpServer.id, botIntegration.serverId))
      .where(and(eq(botIntegration.botId, botId), eq(botIntegration.ownerUserId, a.userId)))
      // Bound in the same order on every read, so a bot with two configurations of a plugin lists them the same way.
      .orderBy(asc(botIntegration.id));
  const serverView = (s: typeof mcpServer.$inferSelect) => ({
    id: s.id,
    name: s.name,
    transport: s.transport,
    hasConnection: Boolean(s.connectionId),
  });
  const boundView = (r: {
    s: typeof mcpServer.$inferSelect;
    i: typeof botIntegration.$inferSelect;
  }) => ({
    id: r.s.id,
    name: r.s.name,
    toolsMode: r.i.toolsMode,
    allowedTools: r.i.allowedTools,
    tools: r.s.tools,
    ownerUserId: r.s.ownerUserId,
    sharing: r.s.sharing,
    hasConnection: Boolean(r.s.connectionId),
  });

  let core!: McpCore;
  configureWhatsapp({ allowPrivate: opts.allowPrivate, installation: opts.wahaServer }); // same private-address policy as MCP servers
  configureMail({ allowPrivate: opts.allowPrivate });
  configureVault({ allowPrivate: opts.allowPrivate ?? false }); // 1Password Connect servers and OpenBao follow it too
  configureHomeAssistant({ allowPrivate: opts.allowPrivate }); // a Home Assistant server is normally on the LAN
  configureFirecrawl({ allowPrivate: opts.allowPrivate, installation: opts.firecrawlUrl });
  const plugins = createPlugins(db, connections, () => core, undefined, threshold);
  const api = {
    async addServer(
      a: ActiveActor,
      v: {
        name: string;
        transport: "http" | "stdio";
        url?: string;
        command?: string;
        args?: string[];
        connectionId?: string;
        sharing?: Scope;
      },
    ) {
      if (v.transport === "http") {
        if (!v.url) throw new McpError("INVALID");
        if (!(await privateAllowed(opts.allowPrivate)))
          await assertPublicUrl(v.url).catch((e) => {
            throw e instanceof ComputerError ? new McpError("BLOCKED_URL") : e;
          });
      } else if (
        !(await stdioOk(a)) ||
        !v.command ||
        !(await allowed()).some(
          (e) => e.command === v.command && JSON.stringify(e.args) === JSON.stringify(v.args ?? []),
        )
      )
        throw new McpError("STDIO_NOT_ALLOWED");
      const [row] = await db
        .insert(mcpServer)
        .values({
          ownerUserId: a.userId,
          name: v.name,
          transport: v.transport,
          url: v.url ?? null,
          command: v.command ?? null,
          args: v.args ?? [],
          connectionId: v.connectionId ?? null,
          sharing: v.sharing === "team" ? "team" : "private",
        })
        .returning();
      return { id: row!.id, name: row!.name, transport: row!.transport };
    },
    async listServers(a: ActiveActor) {
      return (await db.select().from(mcpServer).where(eq(mcpServer.ownerUserId, a.userId))).map(
        serverView,
      );
    },
    /** `listServers`, a page at a time, oldest first. */
    async listServersPage(a: ActiveActor, input: PageInput = {}) {
      const k = keyset([{ expr: mcpServer.id, type: "uuid" }], "asc", input);
      const page = k.page(
        await db
          .select({ ...getTableColumns(mcpServer), cursorKey: k.key })
          .from(mcpServer)
          .where(and(eq(mcpServer.ownerUserId, a.userId), k.after))
          .orderBy(...k.orderBy)
          .limit(k.limit),
      );
      return { items: page.items.map(serverView), nextCursor: page.nextCursor };
    },
    async removeServer(a: ActiveActor, id: string) {
      await owned(a, id);
      // Members' bindings of a team server go with it.
      await db.delete(botIntegration).where(eq(botIntegration.serverId, id));
      await db.delete(mcpServer).where(eq(mcpServer.id, id));
      return { id };
    },
    async bind(a: ActiveActor, botId: string, serverId: string) {
      const [b] = await db
        .select()
        .from(bot)
        .where(and(eq(bot.id, botId), eq(bot.archived, false)));
      if (!b || !(await canSeeBot(db, a.userId, b))) throw new AccessError("NOT_FOUND");
      const server = await visible(a, serverId);
      // One server per name, scope and bot: a bot may hold a private and the team configuration of a plugin, never two of the same kind.
      const same = await db
        .select({ id: botIntegration.id })
        .from(botIntegration)
        .innerJoin(mcpServer, eq(mcpServer.id, botIntegration.serverId))
        .where(
          and(
            eq(botIntegration.botId, botId),
            eq(botIntegration.ownerUserId, a.userId),
            eq(mcpServer.name, server.name),
            eq(mcpServer.sharing, server.sharing),
            ne(mcpServer.id, serverId),
          ),
        );
      for (const row of same) await db.delete(botIntegration).where(eq(botIntegration.id, row.id));
      await db
        .insert(botIntegration)
        .values({ botId, ownerUserId: a.userId, serverId })
        .onConflictDoNothing();
      return { botId, serverId };
    },
    async unbind(a: ActiveActor, botId: string, serverId: string) {
      await db
        .delete(botIntegration)
        .where(
          and(
            eq(botIntegration.botId, botId),
            eq(botIntegration.ownerUserId, a.userId),
            eq(botIntegration.serverId, serverId),
          ),
        );
      return { botId, serverId };
    },
    async bound(a: ActiveActor, botId: string) {
      return (await boundRows(a, botId)).map(boundView);
    },
    /**
     * What a turn of this person with the bot may use, and whose account each plugin is. The person's own bindings, changed by the choice
     * the bot's owner made per plugin (account-use.ts). The owner's bindings are read only for a person who may see the bot.
     */
    async usable(a: ActiveActor, botId: string) {
      const own = (await boundRows(a, botId)).map(boundView);
      const [b] = await db.select().from(bot).where(eq(bot.id, botId));
      if (!b || b.archived || b.ownerUserId === a.userId || !(await canSeeBot(db, a.userId, b)))
        return resolveAccounts({ own, owners: [], team: [], adjustable: takesAccountUse });
      const owners = (await boundRows({ userId: b.ownerUserId, isAdmin: false }, botId)).map(
        (r) => ({ ...boundView(r), accountUse: r.i.accountUse }),
      );
      const names = owners.filter((o) => o.accountUse === "team").map((o) => o.name);
      const team = names.length
        ? (
            await db
              .select()
              .from(mcpServer)
              .where(and(eq(mcpServer.sharing, "team"), inArray(mcpServer.name, names)))
          )
            // The tools come from the owner's binding (see `resolveAccounts`), so this row starts with none of its own.
            .map((s) => boundView({ s, i: { toolsMode: "all", allowedTools: [] } as never }))
        : [];
      return resolveAccounts({ own, owners, team, adjustable: takesAccountUse });
    },
    /** `bound`, a page at a time, in the order the servers were switched on. */
    async boundPage(a: ActiveActor, botId: string, input: PageInput = {}) {
      const k = keyset([{ expr: botIntegration.id, type: "uuid" }], "asc", input);
      const page = k.page(
        await db
          .select({ s: mcpServer, i: botIntegration, cursorKey: k.key })
          .from(botIntegration)
          .innerJoin(mcpServer, eq(mcpServer.id, botIntegration.serverId))
          .where(
            and(eq(botIntegration.botId, botId), eq(botIntegration.ownerUserId, a.userId), k.after),
          )
          .orderBy(...k.orderBy)
          .limit(k.limit),
      );
      return { items: page.items.map(boundView), nextCursor: page.nextCursor };
    },
    /**
     * For a Claude Code run: this user's remote (http) servers bound to the bot, as CLI config plus allow rules, and the environment
     * variables that hold their tokens. A server whose token cannot be read, or that has no allowed tool, is left out (fail closed).
     * Stdio servers and in-process plugins stay on the zetta:mcp / zetta:plugin path.
     */
    async runConfig(
      a: ActiveActor,
      botId: string,
    ): Promise<{ mcp?: McpRun; env: Record<string, string> }> {
      const servers: McpRun["servers"] = {};
      const allow: string[] = [];
      const env: Record<string, string> = {};
      const ruleNames: Record<string, string> = {};
      const limit = await threshold();
      // DNS check and secret read run for all servers at once; the config is then assembled in bound order so token names stay stable.
      const ready = await Promise.all(
        (await boundRows(a, botId)).map(async ({ s, i }) => {
          if (s.transport !== "http" || !s.url || s.url.startsWith(NATIVE_URL_PREFIX))
            return undefined;
          if (i.toolsMode === "selected" && !i.allowedTools.length) return undefined;
          // Past the threshold the CLI is not handed the server, or it would load every definition: the bot searches it and calls
          // what it finds through zetta:mcp (see tool-search.ts). Counted on the saved catalogue, among the tools this bot may use.
          if (
            searchableServer(s.name) &&
            overThreshold(allowedCount(i, s.tools), limit) &&
            isToolSearch(TOOL_SEARCH, s.tools)
          )
            return undefined;
          if (
            !(await privateAllowed(opts.allowPrivate)) &&
            !(await assertPublicUrl(s.url).then(
              () => true,
              () => false,
            ))
          )
            return undefined;
          if (!s.connectionId)
            // GitHub's MCP server refuses requests without a token; with none, the bot works through the gh CLI only.
            return s.name === "github" || signedOut(s)
              ? undefined
              : { s, i, url: s.url, secret: undefined };
          // The CLI keeps this token for its whole run, so one that is about to end is replaced first.
          const secret = await serverSecret(a, s, s.connectionId, RUN_TOKEN_MS).catch(
            () => undefined,
          );
          return secret ? { s, i, url: s.url, secret } : undefined;
        }),
      );
      for (const r of ready) {
        if (!r) continue;
        const { s, i, url, secret } = r;
        let headers: Record<string, string> | undefined;
        if (secret) {
          const key = `ZETTA_MCP_TOKEN_${Object.keys(env).length}`;
          env[key] = secret.toString("utf8");
          secret.fill(0);
          headers = { Authorization: `${authScheme(s)} \${${key}}` };
        }
        // The team configuration of a server gets its own name, so it never collides with the user's private one.
        const name = s.sharing === "team" ? `${s.name}-team` : s.name;
        servers[name] = { type: "http", url, ...(headers ? { headers } : {}) };
        // A workspace rule names the server, whichever copy of it is bound.
        if (name !== s.name) ruleNames[name] = s.name;
        allow.push(
          ...(i.toolsMode === "all" && !onlyToolsOf(s)
            ? [`mcp__${name}`]
            : (i.toolsMode === "all" ? onlyToolsOf(s)! : i.allowedTools)
                .filter((t) => toolOffered(s, t))
                .map((t) => `mcp__${name}__${t}`)),
        );
      }
      if (!Object.keys(servers).length) return { env };
      return {
        mcp: { servers, allow, ...(Object.keys(ruleNames).length ? { ruleNames } : {}) },
        env,
      };
    },
    /** The tools one bound server offers this bot: its catalogue plus the bot's current choice. Native plugins list theirs from the registry. */
    async toolAccess(a: ActiveActor, botId: string, serverId: string) {
      const hit = (await this.bound(a, botId)).find((b) => b.id === serverId);
      if (!hit) throw new McpError("NOT_BOUND");
      const s = await visible(a, serverId);
      const catalogue = s.url?.startsWith(NATIVE_URL_PREFIX)
        ? (getPlugin(s.name)?.tools ?? []).map((t) => ({
            name: t.name,
            description: t.description.slice(0, 300),
          }))
        : hit.tools.length
          ? hit.tools
          : await this.tools(a, serverId);
      return { tools: catalogue, toolsMode: hit.toolsMode, allowedTools: hit.allowedTools };
    },
    /** Switches a bound server between all tools and a chosen list. Chosen names must exist in the catalogue. */
    async setToolAccess(
      a: ActiveActor,
      botId: string,
      serverId: string,
      v: { toolsMode: "all" | "selected"; allowedTools: string[] },
    ) {
      const known = new Set((await this.toolAccess(a, botId, serverId)).tools.map((t) => t.name));
      if (v.allowedTools.some((t) => !known.has(t))) throw new McpError("INVALID");
      const allowedTools = v.toolsMode === "selected" ? [...new Set(v.allowedTools)] : [];
      await db
        .update(botIntegration)
        .set({ toolsMode: v.toolsMode, allowedTools })
        .where(
          and(
            eq(botIntegration.botId, botId),
            eq(botIntegration.ownerUserId, a.userId),
            eq(botIntegration.serverId, serverId),
          ),
        );
      return { toolsMode: v.toolsMode, allowedTools };
    },
    /** `bound` for every bot of the user at once: which server each of their bots uses (no secret is read). */
    async boundByBot(a: ActiveActor) {
      return db
        .select({ botId: botIntegration.botId, name: mcpServer.name, sharing: mcpServer.sharing })
        .from(botIntegration)
        .innerJoin(mcpServer, eq(mcpServer.id, botIntegration.serverId))
        .where(eq(botIntegration.ownerUserId, a.userId));
    },
    /** Whether the user bound the plugin `name` to the bot (no secret is read). */
    async isBound(a: ActiveActor, botId: string, name: string): Promise<boolean> {
      return (await boundRows(a, botId)).some((r) => r.s.name === name);
    },
    /** The access token of the plugin `name` the user bound to the bot, for a CLI run that needs to authenticate as that account. */
    async tokenOf(a: ActiveActor, botId: string, name: string): Promise<string | undefined> {
      const rows = await db
        .select({ c: mcpServer.connectionId, s: mcpServer })
        .from(botIntegration)
        .innerJoin(mcpServer, eq(mcpServer.id, botIntegration.serverId))
        .where(
          and(
            eq(botIntegration.botId, botId),
            eq(botIntegration.ownerUserId, a.userId),
            eq(mcpServer.name, name),
          ),
        );
      // The user's own configuration wins over the team's.
      const row = rows.find((r) => r.s.sharing === "private") ?? rows[0];
      if (!row?.c || !connections) return undefined;
      const secret = await serverSecret(a, row.s, row.c);
      if (!secret) return undefined;
      const token = secret.toString("utf8");
      secret.fill(0);
      return token;
    },
    /** Internal (plugins): registers an in-process plugin as the user's server row so ownership and bot bindings apply unchanged. */
    async addNative(a: ActiveActor, id: string, connectionId?: string, sharing: Scope = "mine") {
      const [row] = await db
        .insert(mcpServer)
        .values({
          ownerUserId: a.userId,
          name: id,
          transport: "http",
          url: `${NATIVE_URL_PREFIX}${id}`,
          args: [],
          connectionId: connectionId ?? null,
          sharing: sharing === "team" ? "team" : "private",
        })
        .returning();
      return { id: row!.id, name: row!.name, transport: row!.transport };
    },
    /** Internal (plugins): the user's own server row by name (`mine`) or the workspace's team configuration of it (`team`). */
    async serverByName(a: ActiveActor, name: string, scope: Scope = "mine") {
      const [s] = await db
        .select()
        .from(mcpServer)
        .where(
          scope === "team"
            ? and(eq(mcpServer.name, name), eq(mcpServer.sharing, "team"))
            : and(
                eq(mcpServer.name, name),
                eq(mcpServer.ownerUserId, a.userId),
                eq(mcpServer.sharing, "private"),
              ),
        );
      return s;
    },
    /** Internal (plugins): `serverByName` for many names and both scopes in one read: the user's own rows and the team's. */
    async serversByName(a: ActiveActor, names: string[]) {
      if (!names.length) return [];
      return db
        .select()
        .from(mcpServer)
        .where(
          and(
            inArray(mcpServer.name, names),
            or(
              eq(mcpServer.sharing, "team"),
              and(eq(mcpServer.ownerUserId, a.userId), eq(mcpServer.sharing, "private")),
            ),
          ),
        );
    },
    /** Internal (plugins): the owner of a team configuration as an actor the secret store accepts, their membership checked now. */
    ownerActor: (userId: string) => issueBackgroundActor(membership, userId),
    /** Internal (plugins): a server row by id, whoever owns it. The caller checks that the user may use it. */
    async serverById(id: string) {
      const [s] = await db.select().from(mcpServer).where(eq(mcpServer.id, id));
      return s;
    },
    async setConnection(a: ActiveActor, id: string, connectionId: string | null) {
      await owned(a, id);
      await db.update(mcpServer).set({ connectionId }).where(eq(mcpServer.id, id));
    },
    /** Tool catalogue of one server the user may use (opens and closes a session). */
    async tools(a: ActiveActor, serverId: string) {
      const s = await visible(a, serverId);
      const tools = await withClient(a, s, async (c) => catalogue(s, await listAll(c)));
      await db.update(mcpServer).set({ tools }).where(eq(mcpServer.id, serverId));
      return tools;
    },
    /**
     * A scope keeps sessions open across the tool calls of ONE chat turn (stateful servers such as a browser need that), then closes
     * them all. Bindings and ownership are checked on every call, exactly as in `callTool`.
     */
    openScope(a: ActiveActor) {
      const sessions = new Map<string, Awaited<ReturnType<typeof openSession>>>();
      return {
        callTool: async (
          botId: string,
          serverName: string,
          tool: string,
          args: Record<string, unknown>,
          config?: Scope,
        ) => {
          const hit = pickBinding(await this.bound(a, botId), serverName, config);
          if (!hit) throw new McpError("NOT_BOUND");
          if (githubWithoutToken(hit)) throw new McpError("USE_GH");
          const srv = await visible(a, hit.id);
          const trail = {
            kind: "tool_call",
            botId,
            subjectId: srv.id,
            detail: auditToolDetail("mcp", tool),
          } as const;
          const searching = isToolSearch(tool, hit.tools);
          if (!searching && !(toolAllowed(hit, tool) && toolOffered(srv, tool))) {
            await audit(db, a.userId, { ...trail, outcome: "denied" });
            throw new McpError("TOOL_NOT_ALLOWED");
          }
          try {
            let sess = sessions.get(srv.id);
            if (!sess) {
              sess = await openSession(a, srv);
              sessions.set(srv.id, sess);
            }
            const client = sess.client;
            const out = searching
              ? await search(hit, srv, args, () => within(listAll(client)))
              : text(await callWith(client, tool, args));
            await audit(db, a.userId, { ...trail, outcome: "ok" });
            return out;
          } catch (e) {
            await audit(db, a.userId, {
              ...trail,
              outcome: e instanceof McpError && e.code === "TIMEOUT" ? "timeout" : "failed",
            });
            throw e;
          }
        },
        close: async () => {
          await Promise.all([...sessions.values()].map((x) => x.close()));
          sessions.clear();
        },
      };
    },
    /** Calls one tool for a bot. Requires the bot↔server binding of THIS user; access to the server is re-checked on every call. */
    async callTool(
      a: ActiveActor,
      botId: string,
      serverName: string,
      tool: string,
      args: Record<string, unknown>,
      config?: Scope,
    ) {
      const hit = pickBinding(await this.bound(a, botId), serverName, config);
      if (!hit) throw new McpError("NOT_BOUND");
      if (githubWithoutToken(hit)) throw new McpError("USE_GH");
      const s = await visible(a, hit.id);
      const trail = {
        kind: "tool_call",
        botId,
        subjectId: s.id,
        detail: auditToolDetail("mcp", tool),
      } as const;
      const searching = isToolSearch(tool, hit.tools);
      if (!searching && !(toolAllowed(hit, tool) && toolOffered(s, tool))) {
        await audit(db, a.userId, { ...trail, outcome: "denied" });
        throw new McpError("TOOL_NOT_ALLOWED");
      }
      try {
        const out = searching
          ? await search(hit, s, args, () => withClient(a, s, listAll))
          : await withClient(a, s, async (c) =>
              text(await c.callTool({ name: tool, arguments: args })),
            );
        await audit(db, a.userId, { ...trail, outcome: "ok" });
        return out;
      } catch (e) {
        await audit(db, a.userId, {
          ...trail,
          outcome: e instanceof McpError && e.code === "TIMEOUT" ? "timeout" : "failed",
        });
        throw e;
      }
    },
  };
  core = api as unknown as McpCore;
  // Whose account each plugin of a bot uses for the people it is shared with: read and set by the bot's owner (account-use-store.ts).
  return Object.assign(api, { plugins, accountUse: createAccountUse(db) });
}
export type Mcp = ReturnType<typeof createMcp>;
