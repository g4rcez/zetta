// A person who asked not to be called is called by nobody on this server. What each workspace sees and removes is only what it added:
// one company never reads whom another was told to leave alone, nor lifts its block.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { uuidv7 } from "@zetta/core/uuid";
import { createDb, tenant } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { phoneOptout } from "@zetta/db/schema/phone";
import { workspace } from "@zetta/db/schema/workspaces";
import { eq } from "@zetta/db/query";

import { cleanupTestUsers, dropTestWorkspaces } from "../../test-support/db-cleanup";
import { createPhoneService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("the do-not-call list across workspaces", () => {
  const config = { DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never;
  const db = createDb(config);
  const login = createDb(config, { wall: "off" });
  const [A, B] = [uuidv7(), uuidv7()];
  const admins = [`optout-a-${uuidv7().slice(-8)}`, `optout-b-${uuidv7().slice(-8)}`];
  const actor = (i: number) => ({ userId: admins[i]!, isAdmin: true }) as never;
  const number = `+1650253${String(Math.floor(Math.random() * 9000) + 1000)}`;
  const phone = createPhoneService({ db, reader: {} as never });
  const as = <T>(id: string, work: () => Promise<T>) => tenant.run(id, work);
  const list = (id: string, i: number) =>
    as(id, async () => (await phone.optouts(actor(i))).filter((o) => o.number === number));

  beforeAll(async () => {
    const now = new Date();
    await login.insert(user).values(
      admins.map((id) => ({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    const tag = uuidv7().slice(-10);
    await login.insert(workspace).values([
      { id: A, slug: `optout-a-${tag}`, name: "A" },
      { id: B, slug: `optout-b-${tag}`, name: "B" },
    ]);
  });
  afterAll(async () => {
    await login.delete(phoneOptout).where(eq(phoneOptout.e164, number));
    await dropTestWorkspaces(login, [A, B]);
    await cleanupTestUsers(login, admins);
    await db.$client.end();
    await login.$client.end();
  });

  test("blocked for every workspace, shown and removable only where it was added", async () => {
    await as(A, () => phone.addOptout(actor(0), number));
    expect(await as(B, () => phone.isOptedOut(number))).toBe(true);
    expect(await list(A, 0)).toHaveLength(1);
    expect(await list(B, 1)).toEqual([]);

    const [entry] = await list(A, 0);
    await as(B, () => phone.removeOptout(actor(1), entry!.id));
    expect(await list(A, 0)).toHaveLength(1);

    // B may block it too, which tells B nothing about A's entry.
    await as(B, () => phone.addOptout(actor(1), number));
    expect(await list(B, 1)).toHaveLength(1);
    await as(A, () => phone.removeOptout(actor(0), entry!.id));
    expect(await list(A, 0)).toEqual([]);
    expect(await as(A, () => phone.isOptedOut(number))).toBe(true);
    const [mine] = await list(B, 1);
    await as(B, () => phone.removeOptout(actor(1), mine!.id));
    expect(await as(A, () => phone.isOptedOut(number))).toBe(false);
  });

  test("a caller who asks on a call is on the list of the workspace that was called", async () => {
    await as(B, () => phone.optOutCaller(number));
    expect(await list(B, 1)).toHaveLength(1);
    expect(await list(A, 0)).toEqual([]);
    expect(await as(A, () => phone.isOptedOut(number))).toBe(true);
  });
});
