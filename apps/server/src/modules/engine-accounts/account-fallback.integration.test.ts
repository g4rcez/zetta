import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { and, asc, eq, inArray } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import {
  botEngine,
  botEngineFallback,
  engineAccount,
  engineAccountCooldown,
} from "@zetta/db/schema/engine-accounts";
import { membership } from "@zetta/db/schema/identity";
import { workspace, workspaceMember } from "@zetta/db/schema/workspaces";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { HarnessError } from "../chat/harness";
import { createConnectionsService } from "../connections/service";
import { createConnectionStore } from "../connections/store";
import { type ActiveActor, issueBackgroundActor } from "../identity/access";
import { createEngineAccounts, DEFAULT_COOLDOWN_MS, type EngineAccounts } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const ANA = `fb-ana-${tag}`;
const BO = `fb-bo-${tag}`;
const ALL = [ANA, BO];
// The same key the other suites use on this database: a second key would fail its key check.
const KEY = Buffer.alloc(32, 7).toString("base64");
const token = (n: string) => `sk-ant-oat01-${n.repeat(48).slice(0, 48)}`;

suite("backup accounts against postgres", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  let accounts: EngineAccounts;
  let connections: ReturnType<typeof createConnectionsService>;
  let botId = "";
  const issued = new Map<string, ActiveActor>();
  const actor = (userId: string) => issued.get(userId)!;
  let a1 = "";
  let a2 = "";
  let a3 = "";
  let boOwn = "";

  const run = (userId: string, more: { botId?: string } = {}) =>
    accounts.forRun({
      harness: "claude-code",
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
  const botRow = async () => (await db.select().from(bot).where(eq(bot.id, botId)))[0]!;
  const rest = (id: string, until: Date) =>
    db
      .insert(engineAccountCooldown)
      .values({ accountId: id, untilAt: until, reason: "quota" })
      .onConflictDoUpdate({ target: engineAccountCooldown.accountId, set: { untilAt: until } });
  const clear = () =>
    db
      .delete(engineAccountCooldown)
      .where(inArray(engineAccountCooldown.accountId, [a1, a2, a3, boOwn]));
  const inMinutes = (n: number) => new Date(Date.now() + n * 60_000);

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values(
      ALL.map((id) => ({
        id,
        name: id,
        email: `${id}@example.invalid`,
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
    const [ws] = await db
      .select({ id: workspace.id })
      .from(workspace)
      .orderBy(asc(workspace.createdAt), asc(workspace.id))
      .limit(1);
    await db.insert(workspaceMember).values(
      ALL.map((userId) => ({
        workspaceId: ws!.id,
        userId,
        role: userId === ANA ? ("owner" as const) : ("member" as const),
        status: "active" as const,
      })),
    );
    botId = (
      await db
        .insert(bot)
        .values({
          ownerUserId: ANA,
          kind: "specialist",
          visibility: "team",
          name: "fb-bot",
          slug: `fb-bot-${tag}`,
          harness: "claude-code",
        })
        .returning({ id: bot.id })
    )[0]!.id;
    for (const userId of ALL)
      issued.set(
        userId,
        (await issueBackgroundActor(
          async () => ({
            isAdmin: userId === ANA,
            isRoot: false,
            role: userId === ANA ? "admin" : "member",
            workspaceId: ws!.id,
          }),
          userId,
        ))!,
      );
    const store = await createConnectionStore(db, {
      configuration: { key: KEY, keyId: "v1" },
      allowedProviders: ["engine"],
      initializeEmpty: true,
    });
    connections = createConnectionsService(db, store);
    accounts = createEngineAccounts(db, {
      connections,
      serverLogin: async () => "allowed",
      actorFor: async (userId) => (ALL.includes(userId) ? actor(userId) : null),
      place: () => "container",
    });
    const paste = (who: string, secret: string, label: string) =>
      accounts.createFromSecret(actor(who), {
        engine: "claude-code",
        method: "token",
        secret,
        label,
      });
    a1 = (await paste(ANA, token("a1B2c3D4"), "Work")).id;
    a2 = (await paste(ANA, token("e5F6g7H8"), "Personal")).id;
    a3 = (await paste(ANA, token("i9J0k1L2"), "Spare")).id;
    // The one connected last is in use until the person picks another.
    await accounts.setDefault(actor(ANA), a1);
    boOwn = (await paste(BO, token("m3N4o5P6"), "Bo's")).id;
  });

  afterAll(async () => {
    await db.delete(botEngine).where(inArray(botEngine.userId, ALL));
    await db.delete(engineAccount).where(inArray(engineAccount.ownerUserId, ALL));
    for (const userId of ALL) await connections.purgeOwner(userId);
    await cleanupTestUsers(db, ALL);
    await db.$client.end();
  });

  test("a bot that lists no backup runs on its account whether or not it rests: a guess is not a reason to refuse", async () => {
    await rest(a1, inMinutes(30));
    const given = await run(ANA, { botId });
    expect(given?.accountId).toBe(a1);
    expect(given?.switched).toBeUndefined();
    expect(await accounts.switchAfterQuota({ bot: await botRow(), userId: ANA })).toBeNull();
    await clear();
  });

  test("the backups are saved in order, up to five different accounts of the person's own", async () => {
    const saved = await accounts.setFallbacks(actor(ANA), await botRow(), [a2, a3]);
    expect(saved.accounts.map((a) => a.label)).toEqual(["Personal", "Spare"]);
    expect(saved.max).toBe(5);
    expect(
      (await accounts.fallbacks(actor(ANA), await botRow())).accounts.map((a) => a.id),
    ).toEqual([a2, a3]);
    await expect(accounts.setFallbacks(actor(ANA), await botRow(), [a2, a2])).rejects.toThrow(
      "different accounts",
    );
    await expect(
      accounts.setFallbacks(actor(ANA), await botRow(), [a1, a2, a3, a1, a2, a3]),
    ).rejects.toThrow("up to 5");
    await expect(accounts.setFallbacks(actor(ANA), await botRow(), [uuidv7()])).rejects.toThrow(
      "not yours",
    );
  });

  test("another person's account is refused when it is saved", async () => {
    // Bo's account is not Ana's to list, and Ana's is not Bo's.
    await expect(accounts.setFallbacks(actor(ANA), await botRow(), [boOwn])).rejects.toThrow(
      "not yours",
    );
    await expect(accounts.setFallbacks(actor(BO), await botRow(), [a1])).rejects.toThrow();
    expect(
      (await accounts.fallbacks(actor(ANA), await botRow())).accounts.map((a) => a.id),
    ).toEqual([a2, a3]);
  });

  test("a signed-out account cannot be listed, and one that signs out later is skipped at run time", async () => {
    await accounts.markChecked(a3, false);
    await expect(accounts.setFallbacks(actor(ANA), await botRow(), [a2, a3])).rejects.toThrow(
      "signed out",
    );
    // It was saved before, so it is still in the list: the run does not use it.
    await rest(a1, inMinutes(30));
    await rest(a2, inMinutes(30));
    expect(await refused(run(ANA, { botId }))).toBe("quota");
    await accounts.markChecked(a3, true);
    await clear();
  });

  test("while the first rests the run uses the next one and says so", async () => {
    expect((await run(ANA, { botId }))?.accountId).toBe(a1);
    await rest(a1, inMinutes(90));
    const second = await run(ANA, { botId });
    expect(second?.accountId).toBe(a2);
    expect(second?.switched).toEqual({ from: "Work", to: "Personal" });
    await rest(a2, inMinutes(40));
    const third = await run(ANA, { botId });
    expect(third?.accountId).toBe(a3);
    expect(third?.switched).toEqual({ from: "Work", to: "Spare" });
    expect(third && JSON.stringify(third.switched)).not.toContain("sk-ant");
  });

  test("when all of them rest, the run is refused as a limit that ends when the first of them does", async () => {
    await rest(a3, inMinutes(300));
    const e = await run(ANA, { botId }).catch((x) => x);
    expect(e).toBeInstanceOf(HarnessError);
    expect((e as HarnessError).code).toBe("quota");
    const at = Date.parse((e as HarnessError).limit!.resetsAt!);
    // The account that comes back first (a2, in 40 minutes), not the last.
    expect(Math.abs(at - (Date.now() + 40 * 60_000))).toBeLessThan(60_000);
  });

  test("a rest ends by itself: nothing clears it", async () => {
    await rest(a1, new Date(Date.now() - 1000));
    await rest(a2, new Date(Date.now() - 1000));
    await rest(a3, new Date(Date.now() - 1000));
    const back = await run(ANA, { botId });
    expect(back?.accountId).toBe(a1);
    expect(back?.switched).toBeUndefined();
  });

  test("a limit marks the account until the reset time the engine gave, or for half an hour", async () => {
    await clear();
    const reset = new Date(Date.now() + 2 * 3600_000).toISOString();
    await accounts.markResting(a1, "quota", { window: "five_hour", resetsAt: reset });
    const row = (
      await db.select().from(engineAccountCooldown).where(eq(engineAccountCooldown.accountId, a1))
    )[0]!;
    expect(row.untilAt.toISOString()).toBe(reset);
    expect(row.windowKind).toBe("five_hour");
    // A time in the past, or not in the next 45 days, is not a reset time.
    await accounts.markResting(a1, "quota", {
      resetsAt: new Date(Date.now() - 60_000).toISOString(),
    });
    await accounts.markResting(a2, "quota", {
      resetsAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
    });
    for (const id of [a1, a2]) {
      const r = (
        await db.select().from(engineAccountCooldown).where(eq(engineAccountCooldown.accountId, id))
      )[0]!;
      expect(Math.abs(r.untilAt.getTime() - (Date.now() + DEFAULT_COOLDOWN_MS))).toBeLessThan(5000);
    }
    // The list shows when each is back.
    const shown = (await accounts.fallbacks(actor(ANA), await botRow())).accounts;
    expect(shown.find((a) => a.id === a2)?.restingUntil).not.toBeNull();
    expect(shown.find((a) => a.id === a3)?.restingUntil).toBeNull();
    await clear();
  });

  test("after a limit, the next account is offered once it is marked, and not when none is left", async () => {
    expect(await accounts.switchAfterQuota({ bot: await botRow(), userId: ANA })).toBeNull();
    await rest(a1, inMinutes(30));
    expect(await accounts.switchAfterQuota({ bot: await botRow(), userId: ANA })).toEqual({
      from: "Work",
      to: "Personal",
    });
    await rest(a2, inMinutes(30));
    expect(await accounts.switchAfterQuota({ bot: await botRow(), userId: ANA })).toEqual({
      from: "Personal",
      to: "Spare",
    });
    await rest(a3, inMinutes(30));
    expect(await accounts.switchAfterQuota({ bot: await botRow(), userId: ANA })).toBeNull();
    await clear();
  });

  test("an account of another person put in a list by other means is never used at run time", async () => {
    const bo = await db.select().from(botEngine).where(eq(botEngine.userId, BO));
    expect(bo).toEqual([]);
    // Written straight to the table, past the check that saving makes: Ana's account in Bo's list for the bot.
    await db.insert(botEngineFallback).values({ botId, userId: BO, accountId: a1, position: 1 });
    await rest(boOwn, inMinutes(30));
    const given = await run(BO, { botId });
    expect(given?.accountId).toBe(boOwn);
    expect(given?.switched).toBeUndefined();
    expect(await accounts.switchAfterQuota({ bot: await botRow(), userId: BO })).toBeNull();
    await db
      .delete(botEngineFallback)
      .where(and(eq(botEngineFallback.botId, botId), eq(botEngineFallback.userId, BO)));
    await clear();
  });

  test("a list can be emptied, and deleting an account takes it out of the lists", async () => {
    await accounts.setFallbacks(actor(ANA), await botRow(), []);
    expect((await accounts.fallbacks(actor(ANA), await botRow())).accounts).toEqual([]);
    await accounts.setFallbacks(actor(ANA), await botRow(), [a2, a3]);
    await accounts.remove(actor(ANA), a3);
    expect(
      (await accounts.fallbacks(actor(ANA), await botRow())).accounts.map((a) => a.id),
    ).toEqual([a2]);
  });
});
