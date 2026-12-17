import { settingDefault, type SettingKey } from "@zetta/core/settings";
import { uuidv7 } from "@zetta/core/uuid";
import { waitFor } from "@zetta/core/wait-for";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { and, asc, eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot, message } from "@zetta/db/schema/chat";
import { attentionItem, routine, routineRun } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createCatchUpActions } from "../catch-up/act";
import { buildQueue } from "../catch-up/queue";
import { createRoutines } from "../features/routines";
import { issueBackgroundActor } from "../identity/access";
import { createTaskStore } from "../tasks/store";
import { type CliInput, streamCli } from "./harness";
import { createTurnRunner } from "./pipeline";
import { KEEP_GOING_PROMPT, pauseOf, STOP_HERE_PROMPT, STOPPED_EMPTY } from "./run-pause";
import { createChatService, quietTurnInput, TurnBusyError } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
// The fake CLI is a shell script, which Windows cannot execute.
const suite = url && process.platform !== "win32" ? describe : describe.skip;
const A = `run-pause-${uuidv7()}`;

const step = (n: number) =>
  [
    `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t${n}","name":"Read","input":{"file_path":"/srv/a/file${n}.md"}}]}}`,
    `{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t${n}","content":"line ${n}"}]}}`,
  ].join("\n");
const same = (n: number) =>
  step(n).replace(`file${n}.md`, "notes.md").replace(`line ${n}`, "File not found");
const steps = (n: number, make = step) =>
  Array.from({ length: n }, (_, i) => make(i + 1)).join("\n");
const result = (text: string) =>
  `{"type":"result","subtype":"success","is_error":false,"result":${JSON.stringify(text)}}`;
/** Prints `events`, then answers with `report` once it is told about the step limit on its input (the way a real run is asked). */
const reporting = (events: string, report: string) =>
  `cat <<'JSON'\n${events}\nJSON\nwhile read -r line; do case "$line" in *"step limit"*) cat <<'JSON'\n${result(report)}\nJSON\nexit 0;; esac; done`;
const printing = (events: string) => `cat <<'JSON'\n${events}\nJSON`;

