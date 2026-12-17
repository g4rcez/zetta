import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { verifyPack } from "@zetta/core/audit-seal";
import { uuidv7 } from "@zetta/core/uuid";
import { createDb, tenant } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { auditEvent, auditSeal } from "@zetta/db/schema/features";
import { workspace } from "@zetta/db/schema/workspaces";
import { cleanupTestUsers, dropTestWorkspaces } from "../../test-support/db-cleanup";
import type { ActiveActor } from "../identity/access";
import { createAuditExport, eventsCsv } from "./export";
import { createAuditKeys } from "./keys";
import { createAuditRetention } from "./retention";
import { createAuditSealer, sealableBefore } from "./seal";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const at = (iso: string, hour: number, minute = 0) =>
  new Date(day(iso).getTime() + hour * 3_600_000 + minute * 60_000);

suite("the sealed activity trail", () => {
  const url2 = url ?? "postgresql://unused@localhost/unused";
  const db = createDb({ DATABASE_URL: url2 } as never);
  const owner = createDb({ DATABASE_URL: url2 } as never, { wall: "off" });
  // One fixed key for every run: a scratch database keeps the signing key of an earlier run.
  const keys = createAuditKeys(db, Buffer.alloc(32, 7));
  const sealer = createAuditSealer(db, keys);
  const exports = createAuditExport(db, keys);
  const tag = uuidv7().slice(-8);
  const PERSON = `audit-person-${tag}`;
  const A = uuidv7();
  const B = uuidv7();
  const admin = { userId: PERSON, isAdmin: true } as unknown as ActiveActor;

  const events = (workspaceId: string, when: Date[]) =>
    tenant.run(workspaceId, () =>
      db.insert(auditEvent).values(
        when.map((createdAt, i) => ({
          ownerUserId: PERSON,
          kind: "approval" as const,
          outcome: "ok" as const,
          subjectId: `card-${i}`,
          detail: "approved",
          createdAt,
        })),
      ),
    );
  const seals = (workspaceId: string) =>
    tenant.run(workspaceId, () => db.select().from(auditSeal).orderBy(auditSeal.seq));

  beforeAll(async () => {
    const now = new Date();
    await owner.insert(user).values({
      id: PERSON,
      name: PERSON,
      email: `${PERSON}@example.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await owner.insert(workspace).values([
      { id: A, slug: `audit-a-${tag}`, name: "A" },
      { id: B, slug: `audit-b-${tag}`, name: "B" },
    ]);
  });

  afterAll(async () => {
    await dropTestWorkspaces(owner, [A, B]);
    await cleanupTestUsers(owner, [PERSON]);
    await db.$client.end();
    await owner.$client.end();
  });

  test("a closed day is sealed once, and the grace hour after midnight is not enough", async () => {
    await events(A, [at("2026-03-01", 9), at("2026-03-01", 9, 5), at("2026-03-01", 23, 59)]);
    // Half past midnight: the day ended less than an hour ago.
    expect(await tenant.run(A, () => sealer.sealOnce(at("2026-03-02", 0, 30)))).toBe(0);
    expect(await tenant.run(A, () => sealer.sealOnce(at("2026-03-02", 1, 1)))).toBe(1);
    // Asked again, nothing is left to seal.
    expect(await tenant.run(A, () => sealer.sealOnce(at("2026-03-02", 5)))).toBe(0);
    const [seal] = await seals(A);
    expect(seal!.seq).toBe(1);
    expect(seal!.eventCount).toBe(3);
    expect(seal!.periodStart.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(seal!.periodEnd.toISOString()).toBe("2026-03-02T00:00:00.000Z");
  });

  test("a quiet stretch is folded into the next seal, so nothing between two seals is uncovered", async () => {
    await events(A, [at("2026-03-05", 12)]);
    expect(await tenant.run(A, () => sealer.sealOnce(at("2026-03-06", 3)))).toBe(1);
    const all = await seals(A);
    expect(all.map((s) => s.seq)).toEqual([1, 2]);
    expect(all[1]!.periodStart.toISOString()).toBe(all[0]!.periodEnd.toISOString());
    expect(all[1]!.periodEnd.toISOString()).toBe("2026-03-06T00:00:00.000Z");
    expect(all[1]!.prevHash).toBe(all[0]!.hash);
  });

  test("the export of a range verifies, and a changed event is found", async () => {
    const range = { from: day("2026-03-01"), to: day("2026-03-07") };
    const pack = await tenant.run(A, () => exports.pack(admin, range));
    expect(pack.seals).toHaveLength(2);
    expect(pack.events).toHaveLength(4);
    expect(verifyPack(pack).ok).toBe(true);
    // The pack went through JSON, as a file does.
    const copy = JSON.parse(JSON.stringify(pack));
    expect(verifyPack(copy).ok).toBe(true);
    copy.events[0].outcome = "denied";
    expect(verifyPack(copy).findings.map((f) => f.code)).toEqual(["event_changed"]);
  });

  test("a range inside one day still comes whole, since a seal covers its whole day", async () => {
    const pack = await tenant.run(A, () =>
      exports.pack(admin, { from: at("2026-03-01", 9), to: at("2026-03-01", 10) }),
    );
    expect(pack.events).toHaveLength(3);
    expect(verifyPack(pack).ok).toBe(true);
  });

  test("one workspace never sees the seals or events of another", async () => {
    await events(B, [at("2026-03-01", 10)]);
    await tenant.run(B, () => sealer.sealOnce(at("2026-03-02", 3)));
    const inB = await seals(B);
    expect(inB).toHaveLength(1);
    expect(inB[0]!.seq).toBe(1);
    const packB = await tenant.run(B, () =>
      exports.pack(admin, { from: day("2026-03-01"), to: day("2026-03-07") }),
    );
    expect(packB.workspaceId).toBe(B);
    expect(packB.events).toHaveLength(1);
    expect(verifyPack(packB).ok).toBe(true);
    const page = await tenant.run(A, () => exports.sealsPage({ limit: 10 }));
    expect(page.items.every((s) => s.workspaceId === A)).toBe(true);
  });

  test("retention removes only sealed events older than the limit, and marks their seals", async () => {
    await events(A, [at("2026-03-10", 8)]);
    const retention = createAuditRetention(db, {
      get: async () => "1y",
    } as never);
    // The event of 10 March is not sealed yet: it stays, whatever its age.
    const removed = await tenant.run(A, () => retention.pruneOnce(at("2030-01-01", 0)));
    expect(removed).toBe(4);
    const left = await tenant.run(A, () => db.select().from(auditEvent));
    expect(left.map((e) => e.createdAt.toISOString())).toEqual([at("2026-03-10", 8).toISOString()]);
    const marked = await seals(A);
    expect(marked.every((s) => s.eventsPrunedAt !== null)).toBe(true);
    // The pack still verifies: the chain and the signatures are what is checked for a pruned day.
    const pack = await tenant.run(A, () =>
      exports.pack(admin, { from: day("2026-03-01"), to: day("2026-03-07") }),
    );
    expect(pack.events).toHaveLength(0);
    expect(verifyPack(pack).ok).toBe(true);
  });

  test("the seal limit is the start of the day that ended an hour ago", () => {
    expect(sealableBefore(at("2026-03-02", 0, 59)).toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(sealableBefore(at("2026-03-02", 1, 0)).toISOString()).toBe("2026-03-02T00:00:00.000Z");
  });

  test("the signing key is one row, and a seal names it", async () => {
    const all = await keys.publicKeys();
    const [first] = await seals(B);
    expect(all.map((k) => k.id)).toContain(first!.keyId);
    expect(first!.keyId).toBe(await keys.activeId());
    const row = await owner.select().from(auditSeal).where(eq(auditSeal.workspaceId, B));
    expect(row).toHaveLength(1);
  });

  test("the CSV makes a formula text", () => {
    const csv = eventsCsv([
      {
        id: "1",
        workspaceId: A,
        ownerUserId: PERSON,
        kind: "approval",
        outcome: "ok",
        botId: null,
        subjectId: "=HYPERLINK(1)",
        detail: null,
        accountId: null,
        payerUserId: null,
        accountOwner: null,
        inputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        outputTokens: null,
        durationMs: null,
        ruleId: null,
        ruleDescription: null,
        createdAt: "2026-03-01T00:00:00.000Z",
      },
    ]);
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(csv.split("\r\n")[0]).toContain("createdAt");
  });
});
