import { uuidv7 } from "@zetta/core/uuid";
import { waitFor } from "@zetta/core/wait-for";
import { containerPrefix } from "@zetta/core/zetta-home";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb } from "@zetta/db";
import { and, asc, eq, inArray } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { botClaudeConfig } from "@zetta/db/schema/bot-claude";
import { botEngine, engineAccount } from "@zetta/db/schema/engine-accounts";
import { botPlacement } from "@zetta/db/schema/devices";
import { membership } from "@zetta/db/schema/identity";
import { chiefShare, workspace, workspaceMember } from "@zetta/db/schema/workspaces";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { sealedFor } from "../../test-support/sealed";
import { createLiveBots, type LastRun, loadBotStatus } from "../chat/bot-status";
import { HarnessError, runCli, setAccountRefused, setRunAccounts } from "../chat/harness";
import { createTurnRunner } from "../chat/pipeline";
import { createChatService } from "../chat/service";
import { auditEvent } from "@zetta/db/schema/features";
import { createConnectionsService } from "../connections/service";
import { createConnectionStore } from "../connections/store";
import { transportKeyring } from "../connections/transport";
import {
  AccessError,
  type ActiveActor,
  createIdentityAccess,
  issueBackgroundActor,
} from "../identity/access";
import { accountFolder, botFolder } from "./adapters";
import { createAccountLimits } from "./limits";
import { createEngineAccounts, type EngineAccounts } from "./service";
import { secretHolds } from "./secret-check";
import { createSignIns } from "./sign-in";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const id = (name: string) => `ea-${name}-${tag}`;
const ANA = id("ana");
const BO = id("bo");
const CY = id("cy");
const ALL = [ANA, BO, CY];
// The same key the other suites use on this database: a second key would fail its key check.
const KEY = Buffer.alloc(32, 7).toString("base64");
const TOKEN = `sk-ant-oat01-${"a1B2c3D4".repeat(6)}`;

/** A stand-in for a CLI's sign-in command: it prints what the test tells it to, takes what is typed, and ends when told. */
function scripted() {
  const started: { argv: string[]; env: Record<string, string>; terminal: boolean }[] = [];
  const typed: string[] = [];
  let current:
    | { say: (text: string) => void; end: (code: number) => void; killed: boolean }
    | undefined;
  /** What the status command of a CLI answers. */
  let status = { text: "Logged in using ChatGPT", exit: 0 };
  let version = "1.8.0";
  const spawn = (
    argv: string[],
    options: { env: Record<string, string>; terminal: boolean; onText: (text: string) => void },
  ) => {
    started.push({ argv, env: options.env, terminal: options.terminal });
    let end!: (code: number) => void;
    const exited = new Promise<number>((resolve) => (end = resolve));
    // A status check answers at once; a sign-in waits for the test.
    if (argv.includes("--version")) {
      options.onText(version);
      end(0);
      return { write: () => {}, kill: () => {}, exited };
    }
    if (argv.includes("status") || argv.includes("--list") || argv.includes("check")) {
      options.onText(status.text);
      end(status.exit);
      return { write: () => {}, kill: () => {}, exited };
    }
    const mine = { say: options.onText, end, killed: false };
    current = mine;
    return {
      write: (text: string) => void typed.push(text),
      kill: () => {
        mine.killed = true;
        end(143);
      },
      exited,
    };
  };
  return {
    spawn,
    started,
    typed,
    say: (text: string) => current!.say(text),
    end: (code: number) => current!.end(code),
    killed: () => current?.killed ?? false,
    answer: (text: string, exit = 0) => void (status = { text, exit }),
    installed: (text: string) => void (version = text),
  };
}
const tick = () => new Promise((r) => setTimeout(r, 30));
/** Until the clock has moved on from the last of these runs. */
const later = (runs: Map<string, LastRun>) =>
  waitFor(() => [...runs.values()].every((run) => Date.now() > run.at.getTime()));
/** A sign-in once it is over. Saving the account takes database work, which is more than one tick on a slow runner. */
const over = async <T extends { state: string }>(read: () => T) => {
  for (let i = 0; i < 300 && !["done", "failed"].includes(read().state); i++) await tick();
  return read();
};

