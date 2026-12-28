import { expect, test } from "bun:test";
import { createInstallationKeyAdmin } from "./installation-key";

const OLD = "c0000000-0000-7000-8000-000000000001";
const NEW = "c0000000-0000-7000-8000-000000000002";

/** An installation whose settings hold `saved`, and the connections `owner` saved, in memory. */
function installation(
  saved: string | null,
  o: { member?: boolean; state?: string; fails?: boolean } = {},
) {
  const now = { saved, revoked: [] as { id: string; revision: number; by: string }[] };
  const admin = createInstallationKeyAdmin(
    {
      owner: async () => "owner",
      actorFor: async (userId) => (o.member === false ? null : ({ userId } as never)),
      connections: {
        byId: async (_: unknown, id: string) => ({ id, state: o.state ?? "active", revision: 7 }),
        revoke: async (a: { userId: string }, id: string, revision: number) => {
          if (o.fails) throw new Error("store down");
          now.revoked.push({ id, revision, by: a.userId });
        },
      } as never,
    },
    {
      read: async () => now.saved,
      write: async (id) => {
        now.saved = id;
      },
    },
  );
  return { admin, now };
}

test("the first key revokes nothing", async () => {
  const { admin, now } = installation(null);
  await admin.set(NEW);
  expect(now).toEqual({ saved: NEW, revoked: [] });
});

test("a new key revokes the old one, as the person who saved it", async () => {
  const { admin, now } = installation(OLD);
  await admin.set(NEW);
  expect(now).toEqual({ saved: NEW, revoked: [{ id: OLD, revision: 7, by: "owner" }] });
});

test("the same key again revokes nothing", async () => {
  const { admin, now } = installation(OLD);
  await admin.set(OLD);
  expect(now).toEqual({ saved: OLD, revoked: [] });
});

test("removing the key revokes it", async () => {
  const { admin, now } = installation(OLD);
  await admin.set(null);
  expect(now).toEqual({ saved: null, revoked: [{ id: OLD, revision: 7, by: "owner" }] });
});

test("a key of someone who left the workspace is replaced and not revoked", async () => {
  const { admin, now } = installation(OLD, { member: false });
  await admin.set(NEW);
  expect(now).toEqual({ saved: NEW, revoked: [] });
});

test("a key that is already revoked is not revoked again", async () => {
  const { admin, now } = installation(OLD, { state: "revoked" });
  await admin.set(NEW);
  expect(now).toEqual({ saved: NEW, revoked: [] });
});

test("the new key stays saved when the old one cannot be revoked", async () => {
  const { admin, now } = installation(OLD, { fails: true });
  await admin.set(NEW);
  expect(now).toEqual({ saved: NEW, revoked: [] });
});
