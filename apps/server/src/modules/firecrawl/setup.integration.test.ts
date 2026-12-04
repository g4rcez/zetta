// A member asks for Firecrawl, the person who runs the server installs it from their Catch up, and the member is told. Real rows in two
// workspaces, through the wall; the container engine is a stand-in.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { uuidv7 } from "@zetta/core/uuid";
import { createDb, tenant } from "@zetta/db";
import { and, eq, inArray, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { attentionItem } from "@zetta/db/schema/features";
import { installationIdentity, membership } from "@zetta/db/schema/identity";
import { workspace, workspaceMember } from "@zetta/db/schema/workspaces";

import { cleanupTestUsers, dropTestWorkspaces } from "../../test-support/db-cleanup";
import { createCatchUpActions } from "../catch-up/act";
import { type ActiveActor, issueBackgroundActor } from "../identity/access";
import { createWorkspaceLookup } from "../workspaces/lookup";
import { createFirecrawlSetup } from "./setup";
import { StackError, type Containers, type Stack } from "./stack";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const ADDRESS = "http://127.0.0.1:34000";

suite("installing Firecrawl for the server", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const owner = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never, {
    wall: "off",
  });
  const tag = uuidv7().slice(-8);
  const ROOT = `fc-root-${tag}`;
  const MEMBER = `fc-member-${tag}`;
  const A = uuidv7();
  const B = uuidv7();
  const lookup = createWorkspaceLookup(db);

  let containers: Containers = "none";
  let broken = false;
  let stored = "";
  const stack: Stack = {
    problem: async () => null,
    containers: async () => containers,
    address: async () => (containers === "none" ? null : ADDRESS),
    answers: async () => true,
    ensureRunning: async () => {},
    remove: async () => {
      containers = "none";
    },
    install: async () => {
      if (broken) throw new StackError("The download failed: offline");
      containers = "running";
      return ADDRESS;
    },
  };
  const settings = {
    get: async () => stored,
    set: async (_actor: unknown, _key: unknown, value: unknown) => {
      stored = value as string;
    },
    unset: async () => {
      stored = "";
    },
  } as never;
  const setup = createFirecrawlSetup(db, { standing: lookup, stack, settings });
  const actions = createCatchUpActions({ db, services: setup } as never);
  let root: ActiveActor;
  let member: ActiveActor;

  const cards = (userId: string, kind: "service_install" | "service_ready") =>
    owner
      .select()
      .from(attentionItem)
      .where(
        and(
          eq(attentionItem.ownerUserId, userId),
          eq(attentionItem.kind, kind),
          inArray(attentionItem.status, ["open", "acknowledged"]),
        ),
      );

  beforeAll(async () => {
    const now = new Date();
    await owner.insert(user).values(
      [ROOT, MEMBER].map((id) => ({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await owner.insert(membership).values(
      [ROOT, MEMBER].map((userId) => ({
        userId,
        status: "active" as const,
        joinedAt: now,
        updatedAt: now,
      })),
    );
    await owner
      .insert(installationIdentity)
      .values({ id: 1, adminUserId: ROOT, bootstrappedAt: now })
      .onConflictDoUpdate({ target: installationIdentity.id, set: { adminUserId: ROOT } });
    await owner.insert(workspace).values([
      { id: A, slug: `fc-a-${tag}`, name: "Runs it" },
      { id: B, slug: `fc-b-${tag}`, name: "Asks" },
    ]);
    await owner.insert(workspaceMember).values([
      { workspaceId: A, userId: ROOT, role: "owner", status: "active" },
      { workspaceId: B, userId: MEMBER, role: "member", status: "active" },
    ]);
    root = (await issueBackgroundActor(lookup, ROOT))!;
    member = (await issueBackgroundActor(lookup, MEMBER))!;
  });

  beforeEach(async () => {
    containers = "none";
    broken = false;
    stored = "";
    await owner.execute(
      sql`delete from zetta.attention_item where owner_user_id in (${ROOT}, ${MEMBER})`,
    );
  });

  afterAll(async () => {
    await owner.delete(installationIdentity).where(eq(installationIdentity.id, 1));
    await dropTestWorkspaces(owner, [A, B]);
    await owner.execute(sql`delete from zetta.workspace where id in (${A}, ${B})`);
    await cleanupTestUsers(owner, [ROOT, MEMBER]);
    await db.$client.end();
    await owner.$client.end();
  });

  test("a member cannot install or remove, only ask; the person who runs it does not ask", async () => {
    await expect(setup.install(member)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setup.remove(member)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setup.request(root)).rejects.toMatchObject({ code: "INVALID" });
  });

  test("installing from the card saves the address and tells the person who asked", async () => {
    await tenant.run(B, () => setup.request(member));
    await tenant.run(B, () => setup.request(member));
    const open = await cards(ROOT, "service_install");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ workspaceId: A, resultLink: "/plugins/firecrawl" });
    expect((await setup.status(member)).requested).toBe(true);

    await tenant.run(A, () => actions.act(root, open[0]!.id, {}));
    await setup.settled();

    expect(stored).toBe(ADDRESS);
    expect(await cards(ROOT, "service_install")).toHaveLength(0);
    expect((await cards(MEMBER, "service_ready"))[0]).toMatchObject({ workspaceId: B });
    expect(await setup.status(member)).toMatchObject({ may: "ask", setUp: "yes", address: "" });
    expect(await setup.status(root)).toMatchObject({
      may: "install",
      phase: "idle",
      containers: "running",
      address: ADDRESS,
      error: null,
    });
  });

  test("an install that fails brings the request back, saying why", async () => {
    await tenant.run(B, () => setup.request(member));
    broken = true;
    await tenant.run(A, () => setup.install(root));
    await setup.settled();
    const open = await cards(ROOT, "service_install");
    expect(open).toHaveLength(1);
    expect(open[0]!.detail).toContain("offline");
    expect(stored).toBe("");
    expect((await setup.status(root)).error).toContain("offline");
  });

  test("removing clears the address Zetta saved, not one the person typed", async () => {
    await tenant.run(A, () => setup.install(root));
    await setup.settled();
    await tenant.run(A, () => setup.remove(root));
    expect(stored).toBe("");

    await tenant.run(A, () => setup.install(root));
    await setup.settled();
    stored = "https://fc.example.invalid";
    await tenant.run(A, () => setup.remove(root));
    expect(stored).toBe("https://fc.example.invalid");
  });
});