suite("agent accounts against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  let serverLogin: "allowed" | "off" = "allowed";
  let accounts: EngineAccounts;
  let connections: ReturnType<typeof createConnectionsService>;
  let workspaceId = "";
  let teamBot = "";
  let roomBot = "";
  let chiefBot = "";
  /**
   * A person as the server sees them: a member, or an administrator of the test's workspace. Issued the way the server issues an actor,
   * because the sealed store takes no other.
   */
  const issued = new Map<string, ActiveActor>();
  const actor = (userId: string, admin = false): ActiveActor => issued.get(`${userId}:${admin}`)!;
  const active = new Set(ALL);
  const paste = (who: string, engine: string, method: string, secret: string, more: object = {}) =>
    accounts.createFromSecret(actor(who), { engine, method, secret, ...more });
  const run = (
    userId: string,
    harness: string,
    more: { payerUserId?: string; botId?: string; model?: string | null } = {},
  ) =>
    accounts.forRun({
      harness: harness as never,
      userId,
      payerUserId: undefined,
      botId: undefined,
      ...more,
    });
  const refused = (work: Promise<unknown>) =>
    work.then(
      () => "ran",
      (e) => (e instanceof HarnessError ? e.code : `other: ${String(e)}`),
    );
  const botRow = async (botId: string) =>
    (await db.select().from(bot).where(eq(bot.id, botId)))[0]!;

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values(
      ALL.map((userId) => ({
        id: userId,
        name: userId,
        email: `${userId}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await db
      .insert(membership)
      .values(
        ALL.map((userId) => ({ userId, status: "active" as const, joinedAt: now, updatedAt: now })),
      );
    // The first workspace, where work with no workspace of its own runs: these people work there like everyone in a test.
    const [ws] = await db
      .select({ id: workspace.id })
      .from(workspace)
      .orderBy(asc(workspace.createdAt), asc(workspace.id))
      .limit(1);
    workspaceId = ws!.id;
    await db.insert(workspaceMember).values(
      [ANA, BO].map((userId) => ({
        workspaceId,
        userId,
        role: userId === ANA ? ("owner" as const) : ("member" as const),
        status: "active" as const,
      })),
    );
    const make = async (name: string, more: object = {}) =>
      (
        await db
          .insert(bot)
          .values({
            ownerUserId: ANA,
            kind: "specialist",
            visibility: "team",
            name,
            slug: `${name}-${tag}`,
            harness: "claude-code",
            ...more,
          })
          .returning({ id: bot.id })
      )[0]!.id;
    teamBot = await make("ea-team");
    roomBot = await make("ea-room", { sharedAccount: "owner_in_rooms" });
    chiefBot = await make("ea-chief", { visibility: "private" });
    for (const userId of ALL)
      for (const admin of [false, true])
        issued.set(
          `${userId}:${admin}`,
          (await issueBackgroundActor(
            async () => ({
              isAdmin: admin,
              isRoot: false,
              role: admin ? "admin" : "member",
              workspaceId,
            }),
            userId,
          ))!,
        );
    const store = await createConnectionStore(db, {
      configuration: { key: KEY, keyId: "v1" },
      allowedProviders: ["engine", "anthropic"],
      initializeEmpty: true,
    });
    connections = createConnectionsService(db, store);
    accounts = createEngineAccounts(db, {
      connections,
      serverLogin: async () => serverLogin,
      actorFor: async (userId) => (active.has(userId) ? actor(userId) : null),
      // Several people share this database: accounts work for them only where runs have containers.
      place: () => "container",
    });
  });

  afterAll(async () => {
    await db.delete(chiefShare).where(inArray(chiefShare.userId, ALL));
    await db.delete(botEngine).where(inArray(botEngine.userId, ALL));
    await db.delete(engineAccount).where(inArray(engineAccount.ownerUserId, ALL));
    // The sealed secrets and their keys go before the people they belong to.
    for (const userId of ALL) await connections.purgeOwner(userId);
    await cleanupTestUsers(db, ALL);
    await db.$client.end();
  });

  test("a pasted token becomes the person's account, sealed, and their runs use it", async () => {
    const mine = await paste(ANA, "claude-code", "token", TOKEN);
    expect(mine).toMatchObject({
      engine: "claude-code",
      kind: "token",
      use: "default",
      state: "active",
    });
    // Nothing a person or an administrator reads holds the secret.
    expect(JSON.stringify(await accounts.list(actor(ANA)))).not.toContain(TOKEN);
    const [row] = await db.select().from(engineAccount).where(eq(engineAccount.id, mine.id));
    expect(JSON.stringify(row)).not.toContain(TOKEN);
    expect(await run(ANA, "claude-code")).toEqual({
      accountId: mine.id,
      ownerUserId: ANA,
      env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN },
      // No bot is named: a folder of the run's own.
      folder: { path: accountFolder(mine.id), variable: "CLAUDE_CONFIG_DIR", shared: [] },
    });
  });

  test("two bots of one person run one account each, in folders of their own", async () => {
    const used = (botId: string) => run(ANA, "claude-code", { botId });
    const team = await used(teamBot);
    const room = await used(roomBot);
    const mine = (await accounts.list(actor(ANA))).accounts[0]!;
    expect(team?.accountId).toBe(mine.id);
    expect(room?.accountId).toBe(mine.id);
    expect(team?.folder?.path).toBe(botFolder(mine.id, teamBot));
    expect(room?.folder?.path).toBe(botFolder(mine.id, roomBot));
    expect(team?.folder?.path).not.toBe(room?.folder?.path);
  });

  test("a refused token is not marked by a run, and one marked signed out goes back to work when its person tries it again", async () => {
    const cli = scripted();
    const signIns = createSignIns({
      accounts,
      resolve: (name) => `/bin/${name}`,
      spawn: cli.spawn as never,
    });
    const mine = (await accounts.list(actor(ANA))).accounts.find((a) => a.kind === "token")!;
    // The words of a sign-in error turn up in other failures too, and a token has no CLI to ask: it is left as it is.
    await signIns.recheck(mine.id);
    expect(cli.started).toHaveLength(0);
    expect((await run(ANA, "claude-code"))?.accountId).toBe(mine.id);
    await accounts.markChecked(mine.id, false);
    expect(await refused(run(ANA, "claude-code"))).toBe("auth_required");
    expect(await accounts.retry(actor(ANA), mine.id)).toMatchObject({ state: "active" });
    expect((await run(ANA, "claude-code"))?.accountId).toBe(mine.id);
    // Only its own person tries it again.
    await expect(accounts.retry(actor(BO), mine.id)).rejects.toThrow("That account is not yours.");
  });

  test("a token its provider refuses is marked, the next one takes its place, and the old one can be tried again", async () => {
    let answer: boolean | undefined;
    const signIns = createSignIns({ accounts, secretHolds: async () => answer });
    const old = await paste(CY, "claude-code", "token", TOKEN);
    const stateOf = async (accountId: string) =>
      (await accounts.list(actor(CY))).accounts.find((a) => a.id === accountId);
    // The provider could not say, or still takes it: the refused run proves nothing.
    await signIns.recheck(old.id);
    expect(await stateOf(old.id)).toMatchObject({ state: "active", use: "default" });
    answer = true;
    await signIns.recheck(old.id);
    expect(await stateOf(old.id)).toMatchObject({ state: "active", use: "default" });
    answer = false;
    await signIns.recheck(old.id);
    expect(await stateOf(old.id)).toMatchObject({ state: "signed_out" });
    expect(await refused(run(CY, "claude-code"))).toBe("auth_required");
    const fresh = `sk-ant-oat01-${"n3wT0ken".repeat(6)}`;
    const next = await paste(CY, "claude-code", "token", fresh);
    expect(next).toMatchObject({ state: "active", use: "default" });
    expect((await run(CY, "claude-code"))?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: fresh });
    // Back to work beside the new one: there is still one default.
    expect(await accounts.retry(actor(CY), old.id)).toMatchObject({
      state: "active",
      use: "extra",
    });
    expect((await run(CY, "claude-code"))?.accountId).toBe(next.id);
    await accounts.remove(actor(CY), next.id);
    await accounts.remove(actor(CY), old.id);
  });

  // The incident of 2026-12-28: every reply said "claude-code is not signed in for you" while a newer, good token was connected. The runner,
  // the database, the sealed tokens and the check with the provider are real; the Claude program and Anthropic's answers are played.
  describe.skipIf(process.platform === "win32")("a refused Claude token is not the end", () => {
    const GOOD = `sk-ant-oat01-${"g00dT0ke".repeat(6)}`;
    let folder = "";
    let claude = "";
    let anthropic: "answers" | "down" = "answers";
    /** The check that a refused run started, which goes on after the reply. */
    let checked: Promise<void> | undefined;

    beforeAll(async () => {
      folder = await mkdtemp(join(tmpdir(), "zetta-claude-"));
      claude = join(folder, "claude");
      await writeFile(
        claude,
        `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.312 (Claude Code)"; exit 0; fi
if [ "$CLAUDE_CODE_OAUTH_TOKEN" = "${GOOD}" ]; then
  echo '{"type":"result","subtype":"success","is_error":false,"result":"hello from claude"}'
  exit 0
fi
echo '{"type":"result","subtype":"success","is_error":true,"result":"Failed to authenticate. API Error: 401 authentication_error: Invalid bearer token"}'
exit 1
`,
      );
      await chmod(claude, 0o755);
      const signIns = createSignIns({
        accounts,
        secretHolds: (account) =>
          secretHolds(accounts.target(account), async (url, init) => {
            if (anthropic === "down") return new Response("{}", { status: 529 });
            if (new Headers(init?.headers).get("authorization") !== `Bearer ${GOOD}`)
              return new Response("{}", { status: 401 });
            // A token of `claude setup-token` may run the model and not read the usage.
            return url.endsWith("/oauth/usage")
              ? new Response("{}", { status: 403 })
              : Response.json(
                  {},
                  { headers: { "anthropic-ratelimit-unified-5h-utilization": "0.1" } },
                );
          }),
      });
      setRunAccounts((run) => accounts.forRun(run));
      setAccountRefused(({ accountId }) => {
        checked = signIns.recheck(accountId);
      });
    });
    afterAll(async () => {
      setRunAccounts(undefined);
      setAccountRefused(undefined);
      await rm(folder, { recursive: true, force: true });
    });

    /** One message to a bot: the reply, or the code of the failure the person reads. */
    const message = () => {
      checked = undefined;
      return runCli({
        harness: "claude-code",
        prompt: "hi",
        model: null,
        userId: CY,
        resolve: () => claude,
      }).then(String, (e) => (e instanceof HarnessError ? e.code : `other: ${String(e)}`));
    };
    const stateOf = async (accountId: string) => (await accounts.byId(accountId))?.state;
    /** The accounts as a build before the fix left them: both look fine, and the newer one waits behind the older. */
    const leftByOldBuild = async (older: string, newer: string) => {
      const old = await paste(CY, "claude-code", "token", older);
      const next = await paste(CY, "claude-code", "token", newer);
      await accounts.setDefault(actor(CY), old.id);
      expect(await stateOf(old.id)).toBe("active");
      expect(await stateOf(next.id)).toBe("active");
      return { old, next };
    };

    test("the message after the refusal runs on the newer token, with nothing to press", async () => {
      const { old, next } = await leftByOldBuild(TOKEN, GOOD);
      expect(await message()).toBe("auth_required");
      await checked;
      expect(await stateOf(old.id)).toBe("signed_out");
      expect(await message()).toContain("hello from claude");
      expect(await stateOf(next.id)).toBe("active");
      await accounts.remove(actor(CY), old.id);
      await accounts.remove(actor(CY), next.id);
    });

    test("when the newer token was saved cut short, both say signed out, and a new one works at once", async () => {
      const { old, next } = await leftByOldBuild(TOKEN, GOOD.slice(0, 40));
      expect(await message()).toBe("auth_required");
      await checked;
      expect(await stateOf(old.id)).toBe("signed_out");
      expect(await message()).toBe("auth_required");
      await checked;
      expect(await stateOf(next.id)).toBe("signed_out");
      const fresh = await paste(CY, "claude-code", "token", GOOD);
      expect(await message()).toContain("hello from claude");
      for (const account of [old, next, fresh]) await accounts.remove(actor(CY), account.id);
    });

    test("trouble at Anthropic signs nobody out", async () => {
      const { old, next } = await leftByOldBuild(TOKEN, GOOD);
      anthropic = "down";
      expect(await message()).toBe("auth_required");
      expect(checked).toBeDefined();
      await checked;
      expect(await stateOf(old.id)).toBe("active");
      anthropic = "answers";
      await accounts.remove(actor(CY), old.id);
      await accounts.remove(actor(CY), next.id);
    });
  });

  test("an account whose secret is gone says so, instead of refusing every run while it looks fine", async () => {
    const mine = await paste(CY, "claude-code", "token", TOKEN);
    const [row] = await db.select().from(engineAccount).where(eq(engineAccount.id, mine.id));
    const sealed = (await connections.byId(actor(CY), row!.connectionId!))!;
    await connections.revoke(actor(CY), sealed.id, sealed.revision);
    expect(await refused(run(CY, "claude-code"))).toBe("auth_required");
    expect((await accounts.list(actor(CY))).accounts.find((a) => a.id === mine.id)?.state).toBe(
      "signed_out",
    );
    await accounts.remove(actor(CY), mine.id);
  });

  test("a key chosen for one bot pays for it: no account is asked for, and the bot is not called disconnected", async () => {
    await db
      .update(bot)
      .set({ requiredConnections: [{ key: "main", provider: "anthropic" }] })
      .where(eq(bot.id, teamBot));
    const sealed = await connections.create(actor(CY), {
      provider: "anthropic",
      label: "Mine",
      secret: "sk-ant-api-cy-for-the-bot",
    });
    await connections.bind(actor(CY), teamBot, "main", sealed.id);
    expect(await connections.status(actor(CY), teamBot)).toEqual([
      {
        key: "main",
        provider: "anthropic",
        status: "ready",
        connection: { id: sealed.id, label: "Mine" },
      },
    ]);
    const withKey = () => run(CY, "claude-code", { botId: teamBot, keys: ["anthropic"] } as never);
    const need = async (runs = new Map<string, LastRun>()) =>
      (await accounts.signInNeeds(CY, [teamBot], runs)).get(teamBot) ?? null;
    serverLogin = "off";
    // No account at all: the run is not refused, and it reads nothing of the server user's.
    expect(await withKey()).toMatchObject({ env: {}, folder: { variable: "CLAUDE_CONFIG_DIR" } });
    expect((await withKey())?.accountId).toBeUndefined();
    expect(await need()).toBeNull();
    // Without the key the same bot is refused as before.
    expect(await refused(run(CY, "claude-code", { botId: teamBot }))).toBe("auth_required");
    // The key of the bot comes before the person's account, which would otherwise be blamed for a refusal of the key.
    const mine = await paste(CY, "claude-code", "token", TOKEN);
    expect((await withKey())?.accountId).toBeUndefined();
    // A refused key is mended by another key, and choosing one clears the mark.
    const runs = new Map([
      [teamBot, { outcome: "auth_required", engine: "claude-code", at: new Date() } as LastRun],
    ]);
    expect(await need(runs)).toEqual({ engine: "claude-code", fix: "choose_key" });
    await later(runs); // chosen after the run that was refused
    await connections.bind(actor(CY), teamBot, "main", sealed.id);
    expect(await need(runs)).toBeNull();
    // With the server's own sign-in allowed and no account, nothing changes for the run.
    await accounts.remove(actor(CY), mine.id);
    serverLogin = "allowed";
    expect(await withKey()).toBeUndefined();
    await connections.unbind(actor(CY), teamBot, "main");
    await db.update(bot).set({ requiredConnections: [] }).where(eq(bot.id, teamBot));
  });

  test("a person with no account runs on the server's own sign-in only while the setting allows it", async () => {
    expect(await run(BO, "claude-code")).toBeUndefined();
    serverLogin = "off";
    expect(await refused(run(BO, "claude-code"))).toBe("auth_required");
    // The person who has an account is not affected, and an engine that takes no account is not asked.
    expect((await run(ANA, "claude-code"))?.ownerUserId).toBe(ANA);
    expect(await run(BO, "fixture")).toBeUndefined();
    serverLogin = "allowed";
  });

  test("what is pasted must be something this engine takes", async () => {
    for (const bad of [
      () => paste(BO, "nothing", "token", TOKEN),
      () => paste(BO, "codex", "token", TOKEN),
      () => paste(BO, "pi", "subscription", TOKEN),
      () => paste(BO, "codex", "api_key", "sk-openai-1234", { provider: "anthropic" }),
      () => paste(BO, "codex", "api_key", "sk-openai-1234"),
      () => paste(BO, "claude-code", "token", "two words"),
      () => paste(BO, "claude-code", "token", "short"),
    ])
      await expect(bad()).rejects.toMatchObject({ code: "INVALID" });
    expect((await accounts.list(actor(BO))).accounts).toEqual([]);
  });

  test("a key is an account too: it travels in its provider's variable, and Codex is kept away from the server's own sign-in", async () => {
    const key = await paste(BO, "codex", "api_key", "sk-openai-bo-key", { provider: "openai" });
    expect(key).toMatchObject({ kind: "api_key", provider: "openai", label: "OpenAI key" });
    const used = await run(BO, "codex");
    expect(used?.env).toEqual({
      OPENAI_API_KEY: "sk-openai-bo-key",
      CODEX_API_KEY: "sk-openai-bo-key",
    });
    expect(used?.folder).toEqual({
      path: accountFolder(key.id),
      variable: "CODEX_HOME",
      shared: ["auth.json"],
    });
  });

  test("on the host with more than one person, no account is connected or run, and nothing else takes its place", async () => {
    const mine = await paste(BO, "claude-code", "token", TOKEN);
    const on = (people?: () => Promise<number>) =>
      createEngineAccounts(db, {
        connections,
        serverLogin: async () => "allowed",
        actorFor: async (userId) => actor(userId),
        place: () => "host",
        ...(people ? { people } : {}),
      });
    const claude = {
      harness: "claude-code",
      userId: BO,
      payerUserId: undefined,
      botId: undefined,
    } as const;
    // The real count: this database holds several active members.
    const shared = on();
    expect((await shared.list(actor(BO))).runtime).toBe("needs_container");
    expect(await refused(shared.forRun(claude))).toBe("account_needs_container");
    // A person with no account runs on the server's own sign-in, as before.
    expect(await shared.forRun({ ...claude, userId: CY })).toBeUndefined();
    const closed = { code: "NEEDS_CONTAINER" };
    await expect(
      shared.createFromSecret(actor(CY), { engine: "claude-code", method: "token", secret: TOKEN }),
    ).rejects.toMatchObject(closed);
    const cli = scripted();
    const signIns = createSignIns({
      accounts: shared,
      resolve: (n) => `/bin/${n}`,
      spawn: cli.spawn as never,
    });
    await expect(signIns.start(actor(CY), "codex", "subscription")).rejects.toMatchObject(closed);
    await expect(signIns.start(actor(CY), "claude-code", "subscription")).rejects.toMatchObject(
      closed,
    );
    expect(cli.started).toHaveLength(0);
    // One person: the host is theirs alone, and the account works.
    const alone = on(async () => 1);
    expect((await alone.list(actor(BO))).runtime).toBe("ready");
    expect((await alone.forRun(claude))?.accountId).toBe(mine.id);
    await accounts.remove(actor(BO), mine.id);
  });

  test("whether a run has a config folder of its own follows whether it gets an account", async () => {
    const team = await botRow(teamBot);
    const claude = { ...team, harness: "claude-code" as const };
    expect((await accounts.forTurn({ bot: claude, userId: CY })).ownConfig).toBe(false);
    const mine = await paste(CY, "claude-code", "token", TOKEN);
    expect((await accounts.forTurn({ bot: claude, userId: CY })).ownConfig).toBe(true);
    expect(
      (await accounts.forTurn({ bot: { ...team, harness: "fixture" as const }, userId: CY }))
        .ownConfig,
    ).toBe(false);
    await accounts.remove(actor(CY), mine.id);
  });

  test("a Pi plan sign-in answers Copilot's question once and leaves an account of that plan", async () => {
    const cli = scripted();
    const signIns = createSignIns({
      accounts,
      resolve: (n) => `/bin/${n}`,
      spawn: cli.spawn as never,
    });
    const started = await signIns.start(actor(CY), "pi", "subscription-copilot");
    expect(cli.started.map((c) => c.argv.slice(1))).toEqual([
      ["--version"],
      ["auth", "login", "github-copilot", "--no-browser"],
    ]);
    cli.say("GitHub Enterprise URL/domain (blank for github.com) (company.ghe.com):");
    // The question stays on the screen while the next lines arrive.
    cli.say("\r\n");
    expect(cli.typed).toEqual([""]);
    cli.say("Open https://github.com/login/device and enter code: AB12-CD34\r\nWaiting...");
    expect(signIns.get(actor(CY), started.id)).toMatchObject({
      state: "waiting",
      url: "https://github.com/login/device",
      code: "AB12-CD34",
      input: "none",
    });
    cli.answer('{"status":"ready","provider":"github-copilot"}');
    cli.end(0);
    const ended = await over(() => signIns.get(actor(CY), started.id));
    expect(ended.state).toBe("done");
    const account = (await accounts.list(actor(CY))).accounts.find(
      (a) => a.id === ended.accountId,
    )!;
    expect(account).toMatchObject({
      engine: "pi",
      kind: "login",
      provider: "github-copilot",
      label: "GitHub Copilot subscription",
    });
    await accounts.remove(actor(CY), account.id);
  });

  test("an older Pi is not started for a plan sign-in, and no account is left behind", async () => {
    const cli = scripted();
    cli.installed("1.4.0");
    const signIns = createSignIns({
      accounts,
      resolve: (n) => `/bin/${n}`,
      spawn: cli.spawn as never,
    });
    const before = (await accounts.list(actor(CY))).accounts.length;
    await expect(signIns.start(actor(CY), "pi", "subscription-xai")).rejects.toThrow(
      "Pi 1.8 or later",
    );
    expect(cli.started).toHaveLength(1);
    expect((await accounts.list(actor(CY))).accounts).toHaveLength(before);
  });

  test("Pi runs on the account of the provider its model names", async () => {
    const anthropic = await paste(CY, "pi", "api_key", "sk-ant-api-cy-one", {
      provider: "anthropic",
    });
    const openai = await paste(CY, "pi", "api_key", "sk-test-cy-openai", { provider: "openai" });
    await accounts.setDefault(actor(CY), anthropic.id);
    const on = async (model: string | null) => (await run(CY, "pi", { model }))?.accountId;
    expect(await on("openai/gpt-5")).toBe(openai.id);
    expect(await on("anthropic/claude-sonnet-5-5")).toBe(anthropic.id);
    // No model, or a provider with no account: the default one.
    expect(await on(null)).toBe(anthropic.id);
    expect(await on("xai/grok-4.7")).toBe(anthropic.id);
    await accounts.remove(actor(CY), openai.id);
    await accounts.remove(actor(CY), anthropic.id);
  });

  test("an administrator's account for the workspace runs whoever has none of their own, and stays nobody's own", async () => {
    const forWorkspace = await accounts.createFromSecret(actor(ANA, true), {
      engine: "pi",
      method: "api_key",
      provider: "anthropic",
      secret: "sk-ant-api-workspace-key",
      for: "workspace",
    });
    expect(forWorkspace).toMatchObject({ use: "workspace", engine: "pi" });
    // CY has no account for Pi: the workspace's runs CY, opened as the administrator who connected it.
    expect(await run(CY, "pi")).toMatchObject({
      accountId: forWorkspace.id,
      ownerUserId: ANA,
      env: { ANTHROPIC_API_KEY: "sk-ant-api-workspace-key" },
    });
    // Everyone sees that the workspace covers Pi; nobody lists it as their own, the administrator included.
    for (const who of [CY, ANA]) {
      const listed = await accounts.list(actor(who));
      expect(listed.workspace.map((a) => a.id)).toEqual([forWorkspace.id]);
      expect(listed.accounts.some((a) => a.id === forWorkspace.id)).toBe(false);
    }
    expect((await accounts.list(actor(CY))).mayConnectForWorkspace).toBe(false);
    // A person's own account comes first.
    const own = await paste(CY, "pi", "api_key", "sk-ant-api-cy-own", { provider: "anthropic" });
    expect((await run(CY, "pi"))?.accountId).toBe(own.id);
    await accounts.remove(actor(CY), own.id);
    // Only an administrator connects one, and only an administrator disconnects it.
    await expect(
      accounts.createFromSecret(actor(CY), {
        engine: "pi",
        method: "api_key",
        provider: "anthropic",
        secret: "sk-ant-api-not-allowed",
        for: "workspace",
      }),
    ).rejects.toBeInstanceOf(AccessError);
    await expect(accounts.removeForWorkspace(actor(CY), forWorkspace.id)).rejects.toBeInstanceOf(
      AccessError,
    );
    await accounts.removeForWorkspace(actor(BO, true), forWorkspace.id);
    expect(await run(CY, "pi")).toBeUndefined();
  });

  test("a server for many organizations never runs anyone on its own sign-in", async () => {
    const before = process.env.ZETTA_MODE;
    process.env.ZETTA_MODE = "app";
    try {
      expect(await refused(run(CY, "codex"))).toBe("auth_required");
      expect((await accounts.list(actor(CY))).serverLogin).toBe("off");
    } finally {
      if (before === undefined) delete process.env.ZETTA_MODE;
      else process.env.ZETTA_MODE = before;
    }
  });

  test("the account a person just connected is the one in use; another can take over, and a removed default hands on", async () => {
    const second = await paste(ANA, "claude-code", "api_key", "sk-ant-api-ana", {
      provider: "anthropic",
      label: "  Work key  ",
    });
    expect(second).toMatchObject({ use: "default", label: "Work key" });
    expect((await run(ANA, "claude-code"))?.env).toEqual({ ANTHROPIC_API_KEY: "sk-ant-api-ana" });
    const first = (await accounts.list(actor(ANA))).accounts.find((a) => a.kind === "token")!;
    await accounts.setDefault(actor(ANA), first.id);
    expect((await run(ANA, "claude-code"))?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    await accounts.setDefault(actor(ANA), second.id);
    expect((await run(ANA, "claude-code"))?.env).toEqual({ ANTHROPIC_API_KEY: "sk-ant-api-ana" });
    const uses = async () =>
      (await accounts.list(actor(ANA))).accounts
        .filter((a) => a.engine === "claude-code")
        .map((a) => a.use)
        .sort();
    expect(await uses()).toEqual(["default", "extra"]);
    // Disconnecting it revokes its secret, and the other account is the default again.
    const sealed = (
      await db.select().from(engineAccount).where(eq(engineAccount.id, second.id))
    )[0]!.connectionId!;
    await accounts.remove(actor(ANA), second.id);
    expect(await uses()).toEqual(["default"]);
    expect((await run(ANA, "claude-code"))?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    expect((await connections.byId(actor(ANA), sealed))?.state).toBe("revoked");
  });

  test("an account is its owner's alone: nobody else names it, uses it, chooses it or removes it", async () => {
    const [mine] = (await accounts.list(actor(ANA))).accounts;
    for (const work of [
      () => accounts.setDefault(actor(BO), mine!.id),
      () => accounts.rename(actor(BO), mine!.id, "Mine now"),
      () => accounts.remove(actor(BO), mine!.id),
    ])
      await expect(work()).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      accounts.setChoice(actor(BO), await botRow(teamBot), { accountId: mine!.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await accounts.list(actor(BO))).accounts.some((a) => a.id === mine!.id)).toBe(false);
  });

  test("a bot has one configuration: everyone runs its engine and model, and picks only which of their accounts pays", async () => {
    const team = await botRow(teamBot);
    const boCodex = (await accounts.list(actor(BO))).accounts.find((a) => a.engine === "codex")!;
    // A row of before, when each person could pick an engine and a model: neither is read any more.
    await db
      .insert(botEngine)
      .values({ botId: teamBot, userId: BO, harness: "codex", model: "gpt-5" });
    expect(await accounts.forTurn({ bot: team, userId: BO })).toMatchObject({
      bot: { harness: team.harness, model: team.model },
      payerUserId: BO,
    });
    expect(await accounts.choice(actor(BO), team)).toMatchObject({
      owner: false,
      default: { harness: "claude-code", model: team.model, effort: null },
      accountId: null,
    });
    // The thinking level is the bot's too, and is what everyone reads.
    await db.insert(botClaudeConfig).values({ botId: teamBot, effort: "high" });
    expect((await accounts.choice(actor(BO), team)).default.effort).toBe("high");
    await db.delete(botClaudeConfig).where(eq(botClaudeConfig.botId, teamBot));

    const anaClaude = (await accounts.list(actor(ANA))).accounts[0]!;
    await expect(
      accounts.setChoice(actor(ANA), team, { accountId: boCodex.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Bo's Codex account is not for the engine of this bot.
    await expect(
      accounts.setChoice(actor(BO), team, { accountId: boCodex.id }),
    ).rejects.toMatchObject({ code: "INVALID" });
    expect(await accounts.setChoice(actor(ANA), team, { accountId: anaClaude.id })).toMatchObject({
      accountId: anaClaude.id,
      owner: true,
    });
    await db.delete(botEngine).where(and(eq(botEngine.botId, teamBot), eq(botEngine.userId, BO)));
  });

  test("in a room, a bot set to run on its owner's account does, for everyone; in a chat of their own it is the person's", async () => {
    const room = await botRow(roomBot);
    expect(await accounts.forTurn({ bot: room, userId: BO, room: true })).toMatchObject({
      bot: { harness: "claude-code" },
      payerUserId: ANA,
    });
    const paid = await run(BO, "claude-code", { payerUserId: ANA, botId: roomBot });
    expect(paid).toMatchObject({ ownerUserId: ANA, env: { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } });
    expect((await accounts.forTurn({ bot: room, userId: BO })).payerUserId).toBe(BO);
    // A bot that is not set so stays the asker's, in a room too.
    expect(
      (await accounts.forTurn({ bot: await botRow(teamBot), userId: CY, room: true })).payerUserId,
    ).toBe(CY);
    // Only its owner turns that on.
    await expect(accounts.setShared(actor(BO), room, "asker")).rejects.toBeInstanceOf(AccessError);
    expect(await accounts.setShared(actor(ANA), room, "owner_in_rooms")).toMatchObject({
      sharedAccount: "owner_in_rooms",
    });
    await expect(accounts.setShared(actor(ANA), room, "nobody")).rejects.toMatchObject({
      code: "INVALID",
    });
  });

  test("a Chief that was shared runs on its owner's account in every chat, also for work no chat started", async () => {
    await db.insert(chiefShare).values({ userId: CY, botId: chiefBot, grantedByUserId: ANA });
    const chief = await botRow(chiefBot);
    expect((await accounts.forTurn({ bot: chief, userId: CY })).payerUserId).toBe(ANA);
    // A background job names the bot and not who pays: the same answer.
    expect(await run(CY, "claude-code", { botId: chiefBot })).toMatchObject({ ownerUserId: ANA });
    // The same bot for someone it was not shared with is the asker's to pay.
    expect((await accounts.forTurn({ bot: chief, userId: BO })).payerUserId).toBe(BO);
    // With the server's sign-in off, a person with no account still talks to their shared Chief.
    serverLogin = "off";
    expect((await run(CY, "claude-code", { botId: chiefBot }))?.ownerUserId).toBe(ANA);
    expect(await refused(run(CY, "claude-code", { botId: teamBot }))).toBe("auth_required");
    serverLogin = "allowed";
  });

  test("when the owner is gone from the server, nothing runs on their account, and no other one is tried", async () => {
    active.delete(ANA);
    expect(await refused(run(CY, "claude-code", { payerUserId: ANA, botId: chiefBot }))).toBe(
      "auth_required",
    );
    active.add(ANA);
  });

  test("an administrator sees which engines each person of the workspace has an account for, and can disconnect one", async () => {
    const seen = await accounts.overview(actor(ANA, true));
    const mine = seen.accounts.filter((a) => ALL.includes(a.userId));
    expect(mine.map((a) => [a.userId, a.engine, a.kind]).sort()).toEqual(
      [
        [ANA, "claude-code", "token"],
        [BO, "codex", "api_key"],
      ].sort(),
    );
    // Not what the account is called, whose key it is, or anything of the secret.
    expect(Object.keys(mine[0]!).sort()).toEqual([
      "engine",
      "id",
      "kind",
      "state",
      "use",
      "userId",
    ]);
    await expect(accounts.overview(actor(BO))).rejects.toBeInstanceOf(AccessError);
    // Cy is not in this workspace: an administrator here does not reach their accounts.
    const cys = await paste(CY, "deepseek", "api_key", "sk-deepseek-cy", { provider: "deepseek" });
    await expect(accounts.remove(actor(ANA, true), cys.id, CY)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(accounts.remove(actor(BO), cys.id, CY)).rejects.toBeInstanceOf(AccessError);
    const bos = (await accounts.list(actor(BO))).accounts[0]!;
    expect(await accounts.remove(actor(ANA, true), bos.id, BO)).toEqual({ id: bos.id });
    expect((await accounts.list(actor(BO))).accounts).toEqual([]);
    // The choice that named it follows the default again.
    expect(await accounts.choice(actor(BO), await botRow(teamBot))).toMatchObject({
      accountId: null,
    });
  });

  test("a real turn runs the bot's engine whoever asks, tells the runner who pays, and the trail keeps the account and the payer", async () => {
    type Seen = { harness: string; model: string | null; userId?: string; payerUserId?: string };
    const seen: Seen[] = [];
    const stream = async function* (run: Seen & { onAccount?: (used: object) => void }) {
      seen.push({
        harness: run.harness,
        model: run.model,
        ...(run.userId ? { userId: run.userId } : {}),
        ...(run.payerUserId ? { payerUserId: run.payerUserId } : {}),
      });
      // What the real runner reports once it has asked for the account (chat/harness.ts).
      const used = await accounts.forRun({
        harness: run.harness as never,
        userId: run.userId,
        payerUserId: run.payerUserId,
        botId: undefined,
      });
      run.onAccount?.({
        harness: run.harness,
        ...(used ? { accountId: used.accountId, ownerUserId: used.ownerUserId } : {}),
      });
      yield "ok";
    };
    const chat = createChatService(db, {
      run: createTurnRunner(
        db,
        (async () => "unused") as never,
        stream as never,
        undefined,
        undefined,
        undefined,
        undefined,
        accounts,
      ),
    });
    const say = async (who: string, botId: string) => {
      const conversation = await chat.createConversation(actor(who), botId);
      const { follow } = await chat.startTurn(actor(who), conversation!.id, { content: "hello" });
      for await (const _ of follow()) void _;
      const [row] = await db
        .select()
        .from(auditEvent)
        .where(eq(auditEvent.ownerUserId, who))
        .orderBy(auditEvent.createdAt);
      const rows = await db.select().from(auditEvent).where(eq(auditEvent.ownerUserId, who));
      void row;
      return rows.filter((r) => r.kind === "harness_run").at(-1)!;
    };
    // Bo talks to Ana's team bot: the bot's engine, and with no account of his own the server's sign-in.
    const bos = await say(BO, teamBot);
    const { harness, model } = await botRow(teamBot);
    expect(seen.at(-1)).toEqual({ harness, model, userId: BO, payerUserId: BO });
    expect(bos).toMatchObject({ detail: harness, accountId: null, payerUserId: null });
    // Ana, the owner, runs the bot's own engine on her own account: the trail names the account, and no other payer.
    const anas = await say(ANA, teamBot);
    expect(seen.at(-1)).toMatchObject({ harness: "claude-code", userId: ANA, payerUserId: ANA });
    const anaAccount = (await accounts.list(actor(ANA))).accounts[0]!.id;
    expect(anas).toMatchObject({ detail: "claude-code", accountId: anaAccount, payerUserId: null });
  });

  test("a bot says when its engine is not signed in for a person, who can mend it, and stops saying so once it is", async () => {
    const none = new Map<string, LastRun>();
    const need = async (who: string, botId: string, runs = none) =>
      (await accounts.signInNeeds(who, [teamBot, roomBot, chiefBot], runs)).get(botId) ?? null;
    const refusedNow = () =>
      new Map([
        [teamBot, { outcome: "auth_required", engine: "claude-code", at: new Date() } as LastRun],
      ]);
    const connect = { engine: "claude-code", fix: "connect" } as const;
    const mark = (accountId: string, state: "active" | "signed_out") =>
      db
        .update(engineAccount)
        .set({ state, updatedAt: new Date() })
        .where(eq(engineAccount.id, accountId));

    // Ana has an account. Bo has none: the server's own sign-in covers him, until it is off or it refused his last run.
    expect(await need(ANA, teamBot)).toBeNull();
    expect(await need(BO, teamBot)).toBeNull();
    expect(await need(BO, teamBot, refusedNow())).toEqual(connect);
    serverLogin = "off";
    expect(await need(BO, teamBot)).toEqual(connect);
    expect(await refused(run(BO, "claude-code", { botId: teamBot }))).toBe("auth_required");

    // A token the provider refused stays "active": the last run tells, until the person tries it again or connects another.
    const mine = (await accounts.list(actor(ANA))).accounts.find((a) => a.use === "default")!;
    const runs = refusedNow();
    expect(await need(ANA, teamBot, runs)).toEqual(connect);
    await later(runs); // the account is touched after the run that was refused
    await mark(mine.id, "active");
    expect(await need(ANA, teamBot, runs)).toBeNull();
    // A run refused on another engine (the bot's fallback) says nothing about this one.
    expect(
      await need(
        ANA,
        teamBot,
        new Map([[teamBot, { outcome: "auth_required", engine: "codex", at: new Date() }]]),
      ),
    ).toBeNull();

    // On her own computer the engine there signs in: no account here matters, only what the last run said.
    await db.insert(botPlacement).values({ botId: teamBot, deviceId: null, ownerUserId: ANA });
    expect(await need(ANA, teamBot)).toBeNull();
    expect(await need(ANA, teamBot, refusedNow())).toEqual({
      engine: "claude-code",
      fix: "computer",
    });
    await db.delete(botPlacement).where(eq(botPlacement.botId, teamBot));

    // Signed out: Ana mends it. Cy talks to Ana's shared Chief on Ana's account, so only Ana can.
    await mark(mine.id, "signed_out");
    expect(await need(ANA, teamBot)).toEqual(connect);
    expect(await refused(run(ANA, "claude-code", { botId: teamBot }))).toBe("auth_required");
    expect(await need(CY, chiefBot)).toEqual({ engine: "claude-code", fix: "owner" });
    await mark(mine.id, "active");
    expect(await need(CY, chiefBot)).toBeNull();

    // The bot names an account of the workspace that stopped working: another account of Ana's would not be used.
    const shared = await accounts.createFromSecret(actor(ANA, true), {
      engine: "claude-code",
      method: "token",
      secret: TOKEN,
      for: "workspace",
    });
    await accounts.setChoice(actor(ANA), await botRow(teamBot), { accountId: shared.id });
    await mark(shared.id, "signed_out");
    expect(await need(ANA, teamBot)).toEqual({ engine: "claude-code", fix: "choose_account" });
    expect(await need(ANA, roomBot)).toBeNull();
    await accounts.removeForWorkspace(actor(ANA, true), shared.id);
    expect(await need(ANA, teamBot)).toBeNull();
    serverLogin = "allowed";
  });

  test("the status of a bot follows its account: red while signed out, available again once connected", async () => {
    const status = async () =>
      (
        await loadBotStatus(
          db,
          CY,
          [{ id: teamBot, harness: "claude-code" }],
          createLiveBots(),
          { "claude-code": "Claude Code" },
          accounts.signInNeeds,
        )
      )[0]!;
    await db.insert(auditEvent).values({
      ownerUserId: CY,
      kind: "harness_run",
      botId: teamBot,
      outcome: "auth_required",
      detail: "claude-code",
    });
    expect(await status()).toMatchObject({
      status: "error",
      reason: "Not signed in to Claude Code",
      signIn: { engine: "claude-code", fix: "connect" },
    });
    const mine = await paste(CY, "claude-code", "token", TOKEN);
    expect(await status()).toMatchObject({ status: "available", signIn: null });
    await accounts.remove(actor(CY), mine.id);
  });

  describe("a guided sign-in", () => {
    const sign = (cli: ReturnType<typeof scripted>, limitMs?: number) =>
      createSignIns({
        accounts,
        resolve: (name) => `/bin/${name}`,
        spawn: cli.spawn as never,
        ...(limitMs ? { limitMs } : {}),
      });

    test("Claude Code: the link is shown, the pasted code is passed on, and the token becomes a sealed account", async () => {
      const cli = scripted();
      const signIns = sign(cli);
      const started = await signIns.start(actor(BO), "claude-code", "subscription");
      expect(started).toMatchObject({ state: "starting", url: null, input: "code" });
      // Only the CLI's own command, in a terminal, with a short environment and a folder of its own.
      expect(cli.started[0]!.argv).toEqual(["/bin/claude", "setup-token"]);
      expect(cli.started[0]!.terminal).toBe(true);
      expect(cli.started[0]!.env.CLAUDE_CONFIG_DIR).toContain("zetta-sign-in-");
      expect(Object.keys(cli.started[0]!.env).some((k) => /SECRET|DATABASE|ZETTA_/.test(k))).toBe(
        false,
      );
      cli.say(
        "\x1b[1mBrowser didn't open? Use the URL below\x1b[0m https://claude.ai/oauth/authorize?abc123 Paste code here if prompted",
      );
      expect(signIns.get(actor(BO), started.id)).toMatchObject({
        state: "waiting",
        url: "https://claude.ai/oauth/authorize?abc123",
      });
      // Someone else cannot read it or type into it.
      expect(() => signIns.get(actor(ANA), started.id)).toThrow("That sign-in is over");
      expect(() => signIns.input(actor(ANA), started.id, "x")).toThrow();
      signIns.input(actor(BO), started.id, "  the-code#state\r\nrm -rf /\x03 ");
      expect(cli.typed).toEqual(["the-code#staterm -rf /"]);
      // A terminal sends what it draws in pieces, and the first piece already looks like a token.
      cli.say(` Your OAuth token (valid for 1 year): ${TOKEN.slice(0, 40)}`);
      cli.say(`${TOKEN.slice(40)}\x1b[3`);
      cli.say("9m Store this token securely.");
      const done = await over(() => signIns.get(actor(BO), started.id));
      expect(done).toMatchObject({ state: "done" });
      expect(JSON.stringify(done)).not.toContain(TOKEN);
      expect(cli.killed()).toBe(true);
      expect(existsSync(cli.started[0]!.env.CLAUDE_CONFIG_DIR!)).toBe(false);
      const mine = (await accounts.list(actor(BO))).accounts.find((a) => a.id === done.accountId);
      expect(mine).toMatchObject({
        engine: "claude-code",
        kind: "token",
        state: "active",
        use: "default",
      });
      expect((await run(BO, "claude-code"))?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    });

    test("Codex: a link and a code are shown, nothing is typed, and the CLI's own sign-in becomes the account", async () => {
      const cli = scripted();
      const signIns = sign(cli);
      const started = await signIns.start(actor(BO), "codex", "subscription");
      const env = cli.started[0]!.env;
      expect(cli.started[0]).toMatchObject({
        argv: ["/bin/codex", "login", "--device-auth"],
        terminal: false,
      });
      const pending = (
        await db.select().from(engineAccount).where(eq(engineAccount.ownerUserId, BO))
      ).find((a) => a.state === "pending")!;
      expect(env.CODEX_HOME).toBe(accountFolder(pending.id));
      // Not an account yet: no run uses it and the list does not show it.
      expect(await run(BO, "codex")).toBeUndefined();
      expect((await accounts.list(actor(BO))).accounts.some((a) => a.id === pending.id)).toBe(
        false,
      );
      cli.say(
        "1. Open this link\n   https://auth.openai.com/codex/device\n2. Enter this one-time code\n   AB12-CD345\n",
      );
      expect(signIns.get(actor(BO), started.id)).toMatchObject({
        state: "waiting",
        url: "https://auth.openai.com/codex/device",
        code: "AB12-CD345",
        input: "none",
      });
      expect(() => signIns.input(actor(BO), started.id, "AB12-CD345")).toThrow(
        "not waiting for a code",
      );
      cli.end(0);
      expect(await over(() => signIns.get(actor(BO), started.id))).toMatchObject({
        state: "done",
        accountId: pending.id,
      });
      // The CLI itself was asked whether it is signed in, in the account's folder.
      expect(cli.started[1]).toMatchObject({ argv: ["/bin/codex", "login", "status"] });
      expect(cli.started[1]!.env.CODEX_HOME).toBe(accountFolder(pending.id));
      const used = await run(BO, "codex");
      expect(used).toEqual({
        accountId: pending.id,
        ownerUserId: BO,
        env: {},
        folder: { path: accountFolder(pending.id), variable: "CODEX_HOME", shared: ["auth.json"] },
      });
      const state = async () =>
        (await accounts.list(actor(BO))).accounts.find((a) => a.id === pending.id)?.state;
      // A run says it is refused, which on its own proves nothing: the CLI is asked, and while its sign-in holds nothing changes.
      const asked = cli.started.length;
      await signIns.recheck(pending.id);
      expect(cli.started.slice(asked).map((s) => s.argv.join(" "))).toEqual([
        "/bin/codex login status",
      ]);
      expect(await state()).toBe("active");
      // Later the CLI says the sign-in is gone: the account is marked, and the person is told to sign in again. Their runs do not
      // quietly move to the server's own sign-in, which is someone else's subscription.
      cli.answer("Not logged in");
      await signIns.recheck(pending.id);
      expect(await state()).toBe("signed_out");
      expect(await refused(run(BO, "codex"))).toBe("auth_required");
      // A marked account is not asked again on every refused run.
      const after = cli.started.length;
      await signIns.recheck(pending.id);
      expect(cli.started.length).toBe(after);
      // Signed in again: checking puts it back to work.
      cli.answer("Logged in using ChatGPT");
      expect(await signIns.check({ id: pending.id, engine: "codex", provider: null })).toBe(true);
      expect(await state()).toBe("active");
      expect((await run(BO, "codex"))?.accountId).toBe(pending.id);
      await accounts.remove(actor(BO), pending.id);
      expect(existsSync(accountFolder(pending.id))).toBe(false);
    });

    test("a code Claude refuses ends the sign-in with the reason, instead of waiting forever", async () => {
      const cli = scripted();
      const signIns = createSignIns({
        accounts,
        resolve: (n) => `/bin/${n}`,
        spawn: cli.spawn as never,
      });
      const started = await signIns.start(actor(CY), "claude-code", "subscription");
      cli.say("https://claude.ai/oauth/authorize?code=true Paste code here if prompted >");
      signIns.input(actor(CY), started.id, "a-code");
      cli.say(" OAuth error: That code wasn't accepted. Press Enter to retry.");
      const ended = await over(() => signIns.get(actor(CY), started.id));
      expect(ended.state).toBe("failed");
      expect(ended.message).toContain("did not accept that code");
      expect(cli.killed()).toBe(true);
    });

    const forAll = (who: string, engine: string, provider: string, secret: string) =>
      accounts.createFromSecret(actor(who, true), {
        engine,
        method: engine === "claude-code" ? "token" : "api_key",
        ...(engine === "claude-code" ? {} : { provider }),
        secret,
        for: "workspace",
      });
    const useOf = async (id: string) =>
      (await accounts.list(actor(CY))).workspace.find((a) => a.id === id)?.use;

    test("a workspace holds several accounts; one is in use, and only an administrator picks it", async () => {
      const first = await forAll(ANA, "pi", "anthropic", "sk-ant-api-ws-first");
      const second = await forAll(BO, "pi", "openai", "sk-test-ws-second-openai");
      const third = await forAll(ANA, "pi", "anthropic", "sk-ant-api-ws-third");
      expect([first.use, second.use, third.use]).toEqual([
        "workspace",
        "workspace_extra",
        "workspace_extra",
      ]);
      expect(third.label).toBe("Anthropic key 2");
      const on = async (model: string | null) => (await run(CY, "pi", { model }))?.accountId;
      // The one in use; for Pi, one of the model's provider.
      expect(await on(null)).toBe(first.id);
      expect(await on("openai/gpt-5")).toBe(second.id);
      expect(await on("anthropic/claude-sonnet-5-5")).toBe(first.id);

      await expect(accounts.setWorkspaceDefault(actor(CY), third.id)).rejects.toBeInstanceOf(
        AccessError,
      );
      // Whoever connected it cannot turn it into an account of their own.
      await expect(accounts.setDefault(actor(BO), second.id)).rejects.toThrow("of the workspace");
      await accounts.setWorkspaceDefault(actor(BO, true), third.id);
      expect(await on(null)).toBe(third.id);
      // Removing the one in use hands its place to the oldest working spare.
      await accounts.removeForWorkspace(actor(BO, true), third.id);
      expect(await useOf(first.id)).toBe("workspace");

      // The one in use stops working: no spare is billed in its place. The next account connected takes the place.
      await accounts.markChecked(first.id, false);
      expect(await on(null)).toBeUndefined();
      const fresh = await forAll(ANA, "pi", "google", "sk-test-ws-fresh-google");
      expect(fresh.use).toBe("workspace");
      expect(await useOf(first.id)).toBe("workspace_extra");
      await accounts.markChecked(first.id, true);
      expect(await on(null)).toBe(fresh.id);
      for (const { id } of [first, second, fresh])
        await accounts.removeForWorkspace(actor(BO, true), id);
    });

    test("a bot's owner puts it on one account for everyone, theirs or the workspace's; nobody else can", async () => {
      const shared = await forAll(BO, "claude-code", "", "sk-ant-oat01-ws-for-the-bot-000000");
      const own = await paste(ANA, "claude-code", "token", "sk-ant-oat01-owner-own-0000000000", {
        label: "Owner's own",
      });
      const team = await botRow(teamBot);
      const on = async (userId: string, botId = teamBot) =>
        (await run(userId, "claude-code", { botId }))?.accountId;
      // Not the owner: not even an administrator names a workspace account for a bot.
      await expect(
        accounts.setChoice(actor(BO, true), team, { accountId: shared.id }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      await accounts.setChoice(actor(ANA), team, { accountId: shared.id });
      expect(await on(ANA)).toBe(shared.id);
      // Until the owner shares it, others still run on their own side: Bo has no account here, so the workspace's one in use.
      expect((await accounts.forTurn({ bot: team, userId: BO })).payerUserId).toBe(BO);

      await accounts.setChoice(actor(ANA), team, { accountId: own.id });
      await accounts.setShared(actor(ANA), team, "everyone");
      const everyone = await botRow(teamBot);
      expect(await accounts.forTurn({ bot: everyone, userId: BO })).toMatchObject({
        bot: { harness: "claude-code" },
        payerUserId: ANA,
      });
      expect((await accounts.choice(actor(BO), everyone)).ownerPays).toBe(true);
      expect(await on(BO)).toBe(own.id);

      // The bot names a workspace account that stops working: refused, never moved to the owner's own.
      await accounts.setChoice(actor(ANA), everyone, { accountId: shared.id });
      expect(await on(BO)).toBe(shared.id);
      await accounts.markChecked(shared.id, false);
      expect(await refused(on(BO))).toBe("auth_required");
      expect(await refused(on(ANA))).toBe("auth_required");

      await accounts.setShared(actor(ANA), everyone, "asker");
      await accounts.setChoice(actor(ANA), await botRow(teamBot), { accountId: null });
      await accounts.removeForWorkspace(actor(BO, true), shared.id);
      await accounts.remove(actor(ANA), own.id);
    });

    test("a sign-in that is cancelled, fails or takes too long leaves no account and no folder", async () => {
      const count = async () =>
        (await db.select().from(engineAccount).where(eq(engineAccount.ownerUserId, CY))).length;
      const before = await count();
      // Cancelled by the person.
      let cli = scripted();
      let signIns = sign(cli);
      let started = await signIns.start(actor(CY), "codex", "subscription");
      const folder = cli.started[0]!.env.CODEX_HOME!;
      expect(existsSync(folder)).toBe(true);
      signIns.cancel(actor(CY), started.id);
      await tick();
      expect(signIns.get(actor(CY), started.id).state).toBe("cancelled");
      expect(cli.killed()).toBe(true);
      expect(existsSync(folder)).toBe(false);
      // The CLI ended and says it is not signed in.
      cli = scripted();
      cli.answer("Not logged in");
      signIns = sign(cli);
      started = await signIns.start(actor(CY), "codex", "subscription");
      cli.end(0);
      expect(await over(() => signIns.get(actor(CY), started.id))).toMatchObject({
        state: "failed",
      });
      // Claude Code's command ended with no token.
      cli = scripted();
      signIns = sign(cli);
      started = await signIns.start(actor(CY), "claude-code", "subscription");
      cli.end(1);
      await tick();
      expect(signIns.get(actor(CY), started.id).state).toBe("failed");
      // Nobody finished it in time.
      cli = scripted();
      signIns = sign(cli, 20);
      started = await signIns.start(actor(CY), "codex", "subscription");
      await new Promise((r) => setTimeout(r, 80));
      expect(signIns.get(actor(CY), started.id)).toMatchObject({ state: "failed" });
      expect(cli.killed()).toBe(true);
      expect(await count()).toBe(before);
    });

    test("where bot runs happen in containers, the sign-in runs in that image with only the account's folder of the server", async () => {
      const cli = scripted();
      const removed: string[] = [];
      const signIns = createSignIns({
        accounts,
        // Nothing is installed on the server itself.
        resolve: () => null,
        spawn: cli.spawn as never,
        removeContainer: (bin, name) => void removed.push(`${bin} ${name}`),
        container: () =>
          ({
            bin: "/usr/bin/podman",
            image: "zetta-harness:test",
            network: "bridge",
            memory: "1g",
            cpus: "1",
            pids: 128,
            engine: "podman",
          }) as never,
      });
      const started = await signIns.start(actor(CY), "codex", "subscription");
      const pending = (
        await db.select().from(engineAccount).where(eq(engineAccount.ownerUserId, CY))
      ).find((a) => a.state === "pending")!;
      const { argv, env } = cli.started[0]!;
      const line = argv.join(" ");
      expect(argv.slice(0, 5)).toEqual(["/usr/bin/podman", "run", "--rm", "-i", "--name"]);
      // Named like a bot run's container, so the cleanup at boot takes it too.
      const name = argv[5]!;
      expect(name).toStartWith(`${containerPrefix("run")}sign-in-`);
      expect(line).toContain(`-v ${accountFolder(pending.id)}:/zetta-account:rw`);
      expect(line).toContain("-e CODEX_HOME=/zetta-account");
      expect(line).toEndWith("zetta-harness:test codex login --device-auth");
      // Thrown away, with no privilege and nothing else of the server mounted.
      expect(line).toContain("--cap-drop=ALL");
      expect(argv.filter((word) => word === "-v")).toHaveLength(1);
      // The container client gets what it needs to reach its engine, and none of the sign-in's own variables.
      expect(Object.keys(env).sort()).toEqual(
        ["DOCKER_HOST", "HOME", "PATH"].filter((name) => name in env).sort(),
      );
      expect(removed).toEqual([]);
      signIns.cancel(actor(CY), started.id);
      await tick();
      // Ending the client is not enough: the container is removed.
      expect(removed).toEqual([`/usr/bin/podman ${name}`]);
      await tick();
      // Claude Code draws a screen: its container gets a terminal.
      const claude = await signIns.start(actor(CY), "claude-code", "subscription");
      expect(cli.started.at(-1)!.argv.slice(0, 5)).toEqual([
        "/usr/bin/podman",
        "run",
        "--rm",
        "-i",
        "-t",
      ]);
      expect(cli.started.at(-1)!.argv.join(" ")).toContain("-e CLAUDE_CONFIG_DIR=/zetta-account");
      signIns.cancel(actor(CY), claude.id);
      await tick();
    });

    test("only a way the engine offers starts, and only when the engine is on the server", async () => {
      const cli = scripted();
      await expect(sign(cli).start(actor(CY), "pi", "api_key")).rejects.toMatchObject({
        code: "INVALID",
      });
      await expect(sign(cli).start(actor(CY), "codex", "nothing")).rejects.toMatchObject({
        code: "INVALID",
      });
      const missing = createSignIns({ accounts, resolve: () => null, spawn: cli.spawn as never });
      await expect(missing.start(actor(CY), "codex", "subscription")).rejects.toMatchObject({
        code: "UNAVAILABLE",
      });
      expect(cli.started).toEqual([]);
    });
  });

  test("each bot a person sees is matched to the account a run for them would use, and the rest say why", async () => {
    const make = async (name: string, harness: string) =>
      (
        await db
          .insert(bot)
          .values({
            ownerUserId: ANA,
            kind: "specialist",
            visibility: "team",
            name,
            slug: `${name}-${tag}`,
            harness: harness as never,
          })
          .returning({ id: bot.id })
      )[0]!.id;
    const codexBot = await make("ea-limits-codex", "codex");
    const fixtureBot = await make("ea-limits-fixture", "fixture");
    const pasted = await paste(BO, "claude-code", "token", TOKEN);
    const visible = [
      { id: teamBot, name: "Team" },
      { id: roomBot, name: "Room" },
      { id: codexBot, name: "Codex" },
      { id: fixtureBot, name: "Fixture" },
    ];
    // The same choice a run makes is the one the report shows.
    const used = (await run(BO, "claude-code", { botId: teamBot }))!.accountId;
    const lend = async (login: "allowed" | "off") => {
      serverLogin = login;
      return accounts.limitTargetsForBots(actor(BO), visible);
    };
    const lent = await lend("allowed");
    const claude = lent.accounts.find((a) => a.account.id === used)!;
    expect(claude.bots.map((b) => b.name)).toEqual(["Team", "Room"]);
    expect(claude.account).toMatchObject({ engine: "claude-code" });
    expect(JSON.stringify(lent)).not.toContain(TOKEN);
    expect(lent.unmetered.find((b) => b.name === "Fixture")).toMatchObject({
      engine: "fixture",
      reason: "no_limits",
    });
    // More bots do not mean more reads: the page asks for every bot the person sees.
    const readsFor = async (bots: typeof visible) => {
      const query = spyOn(db.$client, "query");
      await accounts.limitTargetsForBots(actor(BO), bots);
      const reads = query.mock.calls.length;
      query.mockRestore();
      return reads;
    };
    expect(await readsFor(visible)).toBe(await readsFor(visible.slice(0, 1)));
    // A bot of an engine BO has no account for runs on the server's own sign-in, or on none when that is off.
    const forCodex = (r: typeof lent) => r.unmetered.find((b) => b.name === "Codex");
    const workspaceCodex = lent.accounts.find((a) => a.account.engine === "codex");
    if (!workspaceCodex) expect(forCodex(lent)?.reason).toBe("server_login");
    if (!workspaceCodex) expect(forCodex(await lend("off"))?.reason).toBe("no_account");
    serverLogin = "allowed";
    // Leave the people and bots as other tests expect them.
    await accounts.remove(actor(BO), pasted.id);
    await db.delete(bot).where(inArray(bot.id, [codexBot, fixtureBot]));
    // Someone who sees none of them gets nothing for them.
    expect(await accounts.limitTargetsForBots(actor(CY), [])).toEqual({
      accounts: [],
      unmetered: [],
    });
  });

  describe("over HTTP", () => {
    const WEB = "http://web.test";
    const cli = scripted();
    const access = createIdentityAccess(
      {
        api: {
          async getSession({ headers }) {
            const userId = headers.get("x-test-user");
            return userId ? { user: { id: userId } } : null;
          },
        },
      },
      async (userId) =>
        ALL.includes(userId) ? { isAdmin: userId === ANA, isRoot: false, workspaceId } : null,
    );
    // The vendor of the limits, standing in: what it was asked and with which token.
    const asked: { url: string; authorization: string | null }[] = [];
    const limits = createAccountLimits({
      fetch: async (url, init) => {
        asked.push({ url, authorization: new Headers(init?.headers).get("authorization") });
        return Response.json({ five_hour: { utilization: 25, resets_at: "2030-01-01T03:00:00Z" } });
      },
    });
    // One app for the whole block: a sign-in lives in the memory of the service that started it.
    let built: ReturnType<typeof createApp> | undefined;
    const app = () =>
      (built ??= createApp({
        auth: {
          handler: () => new Response("n/a"),
          api: { getSession: async () => null },
        } as never,
        engineAccounts: {
          access,
          accounts,
          signIns: createSignIns({
            accounts,
            resolve: (n) => `/bin/${n}`,
            spawn: cli.spawn as never,
          }),
          limits,
          // The bots of this suite that the person may see.
          visibleBots: async () =>
            db
              .select({ id: bot.id, name: bot.name })
              .from(bot)
              .where(inArray(bot.id, [teamBot, roomBot, chiefBot])),
          keyring: transportKeyring,
          botFor: async (who, botId) => {
            const b = await botRow(botId);
            if (!b || (b.ownerUserId !== who.userId && b.visibility !== "team"))
              throw new AccessError("NOT_FOUND");
            return b;
          },
        },
        webOrigin: WEB,
        desktopOrigins: [],
      }));
    const call = async (
      who: string,
      method: string,
      path: string,
      body?: unknown,
      origin = WEB,
    ) => {
      const response = await app().handle(
        new Request(`http://api.test${path}`, {
          method,
          headers: {
            "x-test-user": who,
            ...(origin ? { origin } : {}),
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
      const text = await response.text();
      return { status: response.status, text, json: JSON.parse(text || "{}") as any };
    };

    test("a secret arrives sealed for this person and this engine, and never comes back", async () => {
      const secret = "sk-deepseek-http-key";
      const sealed = await sealedFor(CY, "engine-account.create:hermes", { secret });
      const base = { engine: "hermes", method: "api_key", provider: "deepseek" };
      // In the open, sealed for another engine, or sealed for another person: refused.
      expect((await call(CY, "POST", "/api/engine-accounts/", { ...base, secret })).status).toBe(
        400,
      );
      expect(
        (await call(CY, "POST", "/api/engine-accounts/", { ...base, engine: "pi", sealed })).status,
      ).toBe(400);
      expect((await call(BO, "POST", "/api/engine-accounts/", { ...base, sealed })).status).toBe(
        400,
      );
      expect(
        (await call(CY, "POST", "/api/engine-accounts/", { ...base, sealed }, "http://evil.test"))
          .status,
      ).toBe(403);
      const made = await call(CY, "POST", "/api/engine-accounts/", { ...base, sealed });
      expect(made.status).toBe(201);
      expect(made.json.account).toMatchObject({
        engine: "hermes",
        kind: "api_key",
        provider: "deepseek",
      });
      const listed = await call(CY, "GET", "/api/engine-accounts/");
      expect(listed.status).toBe(200);
      expect(listed.json.items.some((a: { id: string }) => a.id === made.json.account.id)).toBe(
        true,
      );
      expect(listed.json.methods["claude-code"][0]).toMatchObject({ way: "guided" });
      expect(made.text + listed.text).not.toContain(secret);
      expect((await run(CY, "hermes"))?.env).toEqual({ DEEPSEEK_API_KEY: secret });
      expect(
        (await call(BO, "DELETE", `/api/engine-accounts/${made.json.account.id}`)).status,
      ).toBe(404);
      expect(
        (await call(CY, "DELETE", `/api/engine-accounts/${made.json.account.id}`)).status,
      ).toBe(200);
    });

    test("a sign-in is started, read and cancelled by its own person", async () => {
      const started = await call(CY, "POST", "/api/engine-accounts/sign-in", {
        engine: "codex",
        method: "subscription",
      });
      expect(started.status).toBe(201);
      const path = `/api/engine-accounts/sign-in/${started.json.signIn.id}`;
      cli.say("https://auth.openai.com/codex/device code ZZ99-YY888");
      expect((await call(CY, "GET", path)).json.signIn).toMatchObject({
        state: "waiting",
        code: "ZZ99-YY888",
      });
      expect((await call(BO, "GET", path)).status).toBe(404);
      expect((await call(BO, "DELETE", path)).status).toBe(404);
      expect((await call(CY, "POST", `${path}/input`, { text: "ZZ99-YY888" })).status).toBe(400);
      expect((await call(CY, "DELETE", path)).status).toBe(200);
      await tick();
      expect((await call(CY, "GET", path)).json.signIn.state).toBe("cancelled");
    });

    test("which account pays for a bot, and who pays in a room, over HTTP", async () => {
      const mine = await paste(BO, "claude-code", "token", TOKEN);
      const path = `/api/engine-accounts/bots/${teamBot}`;
      const saved = await call(BO, "PUT", path, { accountId: mine.id });
      expect(saved.status).toBe(200);
      expect(saved.json.choice).toMatchObject({ accountId: mine.id, owner: false });
      expect((await call(BO, "GET", path)).json.choice.default).toMatchObject({
        harness: "claude-code",
      });
      // The engine and model are the bot's: nobody sends them here, its owner included.
      for (const who of [BO, ANA])
        for (const more of [{ harness: "pi" }, { harness: null }, { model: "gpt-5" }])
          expect((await call(who, "PUT", path, { accountId: null, ...more })).status).toBe(400);
      // A private bot of someone else is not there to choose for.
      expect((await call(BO, "GET", `/api/engine-accounts/bots/${chiefBot}`)).status).toBe(404);
      expect(
        (await call(BO, "PUT", `${path}/shared`, { sharedAccount: "owner_in_rooms" })).status,
      ).toBe(404);
      expect(
        (await call(ANA, "PUT", `${path}/shared`, { sharedAccount: "owner_in_rooms" })).json,
      ).toMatchObject({
        sharedAccount: "owner_in_rooms",
      });
      expect((await call(BO, "GET", "/api/engine-accounts/people")).status).toBe(403);
      expect((await call(ANA, "GET", "/api/engine-accounts/people")).status).toBe(200);
      // Both lists are pages. A person's own list is theirs only, with the rest of the answer on every page.
      const get = (who: string) => (path: string) =>
        app().handle(new Request(`http://api.test${path}`, { headers: { "x-test-user": who } }));
      const bos = await expectPage<{ id: string }>(get(BO), "/api/engine-accounts/");
      expect(bos.map((a) => a.id)).toEqual(
        (await accounts.list(actor(BO))).accounts.map((a) => a.id),
      );
      expect(bos.map((a) => a.id)).toContain(mine.id);
      const anas = await expectPage<{ id: string }>(get(ANA), "/api/engine-accounts/");
      expect(anas.map((a) => a.id)).not.toContain(mine.id);
      const page = await call(BO, "GET", "/api/engine-accounts/?limit=1");
      expect(Object.keys(page.json).sort()).toEqual([
        "items",
        "mayConnectForWorkspace",
        "methods",
        "nextCursor",
        "runtime",
        "sealed",
        "serverLogin",
        "workspace",
      ]);
      const everyone = await expectPage<{ id: string; userId: string }>(
        get(ANA),
        "/api/engine-accounts/people",
      );
      expect(everyone.map((a) => a.id)).toContain(mine.id);
      expect(
        (await call(ANA, "DELETE", `/api/engine-accounts/people/${BO}/${mine.id}`)).status,
      ).toBe(200);
    });

    test("an account's limits are read from its vendor for its person only, and no secret comes back", async () => {
      const mine = await paste(CY, "claude-code", "token", TOKEN);
      const key = await paste(CY, "deepseek", "api_key", "sk-deepseek-limits-key", {
        provider: "deepseek",
      });
      asked.length = 0;
      const got = await call(CY, "GET", "/api/engine-accounts/limits");
      expect(got.status).toBe(200);
      expect(got.text).not.toContain(TOKEN);
      expect(got.text).not.toContain("sk-deepseek-limits-key");
      expect(got.json.nextCursor).toBeNull();
      const byId = new Map<string, any>(got.json.items.map((i: any) => [i.account.id, i]));
      expect(byId.get(mine.id).limits).toMatchObject({
        accountId: mine.id,
        state: "ok",
        windows: [{ id: "five_hour", meter: "metered", usedPercent: 25 }],
      });
      // A key is billed per use: the vendor is not asked.
      expect(byId.get(key.id).limits.state).toBe("per_use");
      // Every Claude token of the person is asked once, with that token and nothing else.
      const tokens = got.json.items.filter(
        (i: any) => i.account.engine === "claude-code" && i.account.kind === "token",
      ).length;
      expect(asked).toHaveLength(tokens);
      expect(asked[0]).toEqual({
        url: "https://api.anthropic.com/api/oauth/usage",
        authorization: `Bearer ${TOKEN}`,
      });
      // Read again at once: the reading is kept. Refresh asks the vendor again, from a page of this site only.
      await call(CY, "GET", "/api/engine-accounts/limits");
      expect(asked).toHaveLength(tokens);
      expect(
        (await call(CY, "POST", "/api/engine-accounts/limits/refresh", {}, "http://evil.test"))
          .status,
      ).toBe(403);
      expect((await call(CY, "POST", "/api/engine-accounts/limits/refresh", {})).status).toBe(200);
      expect(asked).toHaveLength(tokens * 2);
      // The engines with bots and no account are named, so a missing account is never silent.
      expect(got.json.uncovered.some((u: any) => u.engine === "claude-code")).toBe(false);
      const none = await call(BO, "GET", "/api/engine-accounts/limits");
      const runsOnServer = (await run(BO, "claude-code", { botId: teamBot })) === undefined;
      expect(none.json.uncovered.find((u: any) => u.engine === "claude-code")).toEqual(
        runsOnServer
          ? {
              engine: "claude-code",
              reason: "server_login",
              bots: expect.arrayContaining(["ea-team"]),
            }
          : undefined,
      );
      // Another person never sees the account.
      const theirs = await call(BO, "GET", "/api/engine-accounts/limits");
      expect(theirs.json.items.map((i: any) => i.account.id)).not.toContain(mine.id);
      expect((await call(ANA, "GET", "/api/engine-accounts/limits?limit=1")).status).toBe(200);
      expect((await call(CY, "GET", "/api/engine-accounts/limits?limit=0")).status).toBe(400);
    });
  });
});
