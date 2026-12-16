// The real path from a delivered file to a routine run: the artifact store publishes, the listener turns it into an app event, and the
// routine triggers start the routines that listen for it. Only the engine behind the routine's chat is replaced. Needs ZETTA_TEST_DB=embedded.
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb, tenant } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, conversation } from "@zetta/db/schema/chat";
import { routineRun } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createFeaturesService } from "../features/service";
import { createArtifactAppEvent } from "./app-event";
import { onArtifactPublished } from "./published";
import { createArtifactStore } from "./store";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const A = `art-evt-${uuidv7().slice(-8)}`;

suite("a delivered file starts the routines that listen for it", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const root = mkdtempSync(join(tmpdir(), "zetta-art-evt-"));
  const store = createArtifactStore(db, root);
  const features = createFeaturesService(db);
  // A trigger's events start their run when the burst window is over: none here, so the run starts at once.
  features.routineTriggers.configure({ windowMs: 0 });
  const turns: string[] = [];
  features.routines.useChat(async (_u, _c, prompt) => {
    turns.push(prompt);
    return { ok: true, text: "done" };
  });
  let workspaceId = "";
  let botId = "";
  const actor = () => ({ userId: A, isAdmin: false, workspaceId }) as never;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const runsOf = (routineId: string) =>
    tenant.run(workspaceId, () =>
      db.select().from(routineRun).where(eq(routineRun.routineId, routineId)),
    );
  const settle = async (routineId: string) => {
    for (let i = 0; i < 60; i++) {
      const rows = await runsOf(routineId);
      if (rows.length && rows.every((r) => r.status !== "running")) return rows;
      await wait(50);
    }
    return runsOf(routineId);
  };

  beforeAll(async () => {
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
      .values({ userId: A, status: "active", joinedAt: now, updatedAt: now });
    const [b] = await db
      .insert(bot)
      .values({
        ownerUserId: A,
        kind: "specialist",
        visibility: "private",
        name: `Evt ${uuidv7().slice(-6)}`,
        slug: `evt-${uuidv7().slice(-10)}`,
        harness: "codex",
        onboarded: true,
      } as never)
      .returning();
    botId = b!.id;
    workspaceId = b!.workspaceId;
    // What services.ts registers, with this database.
    onArtifactPublished("app-events", createArtifactAppEvent(db));
  });
  afterAll(async () => {
    onArtifactPublished("app-events", () => {});
    features.routines.useChat(undefined as never);
    await cleanupTestUsers(db, [A]);
    rmSync(root, { recursive: true, force: true });
  });

  const routineWithTrigger = async (title: string) => {
    const r = await tenant.run(workspaceId, () =>
      features.routines.create(actor(), {
        botId,
        title,
        prompt: "Handle the delivered file",
        timezone: "UTC",
        everyMinutes: 1440,
      } as never),
    );
    await tenant.run(workspaceId, () => features.routines.setPaused(actor(), r.id, false));
    await tenant.run(workspaceId, () =>
      features.routineTriggers.create(actor(), r.id, {
        kind: "event",
        event: "artifact.published",
      }),
    );
    return r;
  };

  test("publishing a file through the real store starts the routine, with the file as its input", async () => {
    const r = await routineWithTrigger("On delivery");
    await tenant.run(workspaceId, () =>
      store.publish(
        actor(),
        { title: "Quarterly report", fileName: "q.md", source: { content: "# Q" } },
        { botId },
      ),
    );
    const runs = await settle(r.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ trigger: "event", status: "succeeded" });
    expect(runs[0]!.event).toMatchObject({
      event: "artifact.published",
      title: "Quarterly report",
      kind: "markdown",
    });
    expect(turns.at(-1)).toContain("Quarterly report");
  });

  test("a file made during that routine's own run does not start it again", async () => {
    const r = await routineWithTrigger("Self made");
    const [chat] = await tenant.run(workspaceId, () =>
      db.insert(conversation).values({ ownerUserId: A, botId, title: "Run chat" }).returning(),
    );
    // A run of this routine is going in that chat when the bot delivers a file there.
    await tenant.run(workspaceId, () =>
      db.insert(routineRun).values({
        routineId: r.id,
        ownerUserId: A,
        status: "running",
        output: "",
        conversationId: chat!.id,
        occurrenceKey: `test:${uuidv7()}`,
        trigger: "manual",
        startedAt: new Date(),
      }),
    );
    await tenant.run(workspaceId, () =>
      store.publish(
        actor(),
        { title: "Own output", fileName: "own.md", source: { content: "x" } },
        { botId, conversationId: chat!.id },
      ),
    );
    await wait(300);
    const events = (await runsOf(r.id)).filter((x) => x.trigger === "event");
    expect(events).toEqual([]);
  });
});
