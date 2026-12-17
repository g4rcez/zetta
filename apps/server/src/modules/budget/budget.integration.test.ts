import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { and, eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { attentionItem, auditEvent } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { HarnessError } from "../chat/harness";
import { audit } from "../features/audit";
import { loadBotStatus, createLiveBots } from "../chat/bot-status";
import { AccessError, createIdentityAccess } from "../identity/access";
import { BudgetError, MICRO_PER_USD, createBudgets, periodOf, raisedLimit } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const OWNER = `budget-a-${uuidv7()}`;
const OTHER = `budget-b-${uuidv7()}`;
const ADMIN = `budget-c-${uuidv7()}`;
const actor = (userId: string, isAdmin = false) => ({ userId, isAdmin }) as never;
const usd = (n: number) => Math.round(n * MICRO_PER_USD);

suite("bot budgets against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  let clock = new Date("2026-12-10T12:00:00.000Z");
  const budgets = createBudgets(db, { now: () => clock });
  let app: ReturnType<typeof createApp>;
  let botId: string;

  const cards = (kind: string) =>
    db
      .select()
      .from(attentionItem)
      .where(
        and(
          eq(attentionItem.ownerUserId, OWNER),
          eq(attentionItem.kind, kind as never),
          eq(attentionItem.subjectId, botId),
        ),
      );
  const refused = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e) =>
        e instanceof HarnessError
          ? e.code
          : e instanceof AccessError
            ? e.code
            : e instanceof BudgetError
              ? e.code
              : String(e),
    );

  beforeAll(async () => {
    const now = new Date();
    const ids = [OWNER, OTHER, ADMIN];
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
    const [b] = await db
      .insert(bot)
      .values({
        ownerUserId: OWNER,
        kind: "specialist",
        visibility: "private",
        name: "Spender",
        slug: `spender-${uuidv7().slice(-8)}`,
        harness: "claude-code",
      })
      .returning();
    botId = b!.id;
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
    app = createApp({
      auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
      budget: { access, budgets },
      webOrigin: "http://web.test",
      desktopOrigins: [],
      drain: () => {},
    });
  });
  afterAll(async () => {
    await cleanupTestUsers(db, [OWNER, OTHER, ADMIN]);
  });
  const call = (as: string, method: string, body?: object) =>
    app.handle(
      new Request(`http://localhost/api/bots/${botId}/budget`, {
        method,
        headers: {
          "x-test-user": as,
          origin: "http://web.test",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );

  test("with no budget a run is admitted with no ceiling", async () => {
    expect(await budgets.gate.admit(botId)).toEqual({ remainingMicroUsd: null });
    const view = await budgets.get(actor(OWNER), botId);
    expect([view.monthlyLimitUsd, view.spentUsd, view.counted, view.period]).toEqual([
      null,
      0,
      true,
      "2026-12",
    ]);
  });

  test("a budget is set by the owner, validated, and read back in dollars", async () => {
    const set = await budgets.set(actor(OWNER), botId, { monthlyLimitUsd: 10 });
    expect([set.monthlyLimitUsd, set.warnAtPercent, set.onLimit]).toEqual([10, 80, "pause"]);
    for (const bad of [0, -1, 100_001, Number.NaN])
      expect(await refused(budgets.set(actor(OWNER), botId, { monthlyLimitUsd: bad }))).toBe(
        "BAD_INPUT",
      );
    expect(
      await refused(budgets.set(actor(OWNER), botId, { monthlyLimitUsd: 5, warnAtPercent: 0 })),
    ).toBe("BAD_INPUT");
    expect(
      await refused(budgets.set(actor(OWNER), botId, { monthlyLimitUsd: 5, warnAtPercent: 101 })),
    ).toBe("BAD_INPUT");
    expect((await budgets.get(actor(OWNER), botId)).monthlyLimitUsd).toBe(10);
  });

  test("only the owner or an administrator can see or change it", async () => {
    expect(await refused(budgets.get(actor(OTHER), botId))).toBe("NOT_FOUND");
    expect(await refused(budgets.set(actor(OTHER), botId, { monthlyLimitUsd: 1 }))).toBe(
      "NOT_FOUND",
    );
    expect(await refused(budgets.clear(actor(OTHER), botId))).toBe("NOT_FOUND");
    expect((await budgets.get(actor(ADMIN, true), botId)).monthlyLimitUsd).toBe(10);
  });

  test("cost adds up in one statement and each month starts again", async () => {
    await Promise.all([1, 2, 3, 4].map(() => budgets.gate.record(botId, usd(0.5))));
    expect((await budgets.get(actor(OWNER), botId)).spentUsd).toBe(2);
    expect(await budgets.gate.admit(botId)).toEqual({ remainingMicroUsd: usd(8) });
    clock = new Date("2027-01-01T00:00:00.000Z");
    expect(periodOf(clock)).toBe("2027-01");
    expect((await budgets.get(actor(OWNER), botId)).spentUsd).toBe(0);
    expect(await budgets.gate.admit(botId)).toEqual({ remainingMicroUsd: usd(10) });
    clock = new Date("2026-12-10T12:00:00.000Z");
    expect((await budgets.get(actor(OWNER), botId)).spentUsd).toBe(2);
  });

  test("a run that reported no cost adds nothing", async () => {
    await budgets.gate.record(botId, 0);
    await budgets.gate.record(botId, Number.NaN);
    await budgets.gate.record(botId, -5);
    expect((await budgets.get(actor(OWNER), botId)).spentUsd).toBe(2);
  });

  test("the warning card is raised once when the share is crossed, not on every run", async () => {
    expect(await cards("budget_warning")).toHaveLength(0);
    await budgets.gate.record(botId, usd(6.5)); // 8.5 of 10: past 80%
    await budgets.gate.record(botId, usd(0.1));
    await budgets.gate.record(botId, usd(0.1));
    const warn = await cards("budget_warning");
    expect(warn).toHaveLength(1);
    expect(warn[0]!.title).toContain("near its budget");
    expect(await cards("budget_reached")).toHaveLength(0);
  });

  test("at the limit the bot is paused, with one card, and the run is refused with its own error", async () => {
    await budgets.gate.record(botId, usd(2));
    const reached = await cards("budget_reached");
    expect(reached).toHaveLength(1);
    expect(reached[0]!.urgency).toBe("now");
    expect(await refused(budgets.gate.admit(botId))).toBe("budget_exceeded");
    expect(await refused(budgets.gate.admit(botId))).toBe("budget_exceeded");
    expect(await cards("budget_reached")).toHaveLength(1);
    expect(await budgets.pausedNow(botId)).toBe(true);
  });

  test("a paused bot shows as paused in its status, and not after the limit is raised", async () => {
    const status = async () =>
      (
        await loadBotStatus(
          db,
          OWNER,
          [{ id: botId, harness: "claude-code" }] as never,
          createLiveBots(),
        )
      )[0]!;
    expect((await status()).reason).toBe("Paused: it has spent its budget for this month");
  });

  test("raising the limit by half runs the bot again and closes the card", async () => {
    expect(raisedLimit(usd(10))).toBe(usd(15));
    expect(raisedLimit(usd(1.1))).toBe(usd(2));
    const raised = await budgets.raise(actor(OWNER), botId);
    expect(raised.monthlyLimitUsd).toBe(15);
    expect((await cards("budget_reached"))[0]!.status).toBe("resolved");
    expect((await budgets.gate.admit(botId)).remainingMicroUsd).toBeGreaterThan(0);
    expect(await budgets.pausedNow(botId)).toBe(false);
    const after = (
      await loadBotStatus(
        db,
        OWNER,
        [{ id: botId, harness: "claude-code" }] as never,
        createLiveBots(),
      )
    )[0]!;
    expect(after.reason).not.toContain("budget");
  });

  test("a bot with warn only is told and never stopped", async () => {
    await budgets.set(actor(OWNER), botId, { monthlyLimitUsd: 1, onLimit: "warn" });
    expect(await budgets.gate.admit(botId)).toEqual({ remainingMicroUsd: null });
    expect(await budgets.pausedNow(botId)).toBe(false);
    await budgets.set(actor(OWNER), botId, { monthlyLimitUsd: 15 });
  });

  test("without a budget nothing is counted against a limit, and a cleared one is gone", async () => {
    const cleared = await budgets.clear(actor(OWNER), botId);
    expect(cleared.monthlyLimitUsd).toBeNull();
    expect(await budgets.gate.admit(botId)).toEqual({ remainingMicroUsd: null });
    await budgets.set(actor(OWNER), botId, { monthlyLimitUsd: 15 });
  });

  test("a run's cost is written to its audit row, and a run with none says unknown", async () => {
    await audit(db, OWNER, {
      kind: "harness_run",
      outcome: "ok",
      botId,
      usage: { input: 1, cacheRead: 0, cacheWrite: 0, output: 2, costMicroUsd: 123_456 },
    });
    await audit(db, OWNER, {
      kind: "harness_run",
      outcome: "ok",
      botId,
      usage: { input: 1, cacheRead: 0, cacheWrite: 0, output: 2 },
    });
    await audit(db, OWNER, { kind: "tool_call", outcome: "ok", botId, detail: "x" });
    const rows = await db
      .select()
      .from(auditEvent)
      .where(and(eq(auditEvent.ownerUserId, OWNER), eq(auditEvent.botId, botId)));
    const costs = (kind: string, detail?: string) =>
      rows
        .filter((r) => r.kind === kind && (detail === undefined || r.detail === detail))
        .map((r) => [r.costMicroUsd, r.costSource]);
    expect(costs("harness_run")).toEqual(
      expect.arrayContaining([
        [123_456, "reported"],
        [null, "unknown"],
      ]),
    );
    // Setting a budget is itself audited, and those rows carry no cost.
    expect(costs("tool_call", "x")).toEqual([[null, null]]);
  });

  test("the routes read and write it, refuse another person and bad numbers", async () => {
    expect(
      ((await (await call(OWNER, "GET")).json()) as { budget: { monthlyLimitUsd: number } }).budget
        .monthlyLimitUsd,
    ).toBe(15);
    const put = await call(OWNER, "PUT", {
      monthlyLimitUsd: 20,
      warnAtPercent: 50,
      onLimit: "warn",
    });
    expect(put.status).toBe(200);
    expect(
      ((await put.json()) as { budget: { warnAtPercent: number; onLimit: string } }).budget,
    ).toMatchObject({ warnAtPercent: 50, onLimit: "warn" });
    expect((await call(OTHER, "GET")).status).toBe(404);
    expect((await call(OTHER, "PUT", { monthlyLimitUsd: 1 })).status).toBe(404);
    expect((await call(OWNER, "PUT", { monthlyLimitUsd: 0 })).status).toBe(400);
    expect((await call(OWNER, "PUT", { monthlyLimitUsd: 5, onLimit: "stop" })).status).toBe(400);
    expect((await call(OWNER, "PUT", { monthlyLimitUsd: 5, extra: 1 })).status).toBe(400);
    const hostile = await app.handle(
      new Request(`http://localhost/api/bots/${botId}/budget`, {
        method: "PUT",
        headers: {
          "x-test-user": OWNER,
          origin: "http://evil.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ monthlyLimitUsd: 1 }),
      }),
    );
    expect(hostile.status).toBe(403);
    expect((await call(OWNER, "DELETE")).status).toBe(200);
  });
});
