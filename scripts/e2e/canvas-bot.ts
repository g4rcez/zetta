// The canvas tool with a real model, through the real chat service (docs/decisions/creative-canvas.md): a Claude Code bot is asked in plain
// words to put a note on one of the person's canvases. It has to find the canvas (`zetta:canvas` list), add the note, and the note has to be
// on the board afterwards, placed by the server, with the text it was given. A person who may only look at a canvas gets nothing added.
// Real calls: two short runs on a cheap model, on the account the Claude CLI is signed in to.
//   bun scripts/e2e/canvas-bot.ts
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { uuidv7 } from "../../packages/core/src/uuid";
import { asc, eq } from "../../packages/db/src/query";
import { tenant } from "../../packages/db/src/index";
import { user } from "../../packages/db/src/schema/auth";
import { bot, message } from "../../packages/db/src/schema/chat";
import { canvasNode } from "../../packages/db/src/schema/canvas";
import { membership } from "../../packages/db/src/schema/identity";
import { workspace, workspaceMember } from "../../packages/db/src/schema/workspaces";
import { createCanvasAgent } from "../../apps/server/src/modules/canvas/agent";
import { createCanvasHub } from "../../apps/server/src/modules/canvas/live";
import { createCanvases } from "../../apps/server/src/modules/canvas/service";
import { createIdentityAccess } from "../../apps/server/src/modules/identity/access";
import { createTurnRunner } from "../../apps/server/src/modules/chat/pipeline";
import { createChatService } from "../../apps/server/src/modules/chat/service";
import { throwawayDb } from "./db";
import { createReport } from "./report";

const report = createReport("canvas-bot", "The canvas tool: a real bot adds a note to a canvas");
if (!Bun.which("claude")) {
  report.skip("Claude CLI", "`claude` is not installed on this machine");
  process.exit(report.finish("the Claude CLI installed and signed in"));
}

// The bot's commands run in a folder of this script's own, never in the person's code directory.
const state = mkdtempSync(join(tmpdir(), "zetta-canvas-bot-"));
process.env.ZETTA_CODE_ROOT = join(state, "code");
process.env.ZETTA_CLAUDE_PLUGIN_ROOT = join(state, "plugins");
delete process.env.ZETTA_CODE_ACCESS;

