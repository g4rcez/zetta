// A host run asked by a container bot waits for a card that shows the code. Stand-in model and stand-in host runner: no code runs and no container starts.
// The variable below only tells the chat service that bots run in containers (dockerConfig()); the stand-in run never starts one.
import { uuidv7 } from "@zetta/core/uuid";
import { waitFor } from "@zetta/core/wait-for";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { approvalRule } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createIdentityAccess, issueBackgroundActor } from "../identity/access";
import { createPlayground } from "../playground/service";
import type { RunSpec } from "../playground/types";
import { createChatService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const A = `hostrun-${uuidv7()}`;
const fence = (kind: string, args: object) =>
  `\`\`\`zetta:${kind}\n${JSON.stringify(args)}\n\`\`\``;
const SECOND = "echo second-version-of-the-script\n";

suite(
  "a container bot's run on the host names the code, is bound to it, and is never remembered",
  () => {
    const previousRuntime = process.env.ZETTA_HARNESS_RUNTIME;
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
      };
    };
    const playgrounds = createPlayground(db, { runners: { host: fakeHost } });
    let script: string[] = [];
    const fakeRun = Object.assign(
      async () => ({ text: script.shift() ?? "done", stopped: false }),
      {
        stream: async function* () {
          yield script.shift() ?? "done";
        },
      },
    );
    const chat = createChatService(db, { run: fakeRun as never, playground: playgrounds });
    const app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      chat: { access, chat },
      webOrigin: "http://web.test",
      desktopOrigins: [],
      drain: () => {},
    });
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await app.handle(
        new Request(`http://localhost${path}`, {
          method,
          headers: {
            "x-test-user": A,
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

    /** Waits until the quiet turn that an answered card starts (the bot is told what happened) has ended. */
    const settled = async (conversationId: string, label: string) => {
      await waitFor(
        async () =>
          (
            await rows(
              "select 1 from message where owner_user_id = $1 and conversation_id = $2 and content like $3",
              [A, conversationId, `${label}%`],
            )
          )[0],
        { message: `the bot was not told: ${label}`, timeoutMs: 15_000 },
      );
      const actor = (await issueBackgroundActor(lookup, A))!;
      await waitFor(async () => !(await chat.turnState(actor, conversationId)).running, {
        message: "the notice turn did not end",
        timeoutMs: 15_000,
      });
    };
    beforeAll(async () => {
      process.env.ZETTA_HARNESS_RUNTIME = "docker";
      const now = new Date();
      await db.insert(user).values({
        id: A,
        name: A,
        email: `${A}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      });
      await db
        .insert(membership)
        .values({ userId: A, status: "active" as const, joinedAt: now, updatedAt: now });
    });
    afterAll(async () => {
      if (previousRuntime === undefined) delete process.env.ZETTA_HARNESS_RUNTIME;
      else process.env.ZETTA_HARNESS_RUNTIME = previousRuntime;
      await cleanupTestUsers(db, [A]);
    });

    const setup = async (name: string) => {
      const actor = (await issueBackgroundActor(lookup, A))!;
      const b = (await call("POST", "/api/bots", { name })).json.bot as { id: string };
      await rows(
        "update bot set onboarded = true, code_access = true, harness = 'claude-code' where id = $1",
        [b.id],
      );
      const p = await playgrounds.create(
        actor,
        {
          title: `Report builder ${name}`,
          language: "bash",
          runner: "host",
          entry: "main.sh",
          files: [{ path: "main.sh", content: "echo first-version-of-the-script\n" }],
        } as never,
        {},
      );
      const conv = (await call("POST", "/api/conversations", { botId: b.id })).json.conversation
        .id as string;
      const runIt = async () => {
        script = [fence("playground", { action: "run", id: p.id }), "Done."];
        await call("POST", `/api/conversations/${conv}/messages`, { content: "run the report" });
      };
      const card = async () =>
        (
          await rows(
            "select id, kind, diff, patch from config_proposal where proposed_by_bot_id = $1 and status = 'pending'",
            [b.id],
          )
        )[0];
      return { actor, bot: b.id, conv, p, runIt, card };
    };

    const decide = (id: string, remember?: "bot") =>
      call("POST", `/api/proposals/${id}/decision`, {
        approve: true,
        ...(remember && { remember }),
      });

    test("the card that lets a container bot run a script on the host shows which script and its code", async () => {
      const { runIt, card, p } = await setup("One");
      await runIt();
      const c = await card();
      expect(hostRuns).toHaveLength(0); // nothing ran before the click
      const shown = JSON.stringify(c.diff);
      expect(shown).toContain(p.title);
      expect(shown).toContain("main.sh");
      expect(shown).toContain("first-version-of-the-script");
      expect(Object.keys(c.patch.digests)).toEqual([p.id]);
    });

    test("a long script is cut with a marker that says how much is left out", async () => {
      const { actor, runIt, card, p } = await setup("Long");
      const long = `echo start\n${"# padding line\n".repeat(400)}echo end-of-the-script\n`;
      await playgrounds.update(actor, p.id, (await playgrounds.get(actor, p.id)).version, {
        files: [{ path: "main.sh", content: long }],
      });
      await runIt();
      const text = (await card()).diff[0].to as string;
      expect(text).toContain("echo start");
      expect(text).not.toContain("end-of-the-script");
      expect(text).toMatch(/… \d+ more characters/);
    });

    test("Approve runs a script that is still the one the card showed, exactly once", async () => {
      const { runIt, card, conv } = await setup("Same");
      hostRuns.length = 0;
      await runIt();
      const c = await card();
      expect((await decide(c.id)).status).toBe(200);
      await settled(conv, "Approved:");
      expect(hostRuns).toHaveLength(1);
      expect(hostRuns[0]!.files.map((f) => f.content).join("")).toContain("first-version");
    });

    test("a script edited after the card was raised does not run on Approve; the bot is told and a new run raises a new card", async () => {
      const { actor, runIt, card, p, conv } = await setup("Edited");
      hostRuns.length = 0;
      await runIt();
      const c = await card();
      await playgrounds.update(actor, p.id, (await playgrounds.get(actor, p.id)).version, {
        files: [{ path: "main.sh", content: SECOND }],
      });
      expect((await decide(c.id)).status).toBe(200);
      await settled(conv, "Not run:");
      expect(hostRuns).toHaveLength(0);
      const [old] = await rows("select status from config_proposal where id = $1", [c.id]);
      expect(old.status).toBe("stale");
      await runIt();
      const again = await card();
      expect(again.id).not.toBe(c.id);
      expect(JSON.stringify(again.diff)).toContain("second-version-of-the-script");
      expect(hostRuns).toHaveLength(0);
    });

    test("a change of the entry file or the runner after the card also stops the run", async () => {
      const { actor, runIt, card, p, conv } = await setup("Entry");
      hostRuns.length = 0;
      await runIt();
      const c = await card();
      await playgrounds.update(actor, p.id, (await playgrounds.get(actor, p.id)).version, {
        files: [
          { path: "main.sh", content: "echo first-version-of-the-script\n" },
          { path: "other.sh", content: "echo another\n" },
        ],
        entry: "other.sh",
      });
      expect((await decide(c.id)).status).toBe(200);
      await settled(conv, "Not run:");
      expect(hostRuns).toHaveLength(0);
    });

    test("Always allow on a host run is not saved, and a rule saved earlier does not cover it", async () => {
      const { runIt, card, conv, bot } = await setup("Remember");
      hostRuns.length = 0;
      await runIt();
      const c = await card();
      expect((await decide(c.id, "bot")).status).toBe(200);
      await settled(conv, "Approved:");
      expect(await rows("select 1 from approval_rule where bot_id = $1", [bot])).toHaveLength(0);
      // A rule of the old shape (the kind of call only), as an earlier version saved.
      await db.insert(approvalRule).values({
        ownerUserId: A,
        botId: bot,
        kind: "bot_action",
        actionKey: "playground",
        label: "Run: playground",
      });
      const before = hostRuns.length;
      await runIt();
      expect(hostRuns.length - before).toBe(0);
      expect(await card()).toBeDefined();
    });
  },
);
