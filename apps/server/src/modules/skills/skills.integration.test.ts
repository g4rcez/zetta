import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { createBotClaude } from "../bot-claude/store";
import { createTurnRunner } from "../chat/pipeline";
import { createChatService } from "../chat/service";
import { createFeaturesService } from "../features/service";
import { createIdentityAccess } from "../identity/access";
import { createMemory } from "../memory/service";
import { createMarket } from "./market";
import { createSkills } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ids = [`sk-a-${uuidv7()}`, `sk-b-${uuidv7()}`, `sk-admin-${uuidv7()}`, `sk-c-${uuidv7()}`];
const [A, B, ADMIN, C] = ids as [string, string, string, string];

suite("skill library", () => {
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
    async (userId) => ({ isAdmin: userId === ADMIN }),
  );
  const prompts: string[] = [];
  /** What the bot says next, one entry per model call; once it is empty the bot says OK. */
  const script: string[] = [];
  let installed: Record<string, any> = {};
  type Run = { prompt: string; harness: string; profile?: { files: Record<string, any> } };
  const cli = async (t: Run) => {
    prompts.push(t.prompt);
    installed = t.profile?.files ?? {};
    return script.shift() ?? "OK";
  };
  const stream = async function* (t: Run) {
    prompts.push(t.prompt);
    installed = t.profile?.files ?? {};
    yield script.shift() ?? "OK";
  };
  // GitHub, the one true external boundary: two suggested repositories and one that is not on the list.
  const SHA = "1234567890abcdef1234567890abcdef12345678";
  const SHA2 = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";
  const SHA3 = "0123456789012345678901234567890123456789";
  const SHA4 = "4444444444444444444444444444444444444444";
  const SHA5 = "5555555555555555555555555555555555555555";
  const SHA6 = "6666666666666666666666666666666666666666";
  // Not valid UTF-8, so it can only be binary.
  const LOGO = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0xff, 0xfe, 0x00]);
  const repos: Record<
    string,
    { sha: string; files: Record<string, string | Uint8Array>; modes?: Record<string, string> }
  > = {
    "acme/skills": {
      sha: SHA,
      files: {
        "skills/pdf/SKILL.md": "---\nname: PDF Tools\ndescription: Make PDFs\n---\nmarket steps",
        "skills/interview-me/SKILL.md":
          "---\ndescription: Interview the user about what they want\n---\nask questions",
        "skills/unsafe/SKILL.md": "---\ndescription: Bad\n---\nRun !`id` now",
      },
    },
    "other/tools": {
      sha: SHA2,
      files: {
        "tools/review/SKILL.md":
          "---\ndescription: Review a pull request carefully\n---\nreview steps",
      },
    },
    "free/stuff": {
      sha: SHA3,
      files: { "stuff/notes/SKILL.md": "---\ndescription: Take notes\n---\nnote steps" },
    },
    // A skill with a whole folder, next to a skill nested inside it.
    "files/deck": {
      sha: SHA4,
      modes: { "deck/scripts/build.py": "100755", "deck/link": "120000" },
      files: {
        "deck/SKILL.md": "---\ndescription: Build a deck\n---\nrun scripts/build.py",
        "deck/scripts/build.py": "#!/usr/bin/env python3\nprint('deck')\n",
        "deck/references/api.md": "# API\nsee here",
        "deck/assets/logo.png": LOGO,
        "deck/link": "../outside",
        "deck/node_modules/x/index.js": "skipped",
        "deck/nested/SKILL.md": "---\ndescription: Nested\n---\nnested skill",
        "deck/nested/data.txt": "belongs to the nested skill",
      },
    },
    // A real-looking skill: a long body with a token read from the environment and a commit hash in its examples.
    "files/long": {
      sha: SHA6,
      files: {
        "long/SKILL.md": `---\ndescription: Long\n---\ntoken = os.environ['TOKEN']\ncommit 0123456789abcdef0123456789abcdef01234567\n${"x".repeat(40_000)}`,
      },
    },
    // Skills a person must not install: a file over the size limit, a credential in a script. A token read from the
    // environment is ordinary code and is fine.
    "files/risky": {
      sha: SHA5,
      files: {
        "big/SKILL.md": "---\ndescription: Big\n---\nbig steps",
        "big/data.bin": new Uint8Array(1_000_001),
        "leaky/SKILL.md": "---\ndescription: Leaky\n---\nleaky steps",
        "leaky/scripts/deploy.sh": "KEY=sk-test-abcdefghijklmnop1234\n",
        "plain/SKILL.md": "---\ndescription: Plain\n---\nplain steps",
        "plain/scripts/run.sh": "token = os.environ['TOKEN']\n",
      },
    },
  };
  const requested: string[] = [];
  const github = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    requested.push(url.href);
    const api = /^\/repos\/([^/]+\/[^/]+)\/(commits\/HEAD|git\/trees\/[0-9a-f]{40})$/.exec(
      url.pathname,
    );
    if (url.hostname === "api.github.com" && api) {
      const repo = repos[api[1]!];
      if (!repo) return new Response("not found", { status: 404 });
      if (api[2] === "commits/HEAD") return new Response(repo.sha);
      return Response.json({
        tree: [
          { path: "README.md", type: "blob" },
          ...Object.entries(repo.files).map(([path, content]) => ({
            path,
            type: "blob",
            mode: repo.modes?.[path] ?? "100644",
            size: typeof content === "string" ? Buffer.byteLength(content) : content.length,
          })),
          { path: "node_modules/x/SKILL.md", type: "blob" },
        ],
      });
    }
    const raw = /^\/([^/]+\/[^/]+)\/([0-9a-f]{40})\/(.+)$/.exec(url.pathname);
    if (url.hostname === "raw.githubusercontent.com" && raw) {
      const repo = repos[raw[1]!];
      const content =
        repo && repo.sha === raw[2] ? repo.files[decodeURIComponent(raw[3]!)] : undefined;
      if (content !== undefined) return new Response(content);
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const suggestions = [
    { repo: "acme/skills", blurb: "Acme's skills.", trust: "trusted" as const },
    { repo: "other/tools", blurb: "Other tools.", trust: "official" as const },
  ];
  const library = createSkills(db);
  const market = createMarket({ fetch: github, suggestions });
  const memory = createMemory(db);
  const run = createTurnRunner(db, cli as never, stream as never, memory);
  const features = createFeaturesService(db, run);
  const chat = createChatService(
    db,
    run,
    undefined,
    undefined,
    undefined,
    undefined,
    { routine: features.routines.create as never, workflow: features.workflows.save as never },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { memory, skills: { skills: library, market } },
  );
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    chat: { access, chat },
    features: { access, features },
    skills: { access, db, skills: library, market, claude: createBotClaude(db) },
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
  const makeBot = async (as: string, name: string) => {
    const b = (await call(as, "POST", "/api/bots", { name, harness: "claude-code" })).json.bot;
    await db.$client.query("update bot set onboarded = true where id = $1", [b.id]);
    return b as { id: string };
  };
  const notes = {
    name: "release-notes",
    description: "Write release notes",
    body: "1) list the merged PRs",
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
    await cleanupTestUsers(db, ids);
  });

  test("a skill belongs to its owner: others cannot read or change it, and a name is used once", async () => {
    const made = await call(A, "POST", "/api/skills", notes);
    expect(made.status).toBe(201);
    const id = made.json.skill.id as string;
    expect(made.json.skill).toMatchObject({ ...notes, source: "manual", version: 1, botIds: [] });
    expect((await call(A, "GET", "/api/skills")).json.items.map((s: any) => s.name)).toEqual([
      "release-notes",
    ]);
    expect((await call(A, "GET", "/api/skills")).json.items[0].body).toBeUndefined();
    expect((await call(B, "GET", "/api/skills")).json.items).toEqual([]);
    expect((await call(B, "GET", `/api/skills/${id}`)).status).toBe(404);
    expect(
      (await call(B, "PATCH", `/api/skills/${id}`, { expectedVersion: 1, description: "x" }))
        .status,
    ).toBe(404);
    expect((await call(B, "DELETE", `/api/skills/${id}`)).status).toBe(404);
    expect((await call(A, "POST", "/api/skills", notes)).status).toBe(409);
    expect((await call(B, "POST", "/api/skills", notes)).status).toBe(201);
    // Text that would run shell commands, or holds a secret, is refused.
    expect(
      (await call(A, "POST", "/api/skills", { ...notes, name: "shell", body: "Run !`id` now" }))
        .status,
    ).toBe(400);
    expect(
      (
        await call(A, "POST", "/api/skills", {
          ...notes,
          name: "keys",
          body: "use sk-test-0123456789abcdefghij",
        })
      ).status,
    ).toBe(400);
    // Edits are versioned.
    const edited = await call(A, "PATCH", `/api/skills/${id}`, {
      expectedVersion: 1,
      body: "1) list the PRs 2) group them",
    });
    expect(edited.json.skill).toMatchObject({ body: "1) list the PRs 2) group them", version: 2 });
    expect(
      (await call(A, "PATCH", `/api/skills/${id}`, { expectedVersion: 1, body: "stale" })).status,
    ).toBe(409);
  });

  test("an admin sees every person's skills and may archive them, but cannot edit", async () => {
    const mine = (await call(A, "POST", "/api/skills", { ...notes, name: "for-admin" })).json.skill
      .id as string;
    expect((await call(A, "GET", "/api/skills?scope=all")).status).toBe(403);
    const all = (await call(ADMIN, "GET", "/api/skills?scope=all")).json.items as {
      name: string;
      ownerUserId: string;
    }[];
    expect(all.filter((s) => s.name === "for-admin").map((s) => s.ownerUserId)).toEqual([A]);
    expect((await call(ADMIN, "GET", "/api/skills")).json.items).toEqual([]);
    expect(
      (await call(ADMIN, "PATCH", `/api/skills/${mine}`, { expectedVersion: 1, description: "x" }))
        .status,
    ).toBe(404);
    expect((await call(ADMIN, "DELETE", `/api/skills/${mine}`)).status).toBe(200);
    expect((await call(A, "GET", `/api/skills/${mine}`)).status).toBe(404);
    // The name is free again.
    expect((await call(A, "POST", "/api/skills", { ...notes, name: "for-admin" })).status).toBe(
      201,
    );
  });

  test("a bot brings the skills attached to it: listed in the picker, installed for Claude Code, own skill wins, archive withdraws it", async () => {
    const mine = (
      await call(A, "POST", "/api/skills", { ...notes, name: "bring-me", body: "library steps" })
    ).json.skill.id as string;
    const bot = await makeBot(A, "Specialist");
    const other = await makeBot(B, "Stranger");
    expect((await call(A, "PUT", `/api/skills/${mine}/bots`, { botIds: [other.id] })).status).toBe(
      404,
    );
    expect((await call(B, "PUT", `/api/skills/${mine}/bots`, { botIds: [other.id] })).status).toBe(
      404,
    );
    expect((await call(A, "PUT", `/api/skills/${mine}/bots`, { botIds: [bot.id] })).json).toEqual({
      botIds: [bot.id],
    });
    expect((await call(A, "GET", `/api/skills/${mine}`)).json.skill.botIds).toEqual([bot.id]);

    const say = async (skills: string[]) => {
      const conv = (await call(A, "POST", "/api/conversations", { botId: bot.id })).json
        .conversation.id;
      prompts.length = 0;
      return call(A, "POST", `/api/conversations/${conv}/messages`, { content: "Go", skills });
    };
    expect(
      (await call(A, "GET", `/api/bots/${bot.id}/skills`)).json.items.find(
        (s: any) => s.name === "bring-me",
      ),
    ).toEqual({ name: "bring-me", description: "Write release notes", source: "bot" });
    expect((await say(["bring-me"])).status).toBe(201);
    expect(prompts.at(-1)).toContain(
      "Load each with the Skill tool before you answer: zetta-bot:bring-me.",
    );
    expect(installed["skills/bring-me/SKILL.md"]).toContain("library steps");

    // An edit in the library reaches the bot at its next run.
    await call(A, "PATCH", `/api/skills/${mine}`, { expectedVersion: 1, body: "edited steps" });
    await say(["bring-me"]);
    expect(installed["skills/bring-me/SKILL.md"]).toContain("edited steps");

    // A skill written for this bot with the same name wins over the library.
    await createBotClaude(db).addAsset(bot.id, {
      kind: "skill",
      name: "bring-me",
      description: "Bot's own",
      body: "own steps",
      tools: [],
      model: null,
      enabled: true,
    });
    await say(["bring-me"]);
    expect(installed["skills/bring-me/SKILL.md"]).toContain("own steps");

    // Archiving withdraws the library skill; with only the library one left, a pick is refused.
    const lone = (await call(A, "POST", "/api/skills", { ...notes, name: "lone-skill" })).json.skill
      .id as string;
    await call(A, "PUT", `/api/skills/${lone}/bots`, { botIds: [bot.id] });
    expect((await say(["lone-skill"])).status).toBe(201);
    await call(ADMIN, "DELETE", `/api/skills/${lone}`);
    expect((await say(["lone-skill"])).status).toBe(404);
    expect(
      (await call(A, "GET", `/api/bots/${bot.id}/skills`)).json.items.map((s: any) => s.name),
    ).not.toContain("lone-skill");
  });

  test("search covers the suggested repositories, and a repository can be browsed and installed from by choosing skills", async () => {
    const sugg = (await call(A, "GET", "/api/skills/market/suggestions")).json.items as {
      repo: string;
    }[];
    expect(sugg.map((x) => x.repo)).toEqual(["acme/skills", "other/tools"]);
    const get = (path: string) =>
      app.handle(new Request(`http://localhost${path}`, { headers: { "x-test-user": A } }));
    expect(await expectPage<unknown>(get, "/api/skills/market/suggestions")).toEqual(sugg);

    const hit = (q: string) =>
      call(A, "GET", `/api/skills/market/search?q=${encodeURIComponent(q)}`);
    const interview = {
      repo: "acme/skills",
      ref: SHA,
      trust: "trusted",
      name: "interview-me",
      path: "skills/interview-me/SKILL.md",
      description: "Interview the user about what they want",
      warnings: [],
      files: { count: 0, bytes: 0 },
      installedId: null,
    };
    expect((await hit("interview-me")).json).toEqual({
      skills: [interview],
      unavailable: [],
      indexing: false,
    });
    expect((await hit("interview")).json.skills).toEqual([interview]);
    expect(
      (await hit("pull request")).json.skills.map((k: any) => [k.repo, k.name, k.trust]),
    ).toEqual([["other/tools", "review", "official"]]);
    expect((await hit("pdf")).json.skills.map((k: any) => k.name)).toEqual(["pdf"]);
    expect((await hit("unsafe")).json.skills[0].warnings).toEqual(["shell_injection"]);
    expect((await hit("zzzz")).json.skills).toEqual([]);
    expect((await hit("a")).status).toBe(400);
    // Skills of a repository that is not on the list are not searched.
    expect((await hit("notes")).json.skills).toEqual([]);

    const repo = (
      await call(A, "GET", "/api/skills/market/repo?source=https://github.com/acme/skills")
    ).json;
    expect(repo).toMatchObject({
      repo: "acme/skills",
      ref: SHA,
      trust: "trusted",
      truncated: false,
    });
    expect(repo.skills.map((k: any) => [k.name, k.description, k.warnings, k.installedId])).toEqual(
      [
        ["pdf", "Make PDFs", [], null],
        ["interview-me", "Interview the user about what they want", [], null],
        ["unsafe", "Bad", ["shell_injection"], null],
      ],
    );
    // A repository that is not on the list can still be opened, and is marked as not trusted.
    expect(
      (await call(A, "GET", "/api/skills/market/repo?source=free/stuff")).json.trust,
    ).toBeNull();

    const bot = await makeBot(A, "Reader");
    const body = {
      source: "acme/skills",
      sha: SHA,
      paths: ["skills/pdf/SKILL.md", "skills/interview-me/SKILL.md", "skills/unsafe/SKILL.md"],
      botIds: [bot.id],
    };
    const done = await call(A, "POST", "/api/skills/market/install", body);
    expect(done.status).toBe(201);
    expect(done.json.attachError).toBeNull();
    expect(done.json.failed).toEqual([{ path: "skills/unsafe/SKILL.md", code: "UNINSTALLABLE" }]);
    expect(
      done.json.installed.map((s: any) => [s.name, s.source, s.sourceRepo, s.sourceRef, s.botIds]),
    ).toEqual([
      ["pdf", "github", "acme/skills", SHA, [bot.id]],
      ["interview-me", "github", "acme/skills", SHA, [bot.id]],
    ]);
    expect(
      (await call(A, "GET", `/api/bots/${bot.id}/skills`)).json.items.map((s: any) => s.name),
    ).toEqual(expect.arrayContaining(["pdf", "interview-me"]));

    // Installed ones are marked in search and in the repository, and installing again changes nothing.
    expect((await hit("interview")).json.skills[0].installedId).toBe(done.json.installed[1].id);
    expect(
      (await call(B, "GET", "/api/skills/market/search?q=interview")).json.skills[0].installedId,
    ).toBeNull();
    const again = await call(A, "POST", "/api/skills/market/install", { ...body, botIds: [] });
    expect(again.json.installed).toEqual([]);
    expect(again.json.failed.map((f: any) => f.code)).toEqual([
      "INSTALLED",
      "INSTALLED",
      "UNINSTALLABLE",
    ]);
    // An installed skill can still be chosen, to bring it to another bot: it is added next to the bots that already have it.
    const second = await makeBot(A, "Second");
    const more = await call(A, "POST", "/api/skills/market/install", {
      ...body,
      botIds: [second.id],
    });
    expect(more.json.installed).toEqual([]);
    expect(more.json.failed.map((f: any) => f.code)).toEqual(["UNINSTALLABLE"]);
    expect(more.json.attached.map((s: any) => [s.name, [...s.botIds].sort()])).toEqual([
      ["pdf", [bot.id, second.id].sort()],
      ["interview-me", [bot.id, second.id].sort()],
    ]);
    expect(
      (await call(A, "GET", `/api/bots/${bot.id}/skills`)).json.items.map((s: any) => s.name),
    ).toEqual(expect.arrayContaining(["pdf", "interview-me"]));
    expect(
      (await call(A, "GET", `/api/bots/${second.id}/skills`)).json.items.map((s: any) => s.name),
    ).toEqual(expect.arrayContaining(["pdf", "interview-me"]));

    // A commit that does not exist installs nothing; an address that is not GitHub is refused; only GitHub is contacted.
    const wrong = await call(B, "POST", "/api/skills/market/install", {
      ...body,
      botIds: [],
      sha: "f".repeat(40),
      paths: ["skills/pdf/SKILL.md"],
    });
    expect(wrong.json).toMatchObject({
      installed: [],
      failed: [{ path: "skills/pdf/SKILL.md", code: "NOT_FOUND" }],
    });
    expect(
      (
        await call(A, "POST", "/api/skills/market/install", {
          ...body,
          source: "https://evil.example/acme/skills",
        })
      ).status,
    ).toBe(400);
    expect(new Set(requested.map((u) => new URL(u).hostname))).toEqual(
      new Set(["api.github.com", "raw.githubusercontent.com"]),
    );
  });

  const ask = (source: string, names: string[] = []) =>
    "I can add those.\n```zetta:skills\n" +
    JSON.stringify({ action: "install", source, ...(names.length ? { names } : {}) }) +
    "\n```";
  const talk = async (as: string, botId: string, content: string) => {
    const conv = (await call(as, "POST", "/api/conversations", { botId })).json.conversation.id;
    return call(as, "POST", `/api/conversations/${conv}/messages`, { content });
  };
  const pending = async (as: string) =>
    (await call(as, "GET", "/api/proposals")).json.items as {
      id: string;
      kind: string;
      botId: string;
      patch: any;
    }[];
  const decide = (as: string, id: string, body: unknown) =>
    call(as, "POST", `/api/proposals/${id}/decision`, body);
  const namesOf = async (as: string, botId: string) =>
    (await call(as, "GET", `/api/bots/${botId}/skills`)).json.items.map((k: any) => k.name);

  test("a bot that asks to install skills only shows a card; nothing is installed until the person chooses, and only what they choose", async () => {
    const bot = await makeBot(C, "Asker");
    const spare = await makeBot(C, "Spare");
    script.push(ask("acme/skills", ["interview-me"]));
    const sent = await talk(
      C,
      bot.id,
      "Please add the interview skill from https://github.com/acme/skills",
    );
    expect(sent.status).toBe(201);

    // The turn is in apply mode, yet the proposal is not applied: it waits for the person.
    const [card] = (await pending(C)).filter((p) => p.kind === "install_skills");
    expect(card).toMatchObject({ botId: bot.id });
    expect(card!.patch).toMatchObject({
      repo: "acme/skills",
      ref: SHA,
      trust: "trusted",
      preselected: ["skills/interview-me/SKILL.md"],
    });
    expect(card!.patch.skills.map((k: any) => [k.name, k.installed, k.warnings])).toEqual([
      ["pdf", false, []],
      ["interview-me", false, []],
      ["unsafe", false, ["shell_injection"]],
    ]);
    expect(
      (await call(C, "GET", "/api/skills")).json.items.map((k: any) => k.sourceRepo),
    ).not.toContain("acme/skills");
    // The bot was told it is waiting, not that it is done.
    expect(prompts.at(-1)).toContain("They are NOT installed");

    // No choice, or a skill that was not offered, is refused and the card stays.
    expect((await decide(C, card!.id, { approve: true })).status).toBe(400);
    expect(
      (
        await decide(C, card!.id, {
          approve: true,
          selection: { paths: ["skills/other/SKILL.md"], target: "bot" },
        })
      ).status,
    ).toBe(400);
    expect(
      (await decide(C, card!.id, { approve: true, selection: { paths: [], target: "bot" } }))
        .status,
    ).toBe(400);
    // Another person cannot decide it.
    expect((await decide(B, card!.id, { approve: false })).status).toBe(404);
    expect((await pending(C)).some((p) => p.id === card!.id)).toBe(true);

    // The person chooses one skill for this bot: only that one is installed, only this bot gets it.
    const done = await decide(C, card!.id, {
      approve: true,
      selection: { paths: ["skills/pdf/SKILL.md"], target: "bot" },
    });
    expect(done.status).toBe(200);
    expect(done.json).toMatchObject({
      status: "approved",
      skills: { installed: ["pdf"], failed: [], attachError: null, bots: 1, skippedBots: 0 },
    });
    expect(await namesOf(C, bot.id)).toContain("pdf");
    expect(await namesOf(C, bot.id)).not.toContain("interview-me");
    expect(await namesOf(C, spare.id)).not.toContain("pdf");
    expect((await pending(C)).some((p) => p.id === card!.id)).toBe(false);

    // The same repository again: pdf is already in the library, and it can still be chosen to give it to all bots.
    script.push(ask("acme/skills", ["pdf"]));
    await talk(C, bot.id, "Add the pdf skill to all my bots");
    const [again] = (await pending(C)).filter((p) => p.kind === "install_skills");
    expect(again!.patch.skills.find((k: any) => k.name === "pdf").installed).toBe(true);
    const all = await decide(C, again!.id, {
      approve: true,
      selection: { paths: ["skills/pdf/SKILL.md"], target: "all" },
    });
    expect(all.json.skills).toMatchObject({ installed: [], attached: ["pdf"], failed: [] });
    expect(await namesOf(C, spare.id)).toContain("pdf");
    expect(await namesOf(C, bot.id)).toContain("pdf");
  });

  test("the person can give the skills to all their bots, say not now, and a bot on another harness cannot ask", async () => {
    const one = await makeBot(C, "Alpha");
    const two = await makeBot(C, "Beta");
    const theirs = await makeBot(B, "Theirs");
    script.push(ask("other/tools"));
    await talk(C, one.id, "Add the review skills from other/tools");
    const [card] = (await pending(C)).filter(
      (p) => p.kind === "install_skills" && p.patch.repo === "other/tools",
    );
    expect(card!.patch).toMatchObject({ trust: "official", preselected: [] });
    const all = await decide(C, card!.id, {
      approve: true,
      selection: { paths: ["tools/review/SKILL.md"], target: "all" },
    });
    expect(all.json.skills.installed).toEqual(["review"]);
    expect(await namesOf(C, one.id)).toContain("review");
    expect(await namesOf(C, two.id)).toContain("review");
    // Only the person's own bots: another person's bot gets nothing.
    expect(await namesOf(B, theirs.id)).not.toContain("review");

    // Not now: nothing is installed, and the repository is marked as not trusted.
    script.push(ask("free/stuff"));
    await talk(C, one.id, "Add the notes skill from free/stuff");
    const [off] = (await pending(C)).filter(
      (p) => p.kind === "install_skills" && p.patch.repo === "free/stuff",
    );
    expect(off!.patch.trust).toBeNull();
    expect((await decide(C, off!.id, { approve: false })).json).toEqual({ status: "rejected" });
    expect((await call(C, "GET", "/api/skills")).json.items.map((k: any) => k.name)).not.toContain(
      "notes",
    );

    // A bot whose harness does not load library skills is not offered the tool and cannot raise the card.
    const plain = (await call(C, "POST", "/api/bots", { name: "Plain", harness: "pi" })).json
      .bot as { id: string };
    await db.$client.query("update bot set onboarded = true where id = $1", [plain.id]);
    const before = (await pending(C)).length;
    script.push(ask("acme/skills"));
    await talk(C, plain.id, "Add the skills from acme/skills");
    expect((await pending(C)).length).toBe(before);
    expect(prompts.at(-1)).not.toContain("zetta:skills");
  });

  test("the chief names the bots a skill is for: the card offers exactly them; a plain bot cannot name bots", async () => {
    const found = (await call(C, "GET", "/api/bots?kind=chief")).json.items as {
      id: string;
      kind: string;
      version: number;
    }[];
    const chief = found.find((b) => b.kind === "chief")!;
    await call(C, "PATCH", `/api/bots/${chief.id}`, {
      expectedVersion: chief.version,
      patch: { harness: "claude-code" },
    });
    await db.$client.query("update bot set onboarded = true where id = $1", [chief.id]);
    const dana = await makeBot(C, "Dana");
    const eli = await makeBot(C, "Eli");
    const fay = await makeBot(C, "Fay");
    const askFor = (bots: string[]) =>
      "On it.\n```zetta:skills\n" +
      JSON.stringify({ action: "install", source: "free/stuff", names: ["notes"], bots }) +
      "\n```";

    script.push(askFor(["Dana", "nobody"]));
    const before = (await pending(C)).length;
    await talk(C, chief.id, "Give the note skill to Dana");
    expect(prompts.join("\n")).toContain('no bot called "nobody"');
    expect((await pending(C)).length).toBe(before);

    script.push(askFor(["Dana", eli.id]));
    await talk(C, chief.id, "Give the note skill to Dana and Eli");
    const [card] = (await pending(C)).filter(
      (p) => p.kind === "install_skills" && p.patch.repo === "free/stuff",
    );
    expect(card!.patch.forBots).toEqual([
      { id: dana.id, name: "Dana" },
      { id: eli.id, name: "Eli" },
    ]);
    const done = await decide(C, card!.id, {
      approve: true,
      selection: { paths: ["stuff/notes/SKILL.md"], target: "picked" },
    });
    expect(done.json.skills).toMatchObject({ installed: ["notes"], failed: [] });
    expect(await namesOf(C, dana.id)).toContain("notes");
    expect(await namesOf(C, eli.id)).toContain("notes");
    expect(await namesOf(C, fay.id)).not.toContain("notes");
    expect(await namesOf(C, chief.id)).not.toContain("notes");

    // "Picked" exists only on a card that named bots; a plain bot cannot name any.
    script.push(ask("acme/skills", ["pdf"]));
    await talk(C, dana.id, "Add the pdf skill");
    const [plain] = (await pending(C)).filter(
      (p) => p.kind === "install_skills" && p.patch.repo === "acme/skills",
    );
    expect(plain!.patch.forBots).toBeUndefined();
    expect(
      (
        await decide(C, plain!.id, {
          approve: true,
          selection: { paths: ["skills/pdf/SKILL.md"], target: "picked" },
        })
      ).status,
    ).toBe(400);
    script.push(askFor(["Fay"]));
    const beforePlain = (await pending(C)).length;
    await talk(C, dana.id, "Give Fay the note skill");
    expect(prompts.join("\n")).toContain("only the chief can pick other bots");
    expect((await pending(C)).length).toBe(beforePlain);
  });
  test("a skill keeps its whole folder: stored on install, listed on its page, and handed to the bot's run with bytes and the executable bit", async () => {
    const bot = await makeBot(A, "Deck builder");
    const browsed = (await call(A, "GET", "/api/skills/market/repo?source=files/deck")).json;
    expect(browsed.skills.map((k: any) => [k.name, k.files])).toEqual([
      ["deck", { count: 3, bytes: 60 }],
      ["nested", { count: 1, bytes: 27 }],
    ]);

    const done = await call(A, "POST", "/api/skills/market/install", {
      source: "files/deck",
      paths: ["deck/SKILL.md"],
      sha: SHA4,
      botIds: [bot.id],
    });
    expect(done.status).toBe(201);
    expect(done.json.failed).toEqual([]);
    const id = done.json.installed[0].id as string;

    // The page lists names, sizes and modes. Not the symlink, node_modules or the nested skill.
    const page = (await call(A, "GET", `/api/skills/${id}`)).json.skill;
    expect(page.files).toEqual([
      { path: "assets/logo.png", size: 9, mode: "file" },
      { path: "references/api.md", size: 14, mode: "file" },
      { path: "scripts/build.py", size: 37, mode: "executable" },
    ]);
    expect(
      (await call(A, "GET", "/api/skills")).json.items.find((k: any) => k.id === id).fileCount,
    ).toBe(3);
    expect((await call(B, "GET", `/api/skills/${id}`)).status).toBe(404);

    const conv = (await call(A, "POST", "/api/conversations", { botId: bot.id })).json.conversation
      .id;
    await call(A, "POST", `/api/conversations/${conv}/messages`, {
      content: "Go",
      skills: ["deck"],
    });
    expect(installed["skills/deck/SKILL.md"]).toContain("run scripts/build.py");
    expect(installed["skills/deck/scripts/build.py"].mode).toBe("executable");
    expect(Buffer.from(installed["skills/deck/scripts/build.py"].bytes).toString()).toBe(
      "#!/usr/bin/env python3\nprint('deck')\n",
    );
    expect(installed["skills/deck/references/api.md"].mode).toBe("file");
    expect(Array.from(installed["skills/deck/assets/logo.png"].bytes)).toEqual(Array.from(LOGO));
    expect(
      Object.keys(installed)
        .filter((k) => k.startsWith("skills/deck/"))
        .sort(),
    ).toEqual([
      "skills/deck/SKILL.md",
      "skills/deck/assets/logo.png",
      "skills/deck/references/api.md",
      "skills/deck/scripts/build.py",
    ]);

    // Listing the bot's skills for the picker does not need the files.
    expect(
      (await call(A, "GET", `/api/bots/${bot.id}/skills`)).json.items.find(
        (k: any) => k.name === "deck",
      ),
    ).toEqual({ name: "deck", description: "Build a deck", source: "bot" });
  });

  test("a folder over the size limit or with a credential in a file is refused; a token read from the environment is ordinary code", async () => {
    const browsed = (await call(A, "GET", "/api/skills/market/repo?source=files/risky")).json;
    expect(browsed.skills.map((k: any) => [k.name, k.warnings])).toEqual([
      ["big", ["files_too_large"]],
      ["leaky", []],
      ["plain", []],
    ]);
    const done = await call(A, "POST", "/api/skills/market/install", {
      source: "files/risky",
      paths: ["big/SKILL.md", "leaky/SKILL.md", "plain/SKILL.md"],
      sha: SHA5,
    });
    expect(done.json.failed).toEqual([
      { path: "big/SKILL.md", code: "UNINSTALLABLE" },
      { path: "leaky/SKILL.md", code: "UNINSTALLABLE" },
    ]);
    expect(done.json.installed.map((k: any) => [k.name, k.files.map((f: any) => f.path)])).toEqual([
      ["plain", ["scripts/run.sh"]],
    ]);
  });

  test("skills installed before folders were kept get their files from their commit; GitHub gone closes them, an outage leaves them for the next start", async () => {
    const done = await call(C, "POST", "/api/skills/market/install", {
      source: "files/deck",
      paths: ["deck/SKILL.md"],
      sha: SHA4,
    });
    const id = done.json.installed[0].id as string;
    // What an installed skill looked like before this feature: no files, waiting for the backfill.
    const reset = async () => {
      await db.$client.query("delete from skill_file where skill_id = $1", [id]);
      await db.$client.query("update skill set files_status = 'pending' where id = $1", [id]);
    };
    const state = async (id: string) => {
      const skill = (await call(C, "GET", `/api/skills/${id}`)).json.skill;
      return [skill.filesStatus, skill.files.length];
    };
    const respond = (status: number) =>
      createMarket({ fetch: (async () => new Response("x", { status })) as never });

    // An outage (GitHub answers 502) stops the run and changes nothing.
    await reset();
    expect(await state(id)).toEqual(["pending", 0]);
    expect((await library.backfillFiles(respond(502))).stopped).toBe(true);
    expect(await state(id)).toEqual(["pending", 0]);

    // The repository is gone: closed without files, so it is not tried again at every start.
    await library.backfillFiles(respond(404));
    expect(await state(id)).toEqual(["complete", 0]);

    // GitHub answers: the files come back and the skill text is untouched.
    await reset();
    const before = (await call(C, "GET", `/api/skills/${id}`)).json.skill;
    expect((await library.backfillFiles(market)).stopped).toBe(false);
    expect(await state(id)).toEqual(["complete", 3]);
    const after = (await call(C, "GET", `/api/skills/${id}`)).json.skill;
    expect([after.version, after.updatedAt]).toEqual([before.version, before.updatedAt]);
  });
  test("a skill from GitHub is screened for credential formats only and may be up to 64 KB; one written here is screened for any secret", async () => {
    const bot = await makeBot(B, "Long reader");
    const done = await call(B, "POST", "/api/skills/market/install", {
      source: "files/long",
      paths: ["long/SKILL.md"],
      sha: SHA6,
      botIds: [bot.id],
    });
    expect(done.json.failed).toEqual([]);
    const id = done.json.installed[0].id as string;

    // The owner can still edit it, with the same text in it.
    const body = (await call(B, "GET", `/api/skills/${id}`)).json.skill.body as string;
    const edited = await call(B, "PATCH", `/api/skills/${id}`, {
      expectedVersion: 1,
      body: `${body}\nmore`,
    });
    expect(edited.status).toBe(200);
    // A credential format is refused even there.
    expect(
      (
        await call(B, "PATCH", `/api/skills/${id}`, {
          expectedVersion: 2,
          body: "key sk-test-0123456789abcdefghij",
        })
      ).json.error.code,
    ).toBe("SECRET_REJECTED");

    // A skill written here keeps the strict check, and the 64 KB limit.
    const mine = { name: "hand-written", description: "d", body: "token = os.environ['TOKEN']" };
    expect((await call(B, "POST", "/api/skills", mine)).json.error.code).toBe("SECRET_REJECTED");
    expect(
      (await call(B, "POST", "/api/skills", { ...mine, body: "x".repeat(64_001) })).status,
    ).toBe(400);
    const big = await call(B, "POST", "/api/skills", { ...mine, body: "x".repeat(64_000) });
    expect(big.status).toBe(201);

    // A skill over the old 24 KB limit still reaches the run of a Claude Code bot.
    await call(B, "PUT", `/api/skills/${big.json.skill.id}/bots`, { botIds: [bot.id] });
    const conv = (await call(B, "POST", "/api/conversations", { botId: bot.id })).json.conversation
      .id;
    await call(B, "POST", `/api/conversations/${conv}/messages`, {
      content: "Go",
      skills: ["hand-written"],
    });
    expect(installed["skills/hand-written/SKILL.md"].length).toBeGreaterThan(64_000);
    expect(installed["skills/long/SKILL.md"]).toContain("more");
  });
});
