// A member asks for an engine the server does not have, the person who runs it installs from their Catch up, and the member is told.
// Real rows in two workspaces, through the wall; the vendor's download is a stand-in.
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { uuidv7 } from "@zetta/core/uuid";
import { createDb, tenant } from "@zetta/db";
import { and, eq, inArray, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { attentionItem, auditEvent } from "@zetta/db/schema/features";
import { installationIdentity, membership } from "@zetta/db/schema/identity";
import { workspace, workspaceMember } from "@zetta/db/schema/workspaces";

import { cleanupTestUsers, dropTestWorkspaces } from "../../test-support/db-cleanup";
import { createCatchUpActions } from "../catch-up/act";
import { forgetHarnessVersions } from "../chat/harness";
import { harnessReadiness } from "../chat/harnesses";
import { type ActiveActor, issueBackgroundActor } from "../identity/access";
import { createWorkspaceLookup } from "../workspaces/lookup";
import { configureEngineInstall, installState, resetEngineInstall } from "./managed";
import { createEngineSetup } from "./setup";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const PROGRAM = "#!/bin/sh\necho 2.1.0\n";

suite("installing a missing engine", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const owner = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never, {
    wall: "off",
  });
  const tag = uuidv7().slice(-8);
  const ROOT = `eng-root-${tag}`;
  const MEMBER = `eng-member-${tag}`;
  const A = uuidv7();
  const B = uuidv7();
  const lookup = createWorkspaceLookup(db);
  const setup = createEngineSetup(db, { standing: lookup });
  const actions = createCatchUpActions({ db, engines: setup } as never);
  let root: ActiveActor;
  let member: ActiveActor;
  let binDir: string;
  let online: boolean;

  const cards = (userId: string, kind: "engine_install" | "engine_ready") =>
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
  /** The part of an install that runs after the button answers. */
  const until = async (done: () => Promise<boolean>) => {
    for (let i = 0; i < 200; i++) {
      if (await done()) return;
      await Bun.sleep(20);
    }
    throw new Error("it never happened");
  };
  const claude = async (userId: string) =>
    (await harnessReadiness(db, userId)).find((h) => h.harness === "claude-code")!;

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
      { id: A, slug: `eng-a-${tag}`, name: "Runs it" },
      { id: B, slug: `eng-b-${tag}`, name: "Asks" },
    ]);
    await owner.insert(workspaceMember).values([
      { workspaceId: A, userId: ROOT, role: "owner", status: "active" },
      { workspaceId: B, userId: MEMBER, role: "member", status: "active" },
    ]);
    root = (await issueBackgroundActor(lookup, ROOT))!;
    member = (await issueBackgroundActor(lookup, MEMBER))!;
  });

  beforeEach(async () => {
    resetEngineInstall();
    forgetHarnessVersions();
    if (binDir) await rm(binDir, { recursive: true, force: true });
    binDir = await mkdtemp(join(tmpdir(), "zetta-engine-setup-"));
    online = true;
    const checksum = createHash("sha256").update(PROGRAM).digest("hex");
    configureEngineInstall({
      binDir: () => binDir,
      platform: "linux",
      arch: "x64",
      musl: () => false,
      which: () => null,
      exec: async () => 0,
      fetch: async (address) => {
        if (!online) throw new Error("offline");
        if (address.endsWith("manifest.json"))
          return Response.json({ platforms: { "linux-x64": { checksum } } });
        return address.endsWith("/claude")
          ? new Response(PROGRAM)
          : new Response("no", { status: 404 });
      },
    });
    await owner.execute(
      sql`delete from zetta.attention_item where owner_user_id in (${ROOT}, ${MEMBER})`,
    );
  });

  afterAll(async () => {
    resetEngineInstall();
    forgetHarnessVersions();
    await rm(binDir, { recursive: true, force: true });
    await owner.delete(installationIdentity).where(eq(installationIdentity.id, 1));
    await dropTestWorkspaces(owner, [A, B]);
    await owner.execute(sql`delete from zetta.workspace where id in (${A}, ${B})`);
    await cleanupTestUsers(owner, [ROOT, MEMBER]);
    await db.$client.end();
    await owner.$client.end();
  });

  test("readiness offers the install for a missing engine", async () => {
    const before = await claude(MEMBER);
    expect(before).toMatchObject({
      status: "not_installed",
      source: null,
      setup: { way: "button", phase: "idle", error: null },
    });
  });

  test("a member cannot install, only ask", async () => {
    await expect(setup.install(member, "claude-code")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(setup.install(root, "opencode")).rejects.toMatchObject({ code: "INVALID" });
    await expect(setup.request(root, "claude-code")).rejects.toMatchObject({ code: "INVALID" });
  });

  test("a request reaches the person who runs the server, in their workspace, once", async () => {
    await tenant.run(B, () => setup.request(member, "claude-code"));
    await tenant.run(B, () => setup.request(member, "claude-code"));
    const open = await cards(ROOT, "engine_install");
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      workspaceId: A,
      subjectId: "claude-code",
      resultLink: "/studio/accounts?engine=claude-code",
    });
    expect(await setup.requested(member)).toEqual(["claude-code"]);
  });

  test("installing from the card closes it and tells the person who asked", async () => {
    await tenant.run(B, () => setup.request(member, "claude-code"));
    // Looked at before the install: the answer kept for a minute must not outlive it.
    expect((await claude(MEMBER)).status).toBe("not_installed");
    const [card] = await cards(ROOT, "engine_install");
    await tenant.run(A, () => actions.act(root, card!.id, {}));
    await until(async () => (await cards(MEMBER, "engine_ready")).length === 1);

    expect(await cards(ROOT, "engine_install")).toHaveLength(0);
    expect((await cards(MEMBER, "engine_ready"))[0]).toMatchObject({ workspaceId: B });
    expect(await claude(MEMBER)).toMatchObject({
      status: "installed",
      source: "zetta",
      setup: null,
    });
    const trail = await owner.select().from(auditEvent).where(eq(auditEvent.ownerUserId, ROOT));
    expect(trail.map((e) => [e.kind, e.outcome, e.detail])).toContainEqual([
      "engine_install",
      "ok",
      "claude-code",
    ]);
  });

  test("a download that fails brings the request back, saying why", async () => {
    await tenant.run(B, () => setup.request(member, "claude-code"));
    online = false;
    await tenant.run(A, () => setup.install(root, "claude-code"));
    await until(async () =>
      (await cards(ROOT, "engine_install")).some((c) => c.title.includes("could not")),
    );

    const open = await cards(ROOT, "engine_install");
    expect(open).toHaveLength(1);
    expect(open[0]!.detail).toContain("downloads.claude.ai");
    expect(await cards(MEMBER, "engine_ready")).toHaveLength(0);
    expect(installState("claude-code").phase).toBe("failed");
    expect(await claude(MEMBER)).toMatchObject({ setup: { phase: "failed" } });
  });

  test("where bot runs happen in a container, there is nothing to download", async () => {
    const runtime = process.env.ZETTA_HARNESS_RUNTIME;
    process.env.ZETTA_HARNESS_RUNTIME = "docker";
    try {
      await expect(setup.install(root, "claude-code")).rejects.toMatchObject({
        code: "UNAVAILABLE",
      });
    } finally {
      if (runtime === undefined) delete process.env.ZETTA_HARNESS_RUNTIME;
      else process.env.ZETTA_HARNESS_RUNTIME = runtime;
    }
  });
});