suite("a run nobody is watching is paused at a limit, against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const lookup = async () => ({ isAdmin: false });
  /** The fake CLI the next run starts, and what each run was given. */
  let fake = "";
  const prompts: string[] = [];
  const overrides: Partial<Record<SettingKey, unknown>> = {};
  const settingsReader = {
    get: async (key: SettingKey) => overrides[key] ?? settingDefault(key),
  };
  // The real harness on a shell script: no person's folders, no code directory, no session.
  const stream = (input: CliInput) => {
    prompts.push(input.prompt);
    const { userId: _u, code: _c, session: _s, images: _i, ...rest } = input;
    return streamCli({ ...rest, resolve: () => fake });
  };
  const chat = createChatService(db, {
    run: createTurnRunner(db, (async () => "x") as never, stream as never),
    settingsReader: settingsReader as never,
    backgroundActor: (userId: string) => issueBackgroundActor(lookup as never, userId),
  });
  const actions = createCatchUpActions({
    db,
    tasks: createTaskStore(db),
    loops: {} as never,
    discussions: {} as never,
    memory: {} as never,
    chat,
    features: {} as never,
    inbound: {} as never,
  });
  const actor = async () => (await issueBackgroundActor(lookup as never, A))!;

  async function script(body: string) {
    const dir = await mkdtemp(join(tmpdir(), "zetta-fake-"));
    const path = join(dir, "fake");
    await writeFile(path, `#!/bin/sh\n${body}\n`);
    await chmod(path, 0o755);
    fake = path;
  }
  const conversation = async () => {
    const who = await actor();
    const b = await chat.createBot(who, {
      name: `Pauser ${uuidv7().slice(-6)}`,
      harness: "claude-code",
    });
    return (await chat.createConversation(who, b!.id))!.id;
  };
  /** A turn Zetta starts, as a routine run or a task follow-up does, awaited to its end. */
  const unattended = async (c: string) => {
    const { rec } = await chat.startTurn(
      await actor(),
      c,
      quietTurnInput("↻ Continuing", `k-${uuidv7()}`, "Check every link of the site."),
    );
    await rec.finished;
  };
  const replies = (c: string) =>
    db
      .select()
      .from(message)
      .where(and(eq(message.conversationId, c), eq(message.role, "assistant")))
      .orderBy(asc(message.seq));
  const cards = () =>
    db
      .select()
      .from(attentionItem)
      .where(and(eq(attentionItem.ownerUserId, A), eq(attentionItem.kind, "run_paused")))
      .orderBy(asc(attentionItem.createdAt));
  const openCards = async () =>
    (await cards()).filter((c) => c.status === "open" || c.status === "acknowledged");
  const until = (ok: () => Promise<boolean>, ms = 15_000) =>
    waitFor(ok, { timeoutMs: ms, intervalMs: 50, message: "timed out waiting" });
  const clearCards = () =>
    db
      .update(attentionItem)
      .set({ status: "cancelled" })
      .where(and(eq(attentionItem.ownerUserId, A), eq(attentionItem.kind, "run_paused")));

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
      .values({ userId: A, status: "active" as const, joinedAt: now, updatedAt: now });
    overrides.unattendedSteps = 3;
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [A]);
  });

  test("the step ceiling pauses the run and raises exactly one card, which says how far it got", async () => {
    await clearCards();
    const c = await conversation();
    // Ten steps and then half a minute of nothing: only the ceiling ends it.
    await script(`${printing(steps(10))}\nsleep 30`);
    await unattended(c);
    const [reply] = await replies(c);
    expect(reply!.status).toBe("complete");
    const pause = pauseOf(reply!.meta)!;
    expect(pause).toMatchObject({ kind: "progress", reason: "steps", answer: "pending" });
    // Asked for its report at the third step; the fake went on, so two more were let through before it was ended.
    expect(pause.steps).toBe(5);
    expect(reply!.content).toContain("Paused after 5 steps");
    const open = await openCards();
    expect(open.length).toBe(1);
    expect(open[0]).toMatchObject({
      title: "Keep going?",
      subjectId: reply!.id,
      botId: reply!.botId,
      resultLink: `/chat/${c}`,
      occurrences: 1,
    });
    expect(open[0]!.detail).toContain("Last steps: Reading file");
    const queue = await buildQueue({ db, listProposals: chat.listProposals }, await actor());
    const card = queue.find((i) => i.source === "card" && i.id === open[0]!.id);
    expect(card).toMatchObject({
      kind: "run_paused",
      actions: { act: "resume", actLabel: "Keep going", deny: "stop", denyLabel: "Stop here" },
    });
    expect((card as { context: { status: string } }).context.status).toContain("after 5 steps");

    // The same work pauses again before the person answered: still one card, now about the newer reply.
    await unattended(c);
    const again = await replies(c);
    expect(again.length).toBe(2);
    const stillOpen = await openCards();
    expect(stillOpen.length).toBe(1);
    expect(stillOpen[0]).toMatchObject({
      id: open[0]!.id,
      occurrences: 2,
      subjectId: again[1]!.id,
    });
  }, 60_000);

  test("a chat turn the person started and still has open is not paused", async () => {
    await clearCards();
    const c = await conversation();
    await script(printing(`${steps(10)}\n${result("All done.")}`));
    const { rec, follow } = await chat.startTurn(await actor(), c, { content: "go" });
    for await (const _ of follow()) void _;
    await rec.finished;
    const [reply] = await replies(c);
    expect(reply).toMatchObject({ status: "complete", content: "All done." });
    expect(pauseOf(reply!.meta)).toBeUndefined();
    expect((await openCards()).length).toBe(0);
  }, 60_000);

  test("Here's what I found: a run with usable results shows them on the card", async () => {
    await clearCards();
    const c = await conversation();
    await script(
      reporting(steps(3), "Status: results\nFound two broken links:\n- /pricing\n- /docs/old"),
    );
    await unattended(c);
    const [reply] = await replies(c);
    expect(pauseOf(reply!.meta)).toMatchObject({ kind: "results", steps: 3 });
    expect(reply!.content).toStartWith("Found two broken links:");
    expect(reply!.content).not.toContain("Status:");
    const [card] = await openCards();
    expect(card).toMatchObject({
      title: "Here's what I found",
      detail: "Found two broken links:\n- /pricing\n- /docs/old",
    });
  }, 60_000);

  test("Keep going?: a run that was getting somewhere says in one line what it did", async () => {
    await clearCards();
    const c = await conversation();
    await script(
      reporting(steps(3), "Status: in progress\nChecked 3 of 40 pages.\nNothing broken yet."),
    );
    await unattended(c);
    const [card] = await openCards();
    expect(card).toMatchObject({ title: "Keep going?", detail: "Checked 3 of 40 pages." });
  }, 60_000);

  test("Something's wrong: a run that went round in circles says what it kept doing", async () => {
    await clearCards();
    const c = await conversation();
    await script(reporting(steps(3, same), "Status: results\nAll good."));
    await unattended(c);
    const [reply] = await replies(c);
    expect(pauseOf(reply!.meta)).toMatchObject({ kind: "stuck" });
    const [card] = await openCards();
    expect(card!.title).toBe("Something's wrong");
    expect(card!.detail).toContain("Reading notes.md");
  }, 60_000);

  test("the spending limit pauses the run, and the card says so", async () => {
    await clearCards();
    const c = await conversation();
    await script(
      `${printing(`${steps(2)}\n{"type":"result","subtype":"error_max_budget_usd","is_error":true,"result":"budget"}`)}\nexit 1`,
    );
    await unattended(c);
    const [reply] = await replies(c);
    expect(reply!.status).toBe("complete");
    expect(pauseOf(reply!.meta)).toMatchObject({ reason: "budget", steps: 2, kind: "progress" });
    expect(reply!.content).toContain("Stopped at its spending limit after 2 steps");
    expect((await openCards()).length).toBe(1);
  }, 60_000);

  test("Keep going: the work carries on in a new run, told to continue, and the card leaves", async () => {
    await clearCards();
    const c = await conversation();
    await script(reporting(steps(3), "Status: in progress\nChecked 3 of 40 pages."));
    await unattended(c);
    const [card] = await openCards();
    await script(printing(`${steps(1)}\n${result("All 40 pages checked. Nothing is broken.")}`));
    prompts.length = 0;
    expect(await actions.act(await actor(), card!.id, {})).toEqual({ ok: true });
    await until(async () => (await replies(c)).filter((m) => m.status === "complete").length === 2);
    const [paused, next] = await replies(c);
    expect(pauseOf(paused!.meta)!.answer).toBe("continue");
    expect(next!.content).toBe("All 40 pages checked. Nothing is broken.");
    expect(pauseOf(next!.meta)).toBeUndefined();
    expect(prompts.join("\n")).toContain(KEEP_GOING_PROMPT);
    expect((await openCards()).length).toBe(0);
    expect((await cards()).find((x) => x.id === card!.id)!.status).toBe("resolved");
    // Answering again does nothing: no third run.
    await chat.answerPause(await actor(), paused!.id, "continue");
    expect((await replies(c)).length).toBe(2);
  }, 60_000);

  test("Stop here: the bot answers from what it has, and a tool call it still tries ends the run", async () => {
    await clearCards();
    const c = await conversation();
    await script(reporting(steps(3), "Status: in progress\nChecked 3 of 40 pages."));
    await unattended(c);
    const [card] = await openCards();
    await script(
      printing(result("Final answer: 3 of 40 pages checked, none broken. 37 not checked.")),
    );
    prompts.length = 0;
    expect(await actions.deny(await actor(), card!.id)).toEqual({ ok: true });
    await until(async () => (await replies(c)).filter((m) => m.status === "complete").length === 2);
    const [paused, final] = await replies(c);
    expect(pauseOf(paused!.meta)!.answer).toBe("stopped");
    expect(final!.content).toBe(
      "Final answer: 3 of 40 pages checked, none broken. 37 not checked.",
    );
    expect(prompts.join("\n")).toContain(STOP_HERE_PROMPT);
    expect((await openCards()).length).toBe(0);
    expect((await cards()).find((x) => x.id === card!.id)!.status).toBe("cancelled");

    // A bot that calls a tool anyway: the run is ended at that call, takes no step, and raises no new card.
    const d = await conversation();
    await script(reporting(steps(3), "Status: in progress\nChecked 3 of 40 pages."));
    await unattended(d);
    const [second] = await openCards();
    await script(`${printing(steps(10))}\nsleep 30`);
    const started = Date.now();
    await actions.deny(await actor(), second!.id);
    await until(async () => (await replies(d)).filter((m) => m.status === "complete").length === 2);
    expect(Date.now() - started).toBeLessThan(15_000);
    const [, ended] = await replies(d);
    expect(ended!.content).toBe(STOPPED_EMPTY);
    expect(pauseOf(ended!.meta)).toBeUndefined();
    expect((await openCards()).length).toBe(0);
  }, 90_000);

  test("a routine is skipped while the card of its paused run is open, and runs again once it is answered", async () => {
    await clearCards();
    const routines = createRoutines(
      db,
      async () => ({ text: "" }),
      async () => ({ status: "succeeded", output: "" }),
    );
    // As services.ts runs a routine: a chat turn nobody watches, in the routine's own chat.
    routines.useChat((_userId, conversationId, prompt, requestKey) =>
      waitFor(
        async () => {
          try {
            const { follow } = await chat.startTurn(await actor(), conversationId, {
              content: prompt,
              clientRequestId: requestKey,
              history: "previous_turn",
            });
            let saved: { status: string; content: string } | undefined;
            for await (const { event } of follow())
              if (event.type === "message") saved = event.message;
            return { ok: saved?.status === "complete", text: saved?.content ?? "" };
          } catch (e) {
            // The "Keep going" run of the card may still be ending.
            if (!(e instanceof TurnBusyError)) throw e;
            return undefined;
          }
        },
        { timeoutMs: 5000, intervalMs: 50, message: "the turn stayed busy" },
      ),
    );
    const who = await actor();
    const b = await chat.createBot(who, {
      name: `Watcher ${uuidv7().slice(-6)}`,
      harness: "claude-code",
    });
    await db.update(bot).set({ onboarded: true }).where(eq(bot.id, b!.id));
    const made = await routines.create(who, {
      botId: b!.id,
      title: "Check the links",
      prompt: "Check every link of the site.",
      timezone: "UTC",
      everyMinutes: 60,
      activate: "on",
    });
    const nextDue = async () => {
      const [r] = await db.select().from(routine).where(eq(routine.id, made.id));
      return new Date(r!.nextRunAt!.getTime() + 1000);
    };
    const runs = () =>
      db
        .select()
        .from(routineRun)
        .where(eq(routineRun.routineId, made.id))
        .orderBy(asc(routineRun.startedAt), asc(routineRun.id));
    try {
      await script(reporting(steps(3), "Status: in progress\nChecked 3 of 40 pages."));
      expect(await routines.runDue(await nextDue())).toBe(1);
      const [card] = await openCards();
      expect(card).toBeDefined();

      // The next time comes while the card is open: recorded as skipped, nothing runs, and the schedule moves on.
      prompts.length = 0;
      const second = await nextDue();
      expect(await routines.runDue(second)).toBe(0);
      expect(prompts).toEqual([]);
      expect((await runs()).at(-1)).toMatchObject({
        status: "skipped",
        reasonCode: "waiting_for_answer",
      });
      expect((await nextDue()).getTime()).toBeGreaterThan(second.getTime());

      // "Run now" is the person's own call and still works.
      await script(printing(result("Checked by hand.")));
      expect(await routines.runNow(await actor(), made.id, `k-${uuidv7()}`)).toMatchObject({
        status: "succeeded",
        output: "Checked by hand.",
      });

      expect((await openCards()).map((c) => c.id)).toEqual([card!.id]);
      const [run] = await runs();
      await actions.act(await actor(), card!.id, {});
      await until(async () =>
        (await replies(run!.conversationId!)).every((m) => m.status !== "running"),
      );
      await until(async () => (await openCards()).length === 0);
      await script(printing(result("All pages checked.")));
      expect(await routines.runDue(await nextDue())).toBe(1);
      expect((await runs()).at(-1)).toMatchObject({
        status: "succeeded",
        output: "All pages checked.",
      });
    } finally {
      await routines.remove(await actor(), made.id);
    }
  }, 90_000);

  test("the setting changes the ceiling", async () => {
    await clearCards();
    await script(printing(`${steps(4)}\n${result("All done.")}`));
    overrides.unattendedSteps = 100;
    const high = await conversation();
    await unattended(high);
    expect((await replies(high))[0]).toMatchObject({ content: "All done." });
    expect(pauseOf((await replies(high))[0]!.meta)).toBeUndefined();
    overrides.unattendedSteps = 2;
    const low = await conversation();
    await unattended(low);
    expect(pauseOf((await replies(low))[0]!.meta)).toMatchObject({ reason: "steps" });
    expect((await openCards()).length).toBe(1);
    overrides.unattendedSteps = 3;
  }, 60_000);
});
