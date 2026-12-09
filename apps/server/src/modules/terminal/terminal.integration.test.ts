/**
 * A person at a phone runs commands on their computer and on the server, over real sockets and real processes on this machine:
 *
 * - The server is the real app (routes, WebSocket, device hub, owner channel, terminal service) on its own port, with a real database.
 * - The computer is the real desktop companion (`apps/desktop`, imported as code: it needs no window). It connects to the server the way the
 *   app does, and it runs what it is told in a real `/bin/sh`, as whoever runs this test.
 * - The phone is plain HTTP: `POST` to start, an event stream to read, `DELETE` to stop.
 *
 * Nothing is faked between those three. What this checks is what a person would see, and that a stopped or refused command is really
 * dead on the computer (`pgrep`), not only reported so.
 *
 * It runs twice. "plain" is the simple identity most tests use. "workspaces" is the shape a real server has: the person and the stranger are
 * in workspaces of their own, every request works under the database wall, and the lookup is the real one.
 *
 * Needs the test database (`ZETTA_TEST_DB=embedded bun test`).
 */
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb, tenant } from "@zetta/db";
import { and, eq, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { auditEvent } from "@zetta/db/schema/features";
import { device } from "@zetta/db/schema/devices";
import { membership } from "@zetta/db/schema/identity";
import { workspace, workspaceMember } from "@zetta/db/schema/workspaces";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
// The desktop app's own code, as it runs on a person's computer.
import { createApprovals } from "../../../../desktop/src/bun/companion/approvals";
import { createCompanion } from "../../../../desktop/src/bun/companion/client";
import { createScreenCapture } from "../../../../desktop/src/bun/companion/screen";
import { createGrants } from "../../../../desktop/src/bun/companion/policy";
import { createRegistry } from "../../../../desktop/src/bun/registry";
import { createTokenStore } from "../../../../desktop/src/bun/token-store";
import { createApp } from "../../app";
import { cleanupTestUsers, dropTestWorkspaces } from "../../test-support/db-cleanup";
import { createDeviceHub } from "../devices/hub";
import { attentionCards, createOwnerChannel } from "../devices/owner-channel";
import { createDeviceService } from "../devices/service";
import {
  createIdentityAccess,
  createMembershipLookup,
  issueBackgroundActor,
} from "../identity/access";
import { hostRunner } from "../playground/runner-host";
import { createWorkspaceLookup } from "../workspaces/lookup";
import { createServerRunner } from "./server-runner";
import { createTerminal, type RunEvent } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
for (const mode of ["plain", "workspaces"] as const) {
  const PERSON = `term-a-${uuidv7()}`;
  const STRANGER = `term-b-${uuidv7()}`;
  const TAG = uuidv7().slice(-8);
  const WS_A = uuidv7();
  const WS_B = uuidv7();

  suite(
    `running commands from another device, on a real computer and on the server (${mode})`,
    () => {
      const dir = mkdtempSync(join(tmpdir(), "zetta-terminal-"));

      // ---- the server ------------------------------------------------------------------------------------------------------------
      const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
      /** The login itself, past the wall between workspaces: for seeding, for reading what the server wrote, and for cleaning up. */
      const admin = createDb(
        { DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never,
        {
          wall: "off",
        },
      );
      const lookup = mode === "workspaces" ? createWorkspaceLookup(db) : createMembershipLookup(db);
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
      const owner = createOwnerChannel({ hub, cards: attentionCards(db) });
      const devices = createDeviceService({
        db,
        hub,
        ownerAccess: owner.ownerAccess,
        offers: owner,
      });
      /** The administrator's `hostRunner` switch: whether code may run on the server host itself. */
      const hostAllowed = { value: false };
      const terminal = createTerminal({
        db,
        hub,
        owner,
        devices,
        server: createServerRunner({
          runners: { host: hostRunner },
          hostCode: () => hostAllowed.value,
        }),
        limits: { cancelGraceMs: 3_000 },
      });
      const stubAuth = {
        $context: Promise.resolve({ baseURL: "http://127.0.0.1/api/auth" }),
        api: { getJwks: async () => ({ keys: [] }) },
        handler: () => new Response("n/a"),
      };
      const app = createApp({
        auth: {
          handler: () => new Response("n/a"),
          api: { getSession: async () => null },
        } as never,
        devices: {
          access,
          devices,
          hub,
          owner,
          auth: stubAuth as never,
          resource: "http://127.0.0.1/api/mcp",
          actorFor: (id) => issueBackgroundActor(lookup, id),
        },
        terminal: { access, terminal },
        webOrigin: "http://web.test",
        desktopOrigins: [],
        drain: () => {},
      });
      let origin = "";
      let deviceId = "";

      // ---- the person's computer --------------------------------------------------------------------------------------------------
      const registry = createRegistry(join(dir, "servers.json"));
      const tokens = createTokenStore(join(dir, "tokens.json"), undefined, null);
      const companion = createCompanion({
        registry,
        tokens,
        grants: createGrants(join(dir, "grants.json")),
        approvals: createApprovals({ timeoutMs: 3_000 }),
        // The real thing on a Mac (the system's own screencapture); on any other system the computer says it has no screen to show.
        screen: createScreenCapture({ maxEdge: 800 }),
        accessToken: async () => null,
      });
      let serverId = "";

      // ---- the phone: plain HTTP ---------------------------------------------------------------------------------------------------
      const headers = (as: string) => ({
        "x-test-user": as,
        origin: "http://web.test",
        "content-type": "application/json",
      });
      const post = async (
        as: string,
        target: string,
        command: string,
        confirm?: "guarded",
      ): Promise<{ status: number; body: Record<string, any> }> => {
        const res = await fetch(`${origin}/api/terminal/runs`, {
          method: "POST",
          headers: headers(as),
          body: JSON.stringify({ target, command, ...(confirm && { confirm }) }),
        });
        return { status: res.status, body: (await res.json().catch(() => ({}))) as never };
      };
      const stop = (as: string, id: string) =>
        fetch(`${origin}/api/terminal/runs/${id}`, { method: "DELETE", headers: headers(as) });
      /** Reads the event stream of a run to its end (or until `onEvent` says enough). */
      const read = async (
        as: string,
        id: string,
        onEvent: (e: RunEvent, at: number) => void = () => {},
      ) => {
        const res = await fetch(`${origin}/api/terminal/runs/${id}/output`, {
          headers: headers(as),
        });
        if (res.status !== 200) return { status: res.status, events: [] as RunEvent[], text: "" };
        const events: RunEvent[] = [];
        const started = Date.now();
        const decoder = new TextDecoder();
        let buffer = "";
        for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
          buffer += decoder.decode(part, { stream: true });
          let at: number;
          while ((at = buffer.indexOf("\n\n")) >= 0) {
            const frame = buffer.slice(0, at);
            buffer = buffer.slice(at + 2);
            if (!frame.startsWith("data: ")) continue;
            const event = JSON.parse(frame.slice(6)) as RunEvent;
            events.push(event);
            onEvent(event, Date.now() - started);
          }
        }
        const text = events.flatMap((e) => (e.type === "chunk" ? [e.text] : [])).join("");
        return { status: 200, events, text };
      };
      const endOf = (events: RunEvent[]) =>
        events.find((e) => e.type === "end") as Extract<RunEvent, { type: "end" }>;
      /** Starts a command on the computer and reads it to its end. */
      const onComputer = async (command: string, confirm?: "guarded") => {
        const started = await post(PERSON, `device:${deviceId}`, command, confirm);
        expect(started.status).toBe(200);
        return read(PERSON, started.body.runId);
      };
      /** Work done outside a request, as the person: under the wall it must say whose workspace it is for. */
      const atHome = <T>(work: () => T): T =>
        mode === "workspaces" ? tenant.run(WS_A, work) : work();
      const alive = async (needle: string) => {
        const p = Bun.spawn(["pgrep", "-f", needle], { stdout: "pipe", stderr: "ignore" });
        await p.exited;
        return (await new Response(p.stdout).text()).trim().length > 0;
      };
      const until = async (check: () => boolean | Promise<boolean>, ms = 4_000) => {
        for (let i = 0; i < ms / 25; i++) {
          if (await check()) return true;
          await Bun.sleep(25);
        }
        return false;
      };
      const audits = async () =>
        admin
          .select()
          .from(auditEvent)
          .where(and(eq(auditEvent.ownerUserId, PERSON), eq(auditEvent.kind, "connection")));

      beforeAll(async () => {
        const now = new Date();
        await db.insert(user).values(
          [PERSON, STRANGER].map((id) => ({
            id,
            name: id,
            email: `${id}@example.invalid`,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
          })),
        );
        await db.insert(membership).values(
          [PERSON, STRANGER].map((userId) => ({
            userId,
            status: "active" as const,
            joinedAt: now,
            updatedAt: now,
          })),
        );
        if (mode === "workspaces") {
          await admin.insert(workspace).values([
            { id: WS_A, slug: `term-a-${TAG}`, name: "Runs commands" },
            { id: WS_B, slug: `term-b-${TAG}`, name: "Somebody else" },
          ]);
          await admin.insert(workspaceMember).values([
            { workspaceId: WS_A, userId: PERSON, role: "owner", status: "active" },
            { workspaceId: WS_B, userId: STRANGER, role: "member", status: "active" },
          ]);
        }
        app.listen({ port: 0, hostname: "127.0.0.1" });
        origin = `http://127.0.0.1:${app.server!.port}`;
        // The computer pairs (as the app does after sign-in) and keeps its connection open.
        const person = (await issueBackgroundActor(lookup, PERSON))!;
        const pair = () =>
          devices.create(person, {
            name: "Test Mac",
            platform: process.platform === "darwin" ? "darwin" : "linux",
          });
        const paired = await (mode === "workspaces" ? tenant.run(WS_A, pair) : pair());
        deviceId = paired.device.id;
        const remote = registry.add({
          name: "Test Server",
          kind: "remote",
          webOrigin: "http://web.test",
          apiOrigin: origin,
        });
        serverId = remote.id;
        tokens.set(serverId, { accessToken: "a", refreshToken: "r", expiresAt: 9e15, scope: "x" });
        tokens.setDevice(serverId, { deviceId, credential: paired.credential, enabled: true });
        companion.start();
        expect(await until(() => companion.state(serverId).connected)).toBe(true);
        expect(await until(() => hub.online(deviceId))).toBe(true);
      });
      afterAll(async () => {
        companion.stop();
        app.stop(true);
        await admin.$client.query("delete from device where owner_user_id = any($1)", [
          [PERSON, STRANGER],
        ]);
        if (mode === "workspaces") {
          await dropTestWorkspaces(admin, [WS_A, WS_B]);
          await admin.execute(sql`delete from zetta.workspace where id in (${WS_A}, ${WS_B})`);
        }
        await cleanupTestUsers(admin, [PERSON, STRANGER]);
        rmSync(dir, { recursive: true, force: true });
      });

      test("until the person turns the switch on at the computer, nothing can be run on it, and the page is told why", async () => {
        expect(companion.state(serverId).ownerAccess).toBe(false);
        const res = await post(PERSON, `device:${deviceId}`, "echo should-not-run");
        expect(res.status).toBe(503);
        expect(res.body.error.message).toContain("does not take commands from your other devices");
        // Even an order sent straight to the computer is refused there: the server is not trusted to have asked.
        const marker = join(tmpdir(), `zetta-terminal-sneaky-${TAG}.txt`);
        hub.send(
          deviceId,
          JSON.stringify({
            type: "run_start",
            id: "sneaky-1",
            command: `touch ${marker}`,
            confirmed: false,
          }),
        );
        await Bun.sleep(300);
        expect(existsSync(marker)).toBe(false);
      });

      test("with the switch on, a command runs on the computer, as the person, and its output and exit code come back", async () => {
        expect(companion.setOwnerAccess(serverId, true)).toBe(true);
        expect(await until(() => owner.ownerAccess(deviceId))).toBe(true);
        expect(
          (await atHome(() => devices.list(PERSON))).find((d) => d.id === deviceId),
        ).toMatchObject({
          online: true,
          ownerAccess: true,
        });

        const r = await onComputer("echo hello from the computer; pwd; echo oops >&2; exit 5");
        expect(r.status).toBe(200);
        expect(r.text).toContain("hello from the computer");
        // It ran on this machine, in the person's own home folder.
        expect(r.text).toContain(homedir());
        expect(r.text).toContain("oops");
        expect(endOf(r.events)).toMatchObject({ status: "done", exitCode: 5, truncated: false });
      });

      test("it is a stream: the first line is there while the command still runs", async () => {
        const started = await post(
          PERSON,
          `device:${deviceId}`,
          "echo first; sleep 1; echo second",
        );
        const seen: { text: string; at: number }[] = [];
        const r = await read(PERSON, started.body.runId, (e, at) => {
          if (e.type === "chunk") seen.push({ text: e.text, at });
        });
        expect(r.text).toBe("first\nsecond\n");
        const first = seen.find((s) => s.text.includes("first"))!;
        const second = seen.find((s) => s.text.includes("second"))!;
        expect(first.at).toBeLessThan(700);
        expect(second.at).toBeGreaterThanOrEqual(900);
      });

      test("a page that opens late, or again, reads the output from the start", async () => {
        const started = await post(PERSON, `device:${deviceId}`, "echo one; echo two");
        const first = await read(PERSON, started.body.runId);
        const again = await read(PERSON, started.body.runId);
        expect(again.text).toBe(first.text);
        expect(again.text).toBe("one\ntwo\n");
        expect(endOf(again.events).status).toBe("done");
      });

      test("a command that deletes needs the person's confirmation, and with it really deletes", async () => {
        const file = join(tmpdir(), `zetta-terminal-${TAG}.txt`);
        writeFileSync(file, "x");
        const refused = await post(PERSON, `device:${deviceId}`, `rm -f ${file}`);
        expect(refused.status).toBe(409);
        expect(refused.body.error.code).toBe("NEEDS_CONFIRM");
        expect(refused.body.error.message).toContain("rm");
        expect(existsSync(file)).toBe(true);

        const r = await onComputer(`rm -f ${file}`, "guarded");
        expect(endOf(r.events)).toMatchObject({ status: "done", exitCode: 0 });
        expect(existsSync(file)).toBe(false);
      });

      test("the computer asks for that confirmation itself, whatever the server says", async () => {
        const file = join(tmpdir(), `zetta-terminal-direct-${TAG}.txt`);
        writeFileSync(file, "x");
        // A server that skipped its own check: the order reaches the computer unconfirmed.
        hub.send(
          deviceId,
          JSON.stringify({
            type: "run_start",
            id: "direct-1",
            command: `rm -f ${file}`,
            confirmed: false,
          }),
        );
        await Bun.sleep(400);
        expect(existsSync(file)).toBe(true);
        rmSync(file, { force: true });
      });

      test("Stop ends the command at once, and nothing it started is left running on the computer", async () => {
        const needle = "sleep 31.4415";
        const started = await post(
          PERSON,
          `device:${deviceId}`,
          `echo started; ${needle}; echo never`,
        );
        expect(started.status).toBe(200);
        expect(await until(() => alive(needle))).toBe(true);
        const reading = read(PERSON, started.body.runId);
        const t0 = Date.now();
        expect((await stop(PERSON, started.body.runId)).status).toBe(200);
        const r = await reading;
        expect(Date.now() - t0).toBeLessThan(2_500);
        expect(endOf(r.events)).toMatchObject({ exitCode: null });
        expect(r.text).toContain("started");
        expect(r.text).not.toContain("never");
        expect(await until(async () => !(await alive(needle)))).toBe(true);
      });

      test("taking the say back at the computer stops what is running, and new commands are refused", async () => {
        const needle = "sleep 32.7183";
        const started = await post(PERSON, `device:${deviceId}`, needle);
        expect(await until(() => alive(needle))).toBe(true);
        const reading = read(PERSON, started.body.runId);
        companion.setOwnerAccess(serverId, false);
        const r = await reading;
        expect(endOf(r.events).status).toBe("stopped");
        expect(await until(async () => !(await alive(needle)))).toBe(true);
        expect(await until(() => !owner.ownerAccess(deviceId))).toBe(true);
        expect((await post(PERSON, `device:${deviceId}`, "echo no")).status).toBe(503);
        companion.setOwnerAccess(serverId, true);
        expect(await until(() => owner.ownerAccess(deviceId))).toBe(true);
      });

      test("only a few commands run at once", async () => {
        const needle = "sleep 33.4021";
        const ids: string[] = [];
        for (let i = 0; i < 3; i++) {
          const r = await post(PERSON, `device:${deviceId}`, needle);
          expect(r.status).toBe(200);
          ids.push(r.body.runId);
        }
        const fourth = await post(PERSON, `device:${deviceId}`, "echo four");
        expect(fourth.status).toBe(429);
        expect(fourth.body.error.code).toBe("BUSY");
        await Promise.all(ids.map((id) => stop(PERSON, id)));
        await Promise.all(ids.map((id) => read(PERSON, id)));
        expect(await until(async () => !(await alive(needle)))).toBe(true);
        expect((await post(PERSON, `device:${deviceId}`, "echo again")).status).toBe(200);
      });

      describe.skipIf(process.platform !== "darwin")("seeing the computer's screen", () => {
        const shot = (as: string, id = deviceId, extra: Record<string, string> = {}) =>
          fetch(`${origin}/api/devices/${id}/screen`, {
            headers: { "x-test-user": as, origin: "http://web.test", ...extra },
          });
        const viewings = async () => (await audits()).filter((r) => r.detail === "screen:viewed");

        test("with the switch on, a real picture of this Mac's screen comes back, and is never cached", async () => {
          companion.setOwnerAccess(serverId, true);
          expect(await until(() => owner.screen(deviceId))).toBe(true);
          expect(
            (await atHome(() => devices.list(PERSON))).find((d) => d.id === deviceId),
          ).toMatchObject({ screen: true, ownerAccess: true });
          const res = await shot(PERSON);
          expect(res.status).toBe(200);
          expect(res.headers.get("content-type")).toBe("image/jpeg");
          expect(res.headers.get("cache-control")).toBe("no-store");
          const bytes = new Uint8Array(await res.arrayBuffer());
          expect(Array.from(bytes.slice(0, 3))).toEqual([0xff, 0xd8, 0xff]);
          expect(bytes.length).toBeGreaterThan(5_000);
        });

        test("looking again and again is one viewing on the record, not one entry per picture", async () => {
          const before = (await viewings()).length;
          for (let i = 0; i < 3; i++) expect((await shot(PERSON)).status).toBe(200);
          expect((await viewings()).length).toBe(before);
          expect(before).toBe(1);
        });

        test("without the switch the computer refuses by itself, whatever the server thinks", async () => {
          companion.setOwnerAccess(serverId, false);
          expect(await until(() => !owner.ownerAccess(deviceId))).toBe(true);
          expect((await shot(PERSON)).status).toBe(403);
          // The server is not the only gate: asked directly, the computer says no too.
          await expect(hub.call(deviceId, "screenshot", {})).rejects.toBeDefined();
          expect(
            (await atHome(() => devices.list(PERSON))).find((d) => d.id === deviceId),
          ).toMatchObject({ screen: false });
          companion.setOwnerAccess(serverId, true);
          expect(await until(() => owner.screen(deviceId))).toBe(true);
        });

        test("somebody else, or nobody, gets nothing", async () => {
          expect((await shot(STRANGER)).status).toBe(404);
          const anonymous = await fetch(`${origin}/api/devices/${deviceId}/screen`, {
            headers: { origin: "http://web.test" },
          });
          expect(anonymous.status).toBe(401);
        });
      });

      test("somebody else cannot start, read or stop a person's commands, or use their computer", async () => {
        const started = await post(PERSON, `device:${deviceId}`, "echo private-output; sleep 0.3");
        const mine = started.body.runId as string;
        expect((await post(STRANGER, `device:${deviceId}`, "echo hijack")).status).toBe(404);
        expect((await read(STRANGER, mine)).status).toBe(404);
        expect((await stop(STRANGER, mine)).status).toBe(404);
        const owned = await read(PERSON, mine);
        expect(owned.text).toContain("private-output");
        expect(owned.text).not.toContain("hijack");
      });

      test("a computer can only speak for the commands it was given", async () => {
        const needle = "sleep 34.2290";
        const started = await post(PERSON, `device:${deviceId}`, `echo real; ${needle}`);
        const id = started.body.runId as string;
        const reading = read(PERSON, id);
        expect(await until(() => alive(needle))).toBe(true);
        // Another person's computer, connected to this server, claims output and an end for this run.
        const strangers = {
          id: uuidv7(),
          ownerUserId: STRANGER,
          name: "Other",
          workspaceId: uuidv7(),
        };
        await owner.connected(strangers);
        await owner.handle(strangers.id, { type: "run_output", id, chunk: "FORGED" });
        await owner.handle(strangers.id, { type: "run_end", id, exitCode: 0, truncated: false });
        await Bun.sleep(150);
        // The command is still running: the forged end did not close it.
        expect(await alive(needle)).toBe(true);
        await stop(PERSON, id);
        const r = await reading;
        expect(r.text).toContain("real");
        expect(r.text).not.toContain("FORGED");
        expect(endOf(r.events).status).toBe("cancelled");
        await owner.gone(strangers.id);
      });

      test("a computer that goes away ends its commands as unreachable, and the command stops there", async () => {
        const needle = "sleep 35.1108";
        const started = await post(PERSON, `device:${deviceId}`, needle);
        expect(await until(() => alive(needle))).toBe(true);
        const reading = read(PERSON, started.body.runId);
        companion.stop();
        const r = await reading;
        expect(endOf(r.events).status).toBe("unreachable");
        expect(await until(async () => !(await alive(needle)))).toBe(true);
        expect(await until(() => !hub.online(deviceId))).toBe(true);
        const offline = await post(PERSON, `device:${deviceId}`, "echo no");
        expect(offline.status).toBe(503);
        expect(offline.body.error.message).toContain("not connected");
      });

      test("on the server it runs in the sandbox only when the server has somewhere safe to run, and says what happened", async () => {
        hostAllowed.value = false;
        const refused = await post(PERSON, "server", "echo from-server");
        expect(refused.status).toBe(503);
        expect(refused.body.error.message).toContain("nowhere safe");

        hostAllowed.value = true;
        const ran = await post(PERSON, "server", "echo from-server; echo bad >&2; exit 4");
        expect(ran.status).toBe(200);
        const r = await read(PERSON, ran.body.runId);
        expect(r.text).toContain("from-server");
        expect(r.text).toContain("bad");
        expect(endOf(r.events)).toMatchObject({ status: "done", exitCode: 4 });
      });

      test("a command on the server can be stopped, and what it started goes with it", async () => {
        hostAllowed.value = true;
        const needle = "sleep 36.5577";
        const started = await post(PERSON, "server", needle);
        expect(await until(() => alive(needle))).toBe(true);
        const reading = read(PERSON, started.body.runId);
        expect((await stop(PERSON, started.body.runId)).status).toBe(200);
        const r = await reading;
        expect(endOf(r.events).status).toBe("cancelled");
        expect(await until(async () => !(await alive(needle)))).toBe(true);
      });

      test("a request that is not a command is refused before anything happens", async () => {
        for (const bad of [
          { target: "somewhere", command: "echo x" },
          { target: "device:not-a-uuid", command: "echo x" },
          { target: "server", command: "   " },
          { target: "server", command: "x".repeat(2_001) },
          { target: "server", command: "echo\0x" },
        ]) {
          const res = await fetch(`${origin}/api/terminal/runs`, {
            method: "POST",
            headers: headers(PERSON),
            body: JSON.stringify(bad),
          });
          expect(res.status).toBe(400);
        }
        // From a page that is not the app's, nothing is accepted.
        const foreign = await fetch(`${origin}/api/terminal/runs`, {
          method: "POST",
          headers: { ...headers(PERSON), origin: "http://evil.test" },
          body: JSON.stringify({ target: "server", command: "echo x" }),
        });
        expect(foreign.status).toBe(403);
        // And signed out, nobody runs anything.
        const anonymous = await fetch(`${origin}/api/terminal/runs`, {
          method: "POST",
          headers: { origin: "http://web.test", "content-type": "application/json" },
          body: JSON.stringify({ target: "server", command: "echo x" }),
        });
        expect(anonymous.status).toBe(401);
      });

      test.skipIf(mode !== "workspaces")(
        "everything a run touches belongs to the person's own workspace, and nobody in another one can reach it",
        async () => {
          // The person is placed in their workspace, and so is their computer.
          const actor = (await issueBackgroundActor(lookup, PERSON))!;
          expect(actor.workspaceId).toBe(WS_A);
          const [row] = await admin
            .select({ w: device.workspaceId })
            .from(device)
            .where(eq(device.id, deviceId));
          expect(row!.w).toBe(WS_A);
          // The stranger stands in another workspace: that computer does not exist for them.
          const stranger = (await issueBackgroundActor(lookup, STRANGER))!;
          expect(stranger.workspaceId).toBe(WS_B);
          expect((await post(STRANGER, `device:${deviceId}`, "echo hijack")).status).toBe(404);
          // The record of what ran is written in the person's workspace, also when a timer or a socket ended the run.
          const rows = await audits();
          expect(rows.length).toBeGreaterThan(3);
          expect(rows.every((r) => r.workspaceId === WS_A)).toBe(true);
        },
      );

      test("every run is on the record by where it ran and how it ended, and never by what it said", async () => {
        const rows = await audits();
        const details = rows.map((r) => r.detail);
        expect(details).toContain("run:device");
        expect(details).toContain("run:server");
        expect(rows.map((r) => r.outcome)).toEqual(
          expect.arrayContaining(["ok", "cancelled", "timeout", "failed"]),
        );
        const everything = JSON.stringify(rows);
        for (const secret of ["echo", "private-output", "hello from the computer", "sleep"])
          expect(everything).not.toContain(secret);
      });
    },
  );
}