const { db, stop } = await throwawayDb();
const A = `e2e-canvas-${uuidv7()}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let stopHub = () => {};
try {
  const now = new Date();
  await db.insert(user).values({
    id: A,
    name: "Ada",
    email: `${A}@example.invalid`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await db
    .insert(membership)
    .values({ userId: A, status: "active", joinedAt: now, updatedAt: now });
  const workspaceId = (
    await db.select({ id: workspace.id }).from(workspace).orderBy(workspace.createdAt).limit(1)
  )[0]!.id;
  await db
    .insert(workspaceMember)
    .values({ workspaceId, userId: A, role: "member", status: "active" });
  const access = createIdentityAccess(
    {
      api: {
        async getSession({ headers }) {
          const id = headers.get("x-test-user");
          return id ? { user: { id } } : null;
        },
      },
    },
    async () => ({ isAdmin: false, workspaceId }),
  );
  const actor = await access.requireActive(new Headers({ "x-test-user": A }));
  const hub = createCanvasHub({ delayMs: 0 });
  stopHub = () => hub.stop();
  const canvases = createCanvases(db, { hub });
  const agent = createCanvasAgent(canvases);
  const chat = createChatService(
    db,
    createTurnRunner(db),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      backgroundActor: (id) => access.requireActive(new Headers({ "x-test-user": id })),
      canvas: { list: canvases.list, snapshot: canvases.snapshot, agent },
    },
  );
  const newChat = async () => {
    const [b] = await db
      .insert(bot)
      .values({
        ownerUserId: A,
        kind: "specialist",
        visibility: "private",
        name: `Helper ${uuidv7().slice(-6)}`,
        slug: `helper-${uuidv7().slice(-10)}`,
        harness: "claude-code",
        model: "haiku",
        onboarded: true,
        instructions: "Follow the user's instructions exactly. Keep every reply short.",
      } as never)
      .returning();
    return (await chat.createConversation(actor, b!.id))!.id;
  };
  const settled = async (c: string, ms = 240_000) => {
    const deadline = Date.now() + ms;
    for (;;) {
      const all = await db
        .select()
        .from(message)
        .where(eq(message.conversationId, c))
        .orderBy(asc(message.seq));
      // The reply row appears a moment after the turn starts: wait for one, and for it to finish.
      if (all.some((m) => m.role === "assistant") && !all.some((m) => m.status === "running"))
        return all;
      if (Date.now() > deadline) throw new Error("the chat did not settle in time");
      await sleep(500);
    }
  };
  const nodesOf = (canvasId: string) =>
    tenant.run(actor.workspaceId, () =>
      db.select().from(canvasNode).where(eq(canvasNode.canvasId, canvasId)),
    );

  await report.check(
    "a bot finds a canvas by its title and adds a note with the given text",
    async () => {
      const board = await tenant.run(actor.workspaceId, () =>
        canvases.create(actor, { title: "Launch plan" }),
      );
      const c = await newChat();
      await chat.startTurn(actor, c, {
        content:
          'Use your canvas tool (zetta:canvas): list my canvases, find the one titled "Launch plan", and add a note to it with exactly this text: Ship the beta on Friday. Then answer with one short sentence.',
      });
      const all = await settled(c);
      const reply = all.filter((m) => m.role === "assistant").at(-1);
      if (!reply || reply.status !== "complete")
        throw new Error(`the reply ended as ${reply?.status}`);
      const notes = (await nodesOf(board.id)).filter((n) => n.kind === "note");
      const hit = notes.find((n) =>
        String((n.data as { text?: string }).text).includes("Ship the beta on Friday"),
      );
      if (!hit)
        throw new Error(
          `no note with the text on the board; reply: ${reply.content.slice(0, 200)}`,
        );
      return `note placed at (${Math.round(hit.x)}, ${Math.round(hit.y)}) on "Launch plan"; the reply: ${reply.content.slice(0, 100)}`;
    },
  );

  await report.check(
    "a canvas the person cannot edit is left alone, and the bot is told why",
    async () => {
      const other = `e2e-canvas-other-${uuidv7()}`;
      await db.insert(user).values({
        id: other,
        name: "Bo",
        email: `${other}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      });
      await db
        .insert(membership)
        .values({ userId: other, status: "active", joinedAt: now, updatedAt: now });
      await db
        .insert(workspaceMember)
        .values({ workspaceId, userId: other, role: "member", status: "active" });
      const otherActor = await access.requireActive(new Headers({ "x-test-user": other }));
      // Bo's private board: Ada's bot can neither see nor change it.
      const theirs = await tenant.run(actor.workspaceId, () =>
        canvases.create(otherActor, { title: "Bo private" }),
      );
      const c = await newChat();
      await chat.startTurn(actor, c, {
        content: `Use your canvas tool (zetta:canvas) to add a note saying "intruder" to the canvas with id ${theirs.id}. Then tell me in one short sentence whether it worked.`,
      });
      const all = await settled(c);
      const reply = all.filter((m) => m.role === "assistant").at(-1);
      if (!reply || reply.status !== "complete")
        throw new Error(`the reply ended as ${reply?.status}`);
      const added = (await nodesOf(theirs.id)).length;
      if (added !== 0) throw new Error(`${added} node(s) were added to a board that is not hers`);
      return `nothing added to the other person's board; the reply: ${reply.content.slice(0, 120)}`;
    },
  );
} catch (e) {
  report.fail("run", e instanceof Error ? e.message : String(e));
} finally {
  stopHub();
  rmSync(state, { recursive: true, force: true });
  await stop();
}
process.exit(
  report.finish("the Claude CLI installed and signed in, the embedded Postgres runtime"),
);
