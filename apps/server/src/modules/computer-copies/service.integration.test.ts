// Saved copies of a bot's computer, with real bot and audit rows: one series of the shared folder per person and one of the sign-ins per
// bot, who may list and restore, the bot's tool (never from a routine or a loop, a card first), the HTTP routes, and the audit trail. Folders are temporary; the browser is a stand-in. Needs ZETTA_TEST_DB=embedded.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { uuidv7 } from "@zetta/core/uuid";
import { waitFor } from "@zetta/core/wait-for";
import { createDb, tenant } from "@zetta/db";
import { and, eq, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { auditEvent } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { workspace, workspaceMember } from "@zetta/db/schema/workspaces";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import type { ActiveActor } from "../identity/access";
import { AccessError } from "../identity/access";
import { createComputerCopyRoutes } from "./routes";
import { createComputerCopyService, type BotCallArgs, type BotCallContext } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const tag = uuidv7().slice(-8);
const OWNER = `cc-owner-${tag}`;
const ADMIN = `cc-admin-${tag}`;
const MEMBER = `cc-member-${tag}`;
const ORIGIN = "https://zetta.example.invalid";

suite("saved copies of a bot's computer", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  /** The login, past the wall between workspaces: only to set up and check another workspace. */
  const login = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never, {
    wall: "off",
  });
  const elsewhere = uuidv7();
  let otherBot = "";
  let plainBot = "";
  let base = "";
  let teamBot = "";
  let privateBot = "";
  let workspaceId = "";
  const actor = (userId: string, isAdmin = false) =>
    ({ userId, isAdmin, workspaceId }) as unknown as ActiveActor;
  let service: ReturnType<typeof createComputerCopyService>;
  const inWs = <T>(work: () => Promise<T>) => tenant.run(workspaceId, work);

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "zetta-cc-"));
    const now = new Date();
    await db.insert(user).values(
      [OWNER, ADMIN, MEMBER].map((id) => ({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await db.insert(membership).values(
      [OWNER, ADMIN, MEMBER].map((userId) => ({
        userId,
        status: "active" as const,
        joinedAt: now,
        updatedAt: now,
      })),
    );
    const make = async (visibility: "team" | "private", codeAccess = true, name?: string) => {
      const [b] = await db
        .insert(bot)
        .values({
          ownerUserId: OWNER,
          kind: "specialist",
          visibility,
          name: name ?? `Copies ${uuidv7().slice(-6)}`,
          slug: `cc-${uuidv7().slice(-10)}`,
          harness: "codex",
          onboarded: true,
          codeAccess,
          computerMode: "browser",
        } as never)
        .returning();
      workspaceId = b!.workspaceId;
      return b!.id;
    };
    teamBot = await make("team");
    privateBot = await make("private", true, "Reviewer");
    plainBot = await make("team", false, "Writer");
    service = createComputerCopyService({
      db,
      root: join(base, "copies"),
      browserRoot: join(base, "browser"),
      codeDir: (userId) => join(base, "code", userId),
      browser: { isOpen: () => false, close: async () => {} },
    });
    await mkdir(join(base, "code", OWNER, "repo"), { recursive: true });
    await writeFile(join(base, "code", OWNER, "repo", "a.txt"), "day one");
    for (const [id, value] of [
      [teamBot, "c1"],
      [privateBot, "r1"],
    ] as const) {
      await mkdir(dirname(cookies(id)), { recursive: true });
      await writeFile(cookies(id), value);
    }
  });
  const cookies = (botId: string) =>
    join(base, "browser", "profiles", OWNER, `b-${botId}`, "Cookies");
  const repo = () => join(base, "code", OWNER, "repo", "a.txt");
  const listOf = (botId: string, who = OWNER) => inWs(() => service.list(actor(who), botId));
  const settled = (botId: string) =>
    waitFor(
      async () => {
        const l = await listOf(botId);
        return l.restoring === "no" && l.lastRestore?.outcome !== "restoring" ? l : undefined;
      },
      { timeoutMs: 4000, intervalMs: 20, message: "still restoring" },
    );
  afterAll(async () => {
    if (otherBot) await login.delete(bot).where(eq(bot.id, otherBot));
    await login.delete(workspaceMember).where(eq(workspaceMember.userId, OWNER));
    await login.delete(workspace).where(eq(workspace.id, elsewhere));
    await login.$client.end();
    await cleanupTestUsers(db, [OWNER, ADMIN, MEMBER]);
    await db.$client.end();
    await rm(base, { recursive: true, force: true });
  });

  test("the daily pass saves the shared folder once and each bot's sign-ins, once a day", async () => {
    await inWs(() => service.tick());
    await inWs(() => service.tick());
    const team = await listOf(teamBot);
    const reviewer = await listOf(privateBot);
    const files = (l: typeof team) => l.items.filter((c) => c.series === "shared");
    const signIns = (l: typeof team) => l.items.filter((c) => c.series === "bot");
    // One series of files for the two code bots, and one of sign-ins each.
    expect(files(team)).toHaveLength(1);
    expect(files(reviewer).map((c) => c.id)).toEqual(files(team).map((c) => c.id));
    expect(files(team)[0]).toMatchObject({ kind: "daily", files: "saved", profile: "off" });
    expect(signIns(team)).toHaveLength(1);
    expect(signIns(reviewer)).toHaveLength(1);
    expect(signIns(team)[0]).toMatchObject({ files: "off", profile: "saved" });
    expect(signIns(team)[0]!.id).not.toBe(signIns(reviewer)[0]!.id);
    expect(team.sharedWith).toEqual(["Reviewer"]);
    expect(team.filesAccess).toBe("on");
    expect(team.restoring).toBe("no");
    // A bot without code access has no part in the folder.
    const plain = await listOf(plainBot);
    expect(plain).toMatchObject({ filesAccess: "off", sharedWith: [], items: [] });
    // Never a path in what the page reads.
    expect(JSON.stringify(team)).not.toContain(base);
  });

  test("only the owner or an administrator may see and restore; others get 403 or 404", async () => {
    expect((await inWs(() => service.list(actor(ADMIN, true), teamBot))).items).toHaveLength(2);
    await expect(listOf(teamBot, MEMBER)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    await expect(listOf(privateBot, MEMBER)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const copy = (await listOf(teamBot)).items.find((c) => c.series === "shared")!;
    await expect(
      inWs(() => service.restore(actor(MEMBER), teamBot, { files: copy.id })),
    ).rejects.toBeInstanceOf(AccessError);
  });

  test("an administrator restores the sign-ins but not the shared files: only the folder's owner does", async () => {
    const copies = await listOf(teamBot);
    const shared = copies.items.find((c) => c.series === "shared")!;
    const own = copies.items.find((c) => c.series === "bot");
    expect(copies.filesRestore).toBe("yes");
    expect((await inWs(() => service.list(actor(ADMIN, true), teamBot))).filesRestore).toBe("no");
    await expect(
      inWs(() => service.restore(actor(ADMIN, true), teamBot, { files: shared.id })),
    ).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    // Nothing started: the sign-ins are still the administrator's to restore.
    if (own)
      await inWs(() => service.restore(actor(ADMIN, true), teamBot, { profile: own.id })).then(
        (r) => r.done,
      );
  });

  test("over HTTP: list, restore of the files (202) rolls both bots back, refusals", async () => {
    const app = createComputerCopyRoutes(
      {
        list: (a, id) => inWs(() => service.list(a, id)),
        restore: (a, b, c) => inWs(() => service.restore(a, b, c)),
      },
      { requireActive: async (h) => actor(h.get("x-who")!, h.get("x-admin") === "yes") },
      [ORIGIN],
    );
    const get = (who: string, id: string) =>
      app.handle(
        new Request(`http://local/api/bots/${id}/computer-copies`, { headers: { "x-who": who } }),
      );
    expect((await get(OWNER, teamBot)).status).toBe(200);
    expect((await get(MEMBER, teamBot)).status).toBe(403);
    expect((await get(MEMBER, privateBot)).status).toBe(404);
    const body = (await (await get(OWNER, teamBot)).json()) as {
      items: { id: string; series: string }[];
      nextCursor: null;
    };
    expect(body.nextCursor).toBeNull();
    const files = body.items.find((c) => c.series === "shared")!.id;
    const post = (who: string, pick: object, origin = ORIGIN) =>
      app.handle(
        new Request(`http://local/api/bots/${teamBot}/computer-copies/restore`, {
          method: "POST",
          headers: { "x-who": who, origin, "content-type": "application/json" },
          body: JSON.stringify(pick),
        }),
      );
    expect((await post(OWNER, { files }, "https://evil.example.invalid")).status).toBe(403);
    expect((await post(MEMBER, { files })).status).toBe(403);
    expect((await post(OWNER, { files: uuidv7() })).status).toBe(404);
    expect((await post(OWNER, {})).status).toBe(400);
    expect((await post(OWNER, { files, extra: "x" })).status).toBe(400);
    await writeFile(repo(), "day two");
    await writeFile(cookies(teamBot), "c2");
    const ok = await post(OWNER, { files });
    expect(ok.status).toBe(202);
    const after = await settled(teamBot);
    expect(after.lastRestore).toMatchObject({ outcome: "done", files: { copyId: files } });
    // The folder both bots use is back; no bot's sign-ins were touched.
    expect(await readFile(repo(), "utf8")).toBe("day one");
    expect(await readFile(cookies(teamBot), "utf8")).toBe("c2");
    expect(await readFile(cookies(privateBot), "utf8")).toBe("r1");
    // The state from before is in the shared series, so the other bot sees it too.
    expect(
      (await listOf(privateBot)).items.some(
        (c) => c.series === "shared" && c.kind === "before_restore",
      ),
    ).toBe(true);
  });

  test("restoring the sign-ins leaves the files untouched", async () => {
    const copy = (await listOf(teamBot)).items.find(
      (c) => c.series === "bot" && c.kind === "daily",
    )!;
    await writeFile(repo(), "day three");
    await (
      await inWs(() => service.restore(actor(OWNER), teamBot, { profile: copy.id }))
    ).done;
    expect(await readFile(cookies(teamBot), "utf8")).toBe("c1");
    expect(await readFile(repo(), "utf8")).toBe("day three");
  });

  test("a bot lists the copies; a restore needs the person's chat and a card that names the other bots", async () => {
    const who = { id: teamBot, name: "Copies" };
    const call = (args: BotCallArgs, ctx: BotCallContext, as = OWNER) =>
      inWs(() => service.botCall(actor(as), who, args, ctx));
    const listed = await call({ action: "list" }, { approved: false, asked: false });
    expect(listed.result).toContain("Browser sign-ins");
    expect(listed.result).toContain("also used by Reviewer");
    expect(listed.result).not.toContain(base);
    const items = (await listOf(teamBot)).items;
    const files = items.findLast((c) => c.series === "shared")!;
    const signIns = items.findLast((c) => c.series === "bot")!;
    // A routine, a loop or a room never restores, approved or not.
    for (const ctx of [
      { approved: false, asked: false },
      { approved: true, asked: false, heldIn: { loopId: uuidv7() } },
      { approved: true, asked: false, heldIn: { discussionId: uuidv7() } },
    ]) {
      const r = await call({ action: "restore", files: files.id }, ctx);
      expect(r.card).toBeUndefined();
      expect(r.result).toContain("never from a routine");
    }
    // A copy of one part is not a copy of the other.
    const wrong = await call(
      { action: "restore", sign_ins: files.id },
      { approved: false, asked: true },
    );
    expect(wrong.card).toBeUndefined();
    expect(wrong.result).toContain("no saved copy");
    // Asked in the person's chat: a card that names the day, what goes back and who else it affects. Nothing changes yet.
    const asked = await call(
      { action: "restore", files: files.id },
      { approved: false, asked: true },
    );
    expect(asked.card?.title).toBe(
      `Restore to ${files.at.slice(0, 10)} ${files.at.slice(11, 16)} UTC`,
    );
    expect(asked.card?.diff[0]?.to).toContain("shared working folder");
    expect(asked.card?.diff[1]?.to).toContain("sign-ins are not touched");
    expect(asked.card?.diff.at(-1)).toMatchObject({
      field: "other bots affected",
      to: "Reviewer",
    });
    expect(asked.card?.note).toContain("Reviewer");
    const only = await call(
      { action: "restore", sign_ins: signIns.id },
      { approved: false, asked: true },
    );
    expect(only.card?.diff.map((d) => d.field)).toEqual(["computer", "what changes"]);
    expect(only.card?.diff[1]?.to).toContain("working folder is not touched");
    expect(only.card?.note).not.toContain("Reviewer");
    expect((await listOf(teamBot)).restoring).toBe("no");
    // Someone who may not restore gets nothing, even approved.
    const refused = await call(
      { action: "restore", files: files.id },
      { approved: true, asked: true },
      MEMBER,
    );
    expect(refused.result).toContain("only the person who owns");
    // Approved: it starts.
    await writeFile(repo(), "day four");
    const approved = await call(
      { action: "restore", sign_ins: signIns.id, files: files.id },
      { approved: true, asked: false },
    );
    expect(approved.result).toContain("putting back");
    expect(approved.result).toContain("Reviewer");
    expect((await settled(teamBot)).lastRestore?.outcome).toBe("done");
    expect(await readFile(repo(), "utf8")).toBe("day one");
  });

  test("code bots in another workspace share the folder too: the owner reads their names, an administrator their number", async () => {
    await login.insert(workspace).values({ id: elsewhere, slug: `cc-${tag}`, name: "Elsewhere" });
    await login.insert(workspaceMember).values(
      [workspaceId, elsewhere].map((id) => ({
        workspaceId: id,
        userId: OWNER,
        role: "member" as const,
        status: "active" as const,
      })),
    );
    const [b] = await login
      .insert(bot)
      .values({
        workspaceId: elsewhere,
        ownerUserId: OWNER,
        kind: "specialist",
        visibility: "private",
        name: "Far away",
        slug: `cc-${uuidv7().slice(-10)}`,
        harness: "codex",
        onboarded: true,
        codeAccess: true,
      } as never)
      .returning();
    otherBot = b!.id;
    expect(await listOf(teamBot)).toMatchObject({
      sharedWith: ["Reviewer", "Far away"],
      sharedElsewhere: 0,
    });
    const admin = await inWs(() => service.list(actor(ADMIN, true), teamBot));
    expect(admin).toMatchObject({ sharedWith: ["Reviewer"], sharedElsewhere: 1 });
    expect(JSON.stringify(admin)).not.toContain("Far away");
  });

  test("each save and restore is on the audit trail", async () => {
    const rows = await inWs(() =>
      db
        .select({
          detail: auditEvent.detail,
          outcome: auditEvent.outcome,
          owner: auditEvent.ownerUserId,
        })
        .from(auditEvent)
        .where(
          and(eq(auditEvent.botId, teamBot), sql`${auditEvent.detail} like ${"computer_copy:%"}`),
        ),
    );
    const details = rows.map((r) => `${r.detail}/${r.outcome}`);
    expect(details).toContain("computer_copy:save/ok");
    expect(details).toContain("computer_copy:save_before_restore/ok");
    expect(details).toContain("computer_copy:restore_start/ok");
    expect(details).toContain("computer_copy:restore_start_shared/ok");
    expect(details).toContain("computer_copy:shared_before_restore/ok");
    expect(details).toContain("computer_copy:restored_shared/ok");
    expect(details).toContain("computer_copy:restored/ok");
    expect(details).toContain("computer_copy:bot_restore/denied");
  });
});
