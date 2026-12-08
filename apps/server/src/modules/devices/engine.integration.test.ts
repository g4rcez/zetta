/**
 * A bot that runs on its owner's computer, with real parts all the way through:
 * - The server is the real app on a real Postgres, with a workspace for the person and another for a stranger, and the real login lookup.
 * - The computer is the real desktop companion (`apps/desktop`, imported as code) with its real engine runner, over a real WebSocket.
 * - The engine is a real program: a stand-in `claude` (a shell script that prints the stream-json Claude Code prints), started in its own
 *   process group, so "nothing is left running" is checked with `pgrep`, not assumed.
 * Needs the test database (`ZETTA_TEST_DB=embedded bun test`).
 */
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb, tenant } from "@zetta/db";
import { eq, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { botPlacement, device } from "@zetta/db/schema/devices";
import { auditEvent } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { workspace, workspaceMember } from "@zetta/db/schema/workspaces";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApprovals } from "../../../../desktop/src/bun/companion/approvals";
import { createCompanion } from "../../../../desktop/src/bun/companion/client";
import { createEngineRunner } from "../../../../desktop/src/bun/companion/engine";
import { createGrants } from "../../../../desktop/src/bun/companion/policy";
import { createRegistry } from "../../../../desktop/src/bun/registry";
import { createTokenStore } from "../../../../desktop/src/bun/token-store";
import { createApp } from "../../app";
import { cleanupTestUsers, dropTestWorkspaces } from "../../test-support/db-cleanup";
import { streamOnComputer } from "../chat/device-engine";
import { HarnessError } from "../chat/harness";
import { createIdentityAccess, issueBackgroundActor } from "../identity/access";
import { createWorkspaceLookup } from "../workspaces/lookup";
import { createDeviceEngines } from "./engine";
import { createDeviceHub } from "./hub";
import { attentionCards, createOwnerChannel } from "./owner-channel";
import { createPlacements } from "./placement";
import { createDeviceService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const PERSON = `eng-a-${uuidv7()}`;
const STRANGER = `eng-b-${uuidv7()}`;
const TAG = uuidv7().slice(-8);
const WS_A = uuidv7();
const WS_B = uuidv7();

suite("a bot that runs on its owner's computer", () => {
  const dir = mkdtempSync(join(tmpdir(), "zetta-engine-it-"));
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const admin = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never, {
    wall: "off",
  });
  const lookup = createWorkspaceLookup(db);
  const access = createIdentityAccess(
    {
      api: {
        async getSession({ headers }) {
          const id = headers.get("x-test-user");
          return id ? { user: { id } } : null;
        },
      },
    },
    lookup,
  );
  const hub = createDeviceHub({ timeoutMs: 5_000 });
  /** Every order the server sent to a computer, so a test can read the id of a run. */
  const sent: { deviceId: string; order: any }[] = [];
  const spyHub = {
    online: hub.online,
    send: (deviceId: string, data: string) => {
      try {
        sent.push({ deviceId, order: JSON.parse(data) });
      } catch {}
      return hub.send(deviceId, data);
    },
  };
  const owner = createOwnerChannel({ hub, cards: attentionCards(db) });
  const devices = createDeviceService({
    db,
    hub,
    ownerAccess: owner.ownerAccess,
    offers: owner,
  });
  const engines = createDeviceEngines({ hub: spyHub, owner });
  const placements = createPlacements(db);
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    devices: {
      access,
      devices,
      hub,
      owner,
      placements,
      auth: {
        $context: Promise.resolve({ baseURL: "http://127.0.0.1/api/auth" }),
        api: { getJwks: async () => ({ keys: [] }) },
        handler: () => new Response("n/a"),
      } as never,
      resource: "http://127.0.0.1/api/mcp",
      actorFor: (id) => issueBackgroundActor(lookup, id),
    },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });

  // ---- the computer ----------------------------------------------------------------------------------------------------------
  const exe = join(dir, "claude");
  const record = join(dir, "last-run.txt");
  const registry = createRegistry(join(dir, "servers.json"));
  const tokens = createTokenStore(join(dir, "tokens.json"), undefined, null);
  let installed = true;
  const companion = createCompanion({
    registry,
    tokens,
    grants: createGrants(join(dir, "grants.json")),
    approvals: createApprovals({ timeoutMs: 3_000 }),
    engine: createEngineRunner({
      root: join(dir, "bots"),
      home: dir,
      env: { HOME: dir, USER: "p", PATH: "/usr/bin:/bin", ZETTA_SECRET: "must-not-reach-it" },
      which: () => (installed ? exe : null),
    }),
    accessToken: async () => null,
  });
  let serverId = "";
  let deviceId = "";
  let otherDeviceId = "";
  let botId = "";
  let fixtureBotId = "";
  let origin = "";

  const atHome = <T>(work: () => T): T => tenant.run(WS_A, work);
  const until = async (check: () => boolean | Promise<boolean>, ms = 4_000) => {
    for (let i = 0; i < ms / 25; i++) {
      if (await check()) return true;
      await Bun.sleep(25);
    }
    return false;
  };
  const alive = (needle: string) => Bun.spawnSync(["pgrep", "-f", needle]).exitCode === 0;
  const headers = (as: string) => ({
    "x-test-user": as,
    origin: "http://web.test",
    "content-type": "application/json",
  });
  const api = async (as: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${origin}${path}`, {
      method,
      headers: headers(as),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  };
  /** One turn of the bot, the way the chat runs it: where does it run, then run it there. */
  const turn = async (prompt: string, signal?: AbortSignal) => {
    const place = await atHome(() => placements.placeOf(botId));
    expect(place).toBeDefined();
    const items: unknown[] = [];
    let error = "";
    try {
      for await (const x of streamOnComputer(
        { harness: "claude-code", prompt, model: "sonnet", botId, ...(signal ? { signal } : {}) },
        place!,
        { engines },
      ))
        items.push(x);
    } catch (e) {
      error = e instanceof HarnessError ? e.code : `other:${String(e)}`;
    }
    return { items, error };
  };
  const script = (extra = "") => {
    writeFileSync(
      exe,
      `#!/bin/sh
for a; do last="$a"; done
{ pwd; env | sort; printf 'ARGS:'; for a in "$@"; do printf '[%s]' "$a"; done; echo; } > ${record}
echo '{"type":"system","subtype":"init"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"on it"},{"type":"tool_use","name":"Grep","input":{"pattern":"X"}}]}}'
${extra}
printf '{"type":"result","subtype":"success","is_error":false,"result":"pong: %s","usage":{"input_tokens":3,"output_tokens":2}}\\n' "$last"
`,
    );
    chmodSync(exe, 0o755);
  };

  beforeAll(async () => {
    const now = new Date();
    await admin.insert(user).values(
      [PERSON, STRANGER].map((id) => ({
        id,
        name: id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await admin.insert(membership).values(
      [PERSON, STRANGER].map((userId) => ({
        userId,
        status: "active" as const,
        joinedAt: now,
        updatedAt: now,
      })),
    );
    await admin.insert(workspace).values([
      { id: WS_A, slug: `eng-a-${TAG}`, name: "Runs bots" },
      { id: WS_B, slug: `eng-b-${TAG}`, name: "Somebody else" },
    ]);
    await admin.insert(workspaceMember).values([
      { workspaceId: WS_A, userId: PERSON, role: "owner", status: "active" },
      { workspaceId: WS_B, userId: STRANGER, role: "member", status: "active" },
    ]);
    const mk = (name: string, harness: "claude-code" | "fixture") => ({
      workspaceId: WS_A,
      ownerUserId: PERSON,
      name,
      slug: `eng-${uuidv7().slice(-12)}`,
      kind: "specialist" as const,
      visibility: "private" as const,
      harness,
    });
    const rows = await admin
      .insert(bot)
      .values([mk("Pong bot", "claude-code"), mk("Fixture bot", "fixture")])
      .returning({ id: bot.id, name: bot.name });
    botId = rows.find((r) => r.name === "Pong bot")!.id;
    fixtureBotId = rows.find((r) => r.name === "Fixture bot")!.id;
    app.listen({ port: 0, hostname: "127.0.0.1" });
    origin = `http://127.0.0.1:${app.server!.port}`;
    const person = (await issueBackgroundActor(lookup, PERSON))!;
    const paired = await atHome(() =>
      devices.create(person, { name: "Test Mac", platform: "darwin" }),
    );
    deviceId = paired.device.id;
    const second = await atHome(() =>
      devices.create(person, { name: "Other Mac", platform: "darwin" }),
    );
    otherDeviceId = second.device.id;
    const remote = registry.add({
      name: "Test Server",
      kind: "remote",
      webOrigin: "http://web.test",
      apiOrigin: origin,
    });
    serverId = remote.id;
    tokens.set(remote.id, { accessToken: "a", refreshToken: "r", expiresAt: 9e15, scope: "x" });
    tokens.setDevice(remote.id, {
      deviceId: paired.device.id,
      credential: paired.credential,
      enabled: true,
    });
    companion.start();
    expect(await until(() => companion.state(serverId).connected)).toBe(true);
    script();
  });
  afterAll(async () => {
    companion.stop();
    app.stop(true);
    await admin.$client.query("delete from device where owner_user_id = any($1)", [
      [PERSON, STRANGER],
    ]);
    await dropTestWorkspaces(admin, [WS_A, WS_B]);
    await admin.execute(sql`delete from zetta.workspace where id in (${WS_A}, ${WS_B})`);
    await cleanupTestUsers(admin, [PERSON, STRANGER]);
    rmSync(dir, { recursive: true, force: true });
  });

  test("a bot runs on the server until its owner puts it on a computer, and only the owner, only on their own, shared, Claude Code bot", async () => {
    expect((await api(PERSON, "GET", `/api/bots/${botId}/placement`)).json).toEqual({
      placement: "server",
      deviceId: null,
      deviceName: null,
    });
    // A stranger does not see the bot; a bot that is not Claude Code cannot go; a computer the bot is not shared with cannot take it.
    expect((await api(STRANGER, "GET", `/api/bots/${botId}/placement`)).status).toBe(404);
    expect((await api(STRANGER, "PUT", `/api/bots/${botId}/placement`, { deviceId })).status).toBe(
      404,
    );
    expect(
      (await api(PERSON, "PUT", `/api/bots/${fixtureBotId}/placement`, { deviceId })).status,
    ).toBe(409);
    expect((await api(PERSON, "PUT", `/api/bots/${botId}/placement`, { deviceId })).status).toBe(
      404,
    );
    // Shared (Studio > Computers decides that), the owner may.
    const person = (await issueBackgroundActor(lookup, PERSON))!;
    await atHome(() => devices.setBots(person, deviceId, [botId, fixtureBotId]));
    const put = await api(PERSON, "PUT", `/api/bots/${botId}/placement`, { deviceId });
    expect(put).toMatchObject({
      status: 200,
      json: { placement: "computer", deviceId, deviceName: "Test Mac" },
    });
    expect((await api(PERSON, "GET", `/api/bots/${botId}/placement`)).json.deviceId).toBe(deviceId);
    // A body that is not one of the two shapes is refused.
    expect(
      (await api(PERSON, "PUT", `/api/bots/${botId}/placement`, { deviceId: "not-a-uuid" })).status,
    ).toBe(400);
    expect(
      (await api(PERSON, "PUT", `/api/bots/${botId}/placement`, { deviceId, extra: 1 })).status,
    ).toBe(400);
    // The record says where, never what.
    const rows = await admin.select().from(auditEvent).where(eq(auditEvent.subjectId, botId));
    expect(rows.map((r) => r.detail)).toContain("placement:computer");
  });

  test("until the person lets their bots run on the computer, the bot's turn fails with a clear reason and nothing starts", async () => {
    expect(await until(() => owner.ownerAccess(deviceId) || true)).toBe(true);
    expect(owner.botRuns(deviceId)).toBe(false);
    rmSync(record, { force: true });
    const { error, items } = await turn("say hello");
    expect(error).toBe("computer_unavailable");
    expect(items).toEqual([]);
    expect(existsSync(record)).toBe(false);
  });

  test("with the switch on, a real turn runs there: the bot's own folder, a trimmed environment, activity and the reply come back", async () => {
    expect(companion.setBotRuns(serverId, true)).toBe(true);
    expect(await until(() => owner.botRuns(deviceId))).toBe(true);
    expect((await atHome(() => devices.list(PERSON))).find((d) => d.id === deviceId)).toMatchObject(
      { botRuns: true },
    );
    const { items, error } = await turn("say hello");
    expect(error).toBe("");
    expect(items).toEqual([
      { activity: "on it" },
      { activity: 'Searching "X"' },
      "pong: say hello",
    ]);
    const seen = readFileSync(record, "utf8");
    expect(seen).toContain(join(dir, "bots", serverId, botId, "work"));
    expect(seen).toContain("ARGS:[-p]");
    expect(seen).toContain("[say hello]");
    expect(seen).not.toContain("ZETTA_SECRET");
    expect(seen).not.toContain("must-not-reach-it");
  });

  test("Stop in the chat ends the engine on the computer, and nothing it started is left running", async () => {
    script(`sleep 47.6203 & sleep 47.6204`);
    const stop = new AbortController();
    const running = turn("take long", stop.signal);
    expect(await until(() => alive("sleep 47.6203"))).toBe(true);
    stop.abort();
    const { error } = await running;
    expect(error).toBe("cancelled");
    expect(await until(async () => !alive("sleep 47.620"))).toBe(true);
    expect(engines.count()).toBe(0);
  });

  test("taking the switch back at the computer ends a run that is going on", async () => {
    script(`sleep 47.7203 & sleep 47.7204`);
    const running = turn("take long");
    expect(await until(() => alive("sleep 47.7203"))).toBe(true);
    companion.setBotRuns(serverId, false);
    const { error } = await running;
    expect(error).toBe("cancelled");
    expect(await until(async () => !alive("sleep 47.720"))).toBe(true);
    expect(await until(() => !owner.botRuns(deviceId))).toBe(true);
    // The computer is not relying on the server's check: told to start anyway (a server that was tricked), it still does nothing.
    rmSync(record, { force: true });
    hub.send(
      deviceId,
      JSON.stringify({ type: "engine_start", id: "forced-1", botId, args: ["-p", "hi"] }),
    );
    await Bun.sleep(300);
    expect(existsSync(record)).toBe(false);
    // And the next turn is refused by the server before anything is asked.
    expect((await turn("again")).error).toBe("computer_unavailable");
    companion.setBotRuns(serverId, true);
    expect(await until(() => owner.botRuns(deviceId))).toBe(true);
  });

  test("a computer that goes away in the middle of a run ends it as unavailable, and the engine stops there", async () => {
    script(`sleep 47.8203 & sleep 47.8204`);
    const running = turn("take long");
    expect(await until(() => alive("sleep 47.8203"))).toBe(true);
    companion.stop();
    const { error } = await running;
    expect(error).toBe("computer_unavailable");
    expect(await until(async () => !alive("sleep 47.820"))).toBe(true);
    expect(engines.count()).toBe(0);
    companion.start();
    expect(await until(() => companion.state(serverId).connected)).toBe(true);
    expect(await until(() => owner.botRuns(deviceId))).toBe(true);
  });

  test("a computer without Claude Code says so, and the bot is told", async () => {
    installed = false;
    // The switch is about to be heard again: the computer offers bot runs only when it can.
    companion.setBotRuns(serverId, false);
    companion.setBotRuns(serverId, true);
    await Bun.sleep(100);
    expect(owner.botRuns(deviceId)).toBe(false);
    expect((await turn("hi")).error).toBe("computer_unavailable");
    installed = true;
    companion.setBotRuns(serverId, false);
    companion.setBotRuns(serverId, true);
    expect(await until(() => owner.botRuns(deviceId))).toBe(true);
  });

  test("another computer cannot speak for a run it was not given", async () => {
    script(`sleep 47.9203 & sleep 47.9204`);
    sent.length = 0;
    const running = turn("take long");
    expect(await until(() => alive("sleep 47.9203"))).toBe(true);
    const start = sent.find((s) => s.order.type === "engine_start")!;
    expect(start.deviceId).toBe(deviceId);
    // The other computer (connected, as far as the owner channel knows) forges output and an end for that run.
    await owner.connected({
      id: otherDeviceId,
      ownerUserId: PERSON,
      workspaceId: WS_A,
      name: "Other Mac",
    });
    await owner.handle(otherDeviceId, {
      type: "engine_out",
      id: start.order.id,
      data: '{"type":"result","result":"HIJACKED"}\n',
    });
    await owner.handle(otherDeviceId, { type: "engine_end", id: start.order.id, code: 0 });
    await Bun.sleep(150);
    expect(alive("sleep 47.9203")).toBe(true);
    expect(engines.count()).toBe(1);
    // The run is still the real computer's: stopping it ends it, and it never said HIJACKED.
    const stop = new AbortController();
    void stop;
    for (const s of sent.filter((s) => s.order.type === "engine_start"))
      hub.send(s.deviceId, JSON.stringify({ type: "engine_cancel", id: s.order.id }));
    const { items } = await running;
    expect(JSON.stringify(items)).not.toContain("HIJACKED");
    expect(await until(async () => !alive("sleep 47.920"))).toBe(true);
    await owner.gone(otherDeviceId);
  });

  test("a computer that was removed leaves the bot with no computer: it does not move to the server", async () => {
    const person = (await issueBackgroundActor(lookup, PERSON))!;
    await atHome(() => devices.setBots(person, deviceId, [botId]));
    const sharedPlace = await atHome(() => placements.placeOf(botId));
    expect(sharedPlace?.deviceId).toBe(deviceId);
    // No longer shared with the bot: as good as gone.
    await atHome(() => devices.setBots(person, deviceId, []));
    expect(await atHome(() => placements.placeOf(botId))).toEqual({
      deviceId: null,
      deviceName: "Test Mac",
    });
    expect((await turn("hi")).error).toBe("computer_unavailable");
    // Back to the server by the owner's own choice.
    expect(
      (await api(PERSON, "PUT", `/api/bots/${botId}/placement`, { deviceId: null })).json.placement,
    ).toBe("server");
    expect(await atHome(() => placements.placeOf(botId))).toBeUndefined();
    const left = await admin.select().from(botPlacement).where(eq(botPlacement.botId, botId));
    expect(left).toHaveLength(0);
  });

  test("the row of a revoked computer keeps the bot placed, with no computer", async () => {
    const person = (await issueBackgroundActor(lookup, PERSON))!;
    await atHome(() => devices.setBots(person, otherDeviceId, [botId]));
    await api(PERSON, "PUT", `/api/bots/${botId}/placement`, { deviceId: otherDeviceId });
    await atHome(() => devices.revoke(person, otherDeviceId));
    const place = await atHome(() => placements.placeOf(botId));
    expect(place).toBeDefined();
    expect(place!.deviceId).toBeNull();
    expect(
      (await admin.select().from(device).where(eq(device.id, otherDeviceId)))[0]!.revokedAt,
    ).not.toBeNull();
  });
});
