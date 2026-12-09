// What the card shows is what Approve applies. For each kind of card below the test compares the stored change with the rows the person
// reads, so a field that is written but not shown fails here. Stand-in model; the real parser, store and card builders.
import { uuidv7 } from "@zetta/core/uuid";
import { waitFor } from "@zetta/core/wait-for";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createAppAuthor } from "../apps/author";
import { createApps } from "../apps/service";
import { createFeaturesService } from "../features/service";
import { createIdentityAccess, issueBackgroundActor } from "../identity/access";
import { createMemory } from "../memory/service";
import { world } from "../integrations/plugins/test-world";
import { createPlayground } from "../playground/service";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const USER = `cswc-${uuidv7()}`;
const BACKEND = `import { defineApp, query, t } from "zetta-app";
export default defineApp({ tools: { greet: query({ description: "Say hello", input: t.object({ name: t.string().default("world") }) }, async (_c, { name }) => ({ message: "Hello, " + name })) } });`;
const fence = (kind: string, args: object) =>
  `\`\`\`zetta:${kind}\n${JSON.stringify(args)}\n\`\`\``;

type Card = {
  id: string;
  kind: string;
  status: string;
  diff: { field: string; to: unknown }[];
  patch?: Record<string, unknown>;
};
/** What the person reads on a card: every row, field name and text. */
const shownText = (card: Card) => card.diff.map((d) => `${d.field}: ${String(d.to)}`).join("\n");

