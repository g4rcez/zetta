// An app update is compared with the approved version. Stand-in model and stand-in host runner: no real code runs, no network.
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createAppAuthor } from "./author";
import { createApps } from "./service";
import { createIdentityAccess, issueBackgroundActor } from "../identity/access";
import { world } from "../integrations/plugins/test-world";
import { createPlayground } from "../playground/service";
import type { RunSpec } from "../playground/types";
import { createChatService } from "../chat/service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const USER = `appupd-${uuidv7()}`;
const PAGE = `<!doctype html><html><head><title>Clock</title></head><body><h1>now</h1></body></html>`;
const BACKEND = `import { defineApp, query, t } from "zetta-app";
export default defineApp({ tools: { greet: query({ description: "Say hello", input: t.object({}) }, async () => ({ message: "hi" })) } });`;
const fence = (kind: string, args: object) =>
  `\`\`\`zetta:${kind}\n${JSON.stringify(args)}\n\`\`\``;

suite("a bot edits an app's playground, then publishes with only a note", () => {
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
  // The stand-in host runner: it records what it was asked to run and runs nothing.
  const hostRuns: RunSpec[] = [];
  const fakeHost = async (spec: RunSpec) => {
    hostRuns.push(spec);
    return {
      status: "ok" as const,
      exitCode: 0,
      stdout: "",
      stderr: "",
      truncated: false,
      outputs: [],
      runtimeVersion: "fake",
      result: JSON.stringify({ sdk: 1, tools: [], accounts: {} }),
    };
  };
  const apps = createApps(db, { runners: { host: fakeHost } });
  const playgrounds = createPlayground(db, { runners: { host: fakeHost } });
  const appAuthor = createAppAuthor({ apps, playgrounds });
  let script: string[] = [];
  const fakeRun = Object.assign(async () => ({ text: script.shift() ?? "done", stopped: false }), {
    stream: async function* () {
      yield script.shift() ?? "done";
    },
  });
  const { plugins } = world();
  const chat = createChatService(db, {
    run: fakeRun as never,
    mcp: {
      plugins,
      openScope: () => undefined,
      runConfig: async () => undefined,
      tokenOf: async () => undefined,
      isBound: async () => false,
    } as never,
    backgroundActor: (userId) => issueBackgroundActor(lookup, userId),
    playground: playgrounds,
    appAuthor,
  });
  const server = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await server.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "x-test-user": USER,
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

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values({
      id: USER,
      name: USER,
      email: `${USER}@example.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db
      .insert(membership)
      .values({ userId: USER, status: "active" as const, joinedAt: now, updatedAt: now });
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [USER]);
  });

  /** One app with a page only, and a bot with NO code access; the bot then edits the app's playground and asks for an update. */
  const scenario = async (name: string, sameReply: boolean) => {
    const actor = (await issueBackgroundActor(lookup, USER))!;
    const b = (await call("POST", "/api/bots", { name: `Bot ${name}` })).json.bot as { id: string };
    await db.$client.query(
      "update bot set onboarded = true, code_access = false, harness = 'claude-code' where id = $1",
      [b.id],
    );
    const made = await appAuthor.run(
      actor,
      { action: "create", title: name, files: [{ path: "ui/index.html", content: PAGE }] } as never,
      { botId: b.id },
    );
    expect(made.status).toBe("published");
    const [appRow] = await rows(
      "select id, slug, source_playground_id from app where owner_user_id = $1 and name = $2",
      [USER, name],
    );
    const before = hostRuns.length;
    const conv = (await call("POST", "/api/conversations", { botId: b.id })).json.conversation
      .id as string;
    const edit = fence("playground", {
      action: "edit",
      id: appRow.source_playground_id,
      language: "typescript",
      runner: "host",
      entry: "index.ts",
      files: [
        { path: "ui/index.html", content: PAGE },
        { path: "index.ts", content: BACKEND },
      ],
    });
    const update = fence("app", { action: "update", app: appRow.slug, note: "small fix" });
    script = sameReply ? [`${edit}\n${update}`, "Done."] : [edit, update, "Done."];
    await call("POST", `/api/conversations/${conv}/messages`, { content: "tidy my app" });
    const versions = await rows("select count(*)::int as n from app_version where app_id = $1", [
      appRow.id,
    ]);
    const pending = await rows(
      "select kind from config_proposal where proposed_by_bot_id = $1 and status = 'pending'",
      [b.id],
    );
    const files = await rows("select path from playground_file where playground_id = $1", [
      appRow.source_playground_id,
    ]);
    return {
      hostRuns: hostRuns.length - before,
      versions: versions[0].n as number,
      cards: pending.map((p: any) => p.kind as string),
      backendInPlayground: files.some((f: any) => f.path === "index.ts"),
    };
  };

  test("backend code added through the playground, then a note-only update, must not run on the host or publish without a card", async () => {
    const r = await scenario("ClockSame", true);
    // What author.ts promises: a changed backend on the host runner waits for the person's card, and nothing runs first.
    expect(r.hostRuns).toBe(0);
    expect(r.cards.length).toBeGreaterThanOrEqual(1);
  });

  test("the same two blocks in separate replies (tool output seen in between) are held for a card", async () => {
    const r = await scenario("ClockSplit", false);
    expect(r.hostRuns).toBe(0);
    expect(r.cards.length).toBeGreaterThanOrEqual(1);
  });

  /** An app whose backend was approved and published (the person said yes), with the author that publishes it. */
  const approvedApp = async (name: string, author = appAuthor) => {
    const actor = (await issueBackgroundActor(lookup, USER))!;
    const b = (await call("POST", "/api/bots", { name: `Bot ${name}` })).json.bot as { id: string };
    await db.$client.query("update bot set onboarded = true where id = $1", [b.id]);
    const made = await author.run(
      actor,
      {
        action: "create",
        title: name,
        files: [
          { path: "ui/index.html", content: PAGE },
          { path: "index.ts", content: BACKEND },
        ],
      } as never,
      { botId: b.id },
      true,
    );
    expect(made.status).toBe("published");
    const [row] = await rows(
      "select id, slug, source_playground_id from app where owner_user_id = $1 and name = $2",
      [USER, name],
    );
    const versions = async () =>
      (await rows("select count(*)::int as n from app_version where app_id = $1", [row.id]))[0]
        .n as number;
    return {
      actor,
      bot: b.id,
      slug: row.slug as string,
      playgroundId: row.source_playground_id as string,
      versions,
    };
  };

  test("a page-only update, with the backend equal to the approved one, publishes with no card", async () => {
    const { actor, bot, slug, versions } = await approvedApp("PageOnly");
    const r = await appAuthor.run(
      actor,
      {
        action: "update",
        app: slug,
        note: "new page",
        files: [{ path: "ui/index.html", content: PAGE.replace("now", "later") }],
      } as never,
      { botId: bot },
    );
    expect(r.status).toBe("published");
    expect(await versions()).toBe(2);
  });

  test("an update after the backend was edited and put back to the approved text publishes with no card", async () => {
    const { actor, bot, slug, playgroundId, versions } = await approvedApp("EditRevert");
    const edit = async (content: string) => {
      const p = await playgrounds.get(actor, playgroundId);
      await playgrounds.update(actor, playgroundId, p.version, {
        files: [
          { path: "ui/index.html", content: PAGE },
          { path: "index.ts", content },
        ],
      });
    };
    await edit(`${BACKEND}\n// scratch`);
    await edit(BACKEND);
    const r = await appAuthor.run(
      actor,
      { action: "update", app: slug, note: "same code" } as never,
      {
        botId: bot,
      },
    );
    expect(r.status).toBe("published");
    expect(await versions()).toBe(2);
  });

  test("an update after the backend was edited waits for a card that lists the changed file, and publishes nothing", async () => {
    const { actor, bot, slug, playgroundId, versions } = await approvedApp("EditedBackend");
    const p = await playgrounds.get(actor, playgroundId);
    await playgrounds.update(actor, playgroundId, p.version, {
      files: [
        { path: "ui/index.html", content: PAGE },
        { path: "index.ts", content: `${BACKEND}\n// changed after approval` },
      ],
    });
    const before = hostRuns.length;
    const r = await appAuthor.run(
      actor,
      { action: "update", app: slug, note: "note only" } as never,
      {
        botId: bot,
      },
    );
    expect(r.status).toBe("needs_approval");
    if (r.status === "needs_approval") expect(r.files).toEqual(["index.ts"]);
    expect(hostRuns.length - before).toBe(0);
    expect(await versions()).toBe(1);
  });

  test("the same backend moved from a container to the host runner is a change that waits for a card", async () => {
    const withContainer = createApps(db, { runners: { host: fakeHost, container: fakeHost } });
    const author = createAppAuthor({ apps: withContainer, playgrounds });
    const { actor, bot, slug, playgroundId, versions } = await approvedApp("MovedToHost", author);
    const [row] = await rows("select settings from app where slug = $1 and owner_user_id = $2", [
      slug,
      USER,
    ]);
    expect(row.settings.runner).toBe("container");
    const p = await playgrounds.get(actor, playgroundId);
    await playgrounds.update(actor, playgroundId, p.version, { runner: "host" } as never);
    const before = hostRuns.length;
    const r = await author.run(actor, { action: "update", app: slug, note: "same code" } as never, {
      botId: bot,
    });
    expect(r.status).toBe("needs_approval");
    expect(hostRuns.length - before).toBe(0);
    expect(await versions()).toBe(1);
  });
});