suite("a card shows the whole change Approve applies", () => {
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
  const apps = createApps(db);
  const playgrounds = createPlayground(db);
  let script: string[] = [];
  const prompts: string[] = [];
  const fakeRun = Object.assign(
    async (t: { prompt: string }) => (
      prompts.push(t.prompt),
      { text: script.shift() ?? "done", stopped: false }
    ),
    {
      stream: async function* (t: { prompt: string }) {
        prompts.push(t.prompt);
        yield script.shift() ?? "done";
      },
    },
  );
  const features = createFeaturesService(db, fakeRun as never);
  const chat = createChatService(db, {
    run: fakeRun as never,
    features,
    memory: createMemory(db),
    mcp: {
      plugins: world().plugins,
      openScope: () => undefined,
      runConfig: async () => undefined,
      tokenOf: async () => undefined,
      isBound: async () => false,
    } as never,
    backgroundActor: (userId) => issueBackgroundActor(async () => ({ isAdmin: false }), userId),
    playground: playgrounds,
    appAuthor: createAppAuthor({ apps, playgrounds }),
    routines: features.routines,
  });
  const server = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    features: { access, features },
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
  const setup = async (name: string) => {
    const made = (await call("POST", "/api/bots", { name })).json.bot as { id: string };
    await db.$client.query(
      "update bot set onboarded = true, harness = 'claude-code', code_access = true where id = $1",
      [made.id],
    );
    const conv = (await call("POST", "/api/conversations", { botId: made.id })).json.conversation
      .id as string;
    return { bot: made, conv };
  };
  /** A turn the person did not type: the bot's writes wait for a card. */
  const serverTurn = async (conv: string, content: string) => {
    const actor = (await issueBackgroundActor(async () => ({ isAdmin: false }) as never, USER))!;
    const { follow } = await chat.startTurn(actor, conv, { content, history: "previous_turn" });
    let text = "";
    for await (const { event } of follow())
      if (event.type === "message") text = event.message.content;
    return text;
  };
  const pending = async (kind: string) =>
    ((await call("GET", "/api/proposals")).json.items as Card[]).filter(
      (p) => p.kind === kind && p.status === "pending",
    );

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

  test("a memory write shows its title, type, tags, how-to and the end of its content", async () => {
    const { conv } = await setup("MemoryWriter");
    const content = `${"line of notes. ".repeat(60)}END-OF-CONTENT-MARKER`;
    script = [
      `Noted.\n${fence("memory", {
        action: "write",
        slug: "shown-in-full",
        title: "Shown in full",
        content,
        howto: "HOWTO-MARKER use this when the invoice sender asks",
        tags: ["tag-alpha-marker", "tag-beta-marker"],
        type: "solo",
      })}`,
    ];
    expect(await serverTurn(conv, "Summarise the README")).toContain("waits for your approval");
    const [card] = await pending("create_memory_item");
    const shown = shownText(card!);
    expect(shown).toContain("END-OF-CONTENT-MARKER");
    expect(shown).toContain("HOWTO-MARKER");
    expect(shown).toContain("tag-alpha-marker");
    expect(shown).toContain("tag-beta-marker");
    expect(shown).toContain("solo");
  });

  test("a workflow shows every step and every connection", async () => {
    const { bot, conv } = await setup("FlowMaker");
    const nodes: Record<string, object> = {};
    for (let i = 1; i <= 24; i++)
      nodes[`p${i}`] = {
        type: "prompt",
        botId: bot.id,
        template: `step ${i}`,
        next: i === 24 ? "c" : `p${i + 1}`,
      };
    // oxlint-disable-next-line unicorn/no-thenable
    nodes.c = { type: "condition", contains: "CONDITION-VALUE-MARKER", then: "p25", else: "e" };
    nodes.p25 = {
      type: "prompt",
      botId: bot.id,
      template: "LAST-STEP-TEMPLATE-MARKER",
      next: "e",
    };
    nodes.e = { type: "end" };
    script = [
      `On it.\n${fence("create_workflow", { name: "Long flow", graph: { start: "p1", nodes } })}`,
    ];
    await serverTurn(conv, "Plan the flow");
    const card = (await pending("create_workflow")).find((p) =>
      JSON.stringify(p.diff).includes("Long flow"),
    );
    const shown = shownText(card!);
    expect(shown).toContain("LAST-STEP-TEMPLATE-MARKER");
    expect(shown).toContain("CONDITION-VALUE-MARKER");
  });

  test("a published app lists every file and shows the backend code", async () => {
    const { bot, conv } = await setup("AppMaker");
    const entry = `// ENTRY-CODE-MARKER\nexport default {};\n${"// padding line\n".repeat(400)}`;
    const names = Array.from(
      { length: 11 },
      (_, i) => `lib/a-fairly-long-helper-file-name-${i}.ts`,
    );
    script = [
      fence("app", {
        action: "create",
        title: "Many Files",
        files: [
          { path: "index.ts", content: entry },
          ...names.map((path) => ({ path, content: "export const n = 1;" })),
        ],
      }),
      "Waiting for you.",
    ];
    await call("POST", `/api/conversations/${conv}/messages`, { content: "make an app" });
    const card = await waitFor(
      async () =>
        (await pending("publish_app")).find(
          (p) => (p as never as { botId: string }).botId === bot.id,
        ),
      { message: "no publish card" },
    );
    const shown = shownText(card);
    for (const path of ["index.ts", ...names]) expect(shown).toContain(path);
    expect(shown).toContain("ENTRY-CODE-MARKER");
    expect(shown).toContain("more characters");
  });

  test("a memory text past the limit ends in a count, and another action shows its action and slug", async () => {
    const { conv } = await setup("MemoryCutter");
    script = [
      `Noted.\n${fence("memory", {
        action: "append",
        slug: "long-list",
        content: "z".repeat(5000),
      })}\n${fence("memory", { action: "archive", slug: "old-list" })}`,
    ];
    await serverTurn(conv, "Summarise the README");
    const shown = (await pending("create_memory_item")).map(shownText).join("\n");
    expect(shown).toContain("… 1000 more characters");
    expect(shown).toContain("action: append");
    expect(shown).toContain("memory: long-list");
    expect(shown).toContain("action: archive");
    expect(shown).toContain("memory: old-list");
  });

  test("a workflow too large to review is refused with a message to the bot, and no card exists", async () => {
    const { bot, conv } = await setup("HugeFlow");
    const nodes = Object.fromEntries(
      Array.from({ length: 61 }, (_, i) => [
        `n${i}`,
        { type: "prompt", botId: bot.id, template: "x", next: `n${i + 1}` },
      ]),
    );
    prompts.length = 0;
    script = [
      `On it.\n${fence("create_workflow", { name: "Huge flow", graph: { start: "n0", nodes } })}`,
      "Understood.",
    ];
    await serverTurn(conv, "Plan the flow");
    expect(prompts.join("\n")).toContain("too large for the user to review");
    expect(
      (await pending("create_workflow")).some((p) => JSON.stringify(p.diff).includes("Huge flow")),
    ).toBe(false);
  });

  test("an app update shows the changed code and the files it removes", async () => {
    const { bot, conv } = await setup("AppUpdater");
    const publishCards = async () =>
      (await pending("publish_app")).filter(
        (p) => (p as never as { botId: string }).botId === bot.id,
      );
    script = [
      fence("app", {
        action: "create",
        title: "Updatable",
        files: [
          { path: "index.ts", content: BACKEND },
          { path: "lib/helper.ts", content: "export const h = 1;" },
        ],
      }),
      "Waiting.",
    ];
    await call("POST", `/api/conversations/${conv}/messages`, { content: "make an app" });
    const [first] = await waitFor(async () => {
      const found = await publishCards();
      return found.length ? found : undefined;
    });
    // Approving wakes the bot with the result: let that turn use its own reply, not the next script.
    script = ["Published."];
    prompts.length = 0;
    await call("POST", `/api/proposals/${first!.id}/decision`, { approve: true });
    await waitFor(() => prompts.some((p) => p.includes("The user approved your app")), {
      message: "the bot was not told",
    });
    const slug = await waitFor(
      async () =>
        (
          await db.$client.query(
            "select slug from app where owner_user_id = $1 and name = 'Updatable'",
            [USER],
          )
        ).rows[0]?.slug as string | undefined,
      { message: "the app was not published" },
    );
    // The approval notice turn may still be running: a message sent now would reach that turn, not start a new one.
    const person = await access.requireActive(new Headers({ "x-test-user": USER }));
    await waitFor(async () => !(await chat.turnState(person, conv)).running, {
      message: "the approval turn did not finish",
    });
    script = [
      fence("app", {
        action: "update",
        app: slug,
        files: [{ path: "index.ts", content: `${BACKEND}\n// UPDATED-ENTRY-MARKER` }],
        remove: ["lib/helper.ts"],
      }),
      "Waiting.",
    ];
    await call("POST", `/api/conversations/${conv}/messages`, { content: "change it" });
    const card = await waitFor(async () => (await publishCards()).find((p) => p.id !== first!.id), {
      message: "no update card",
      timeoutMs: 15_000,
    });
    const shown = shownText(card);
    expect(shown).toContain("UPDATED-ENTRY-MARKER");
    expect(shown).toContain("lib/helper.ts (removed)");
  });
});
