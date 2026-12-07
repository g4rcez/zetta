/**
 * A remote Zetta server, a person's computer running the desktop app, and a web site that refuses the server's address as a bot, all
 * on this machine and talking over real sockets:
 *
 * - The server is the real app (routes, WebSocket, device service, egress gateway, the yt-dlp plugin) on its own port, with a real
 *   database. Nothing the desktop does reaches into it: they only share a TCP connection.
 * - The computer is the real desktop companion and tunnel (`apps/desktop`, imported as code: it needs no window to run). Its
 *   resolver and its way of connecting are the only things replaced, because the app refuses private addresses, which is all this
 *   machine has.
 * - The site has two faces. One is what the server's own address gets (a bot check); the other is what the person's connection gets.
 *   A program standing in for yt-dlp reaches the first when it goes out directly and the second when it is given `--proxy`.
 *
 * Needs the test database (`ZETTA_TEST_DB=embedded bun test`).
 */
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createDb, tenant } from "@zetta/db";
import { eq, and } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { device } from "@zetta/db/schema/devices";
import { auditEvent } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as httpServer, type Server as HttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
// The desktop app's own code, as it runs on a person's computer.
import { createApprovals } from "../../../../desktop/src/bun/companion/approvals";
import { dialBun } from "../../../../desktop/src/bun/companion/dial";
import { createCompanion } from "../../../../desktop/src/bun/companion/client";
import { createGrants } from "../../../../desktop/src/bun/companion/policy";
import {
  createSiteGrants,
  createUsage,
  DEFAULT_DAILY_CAP,
} from "../../../../desktop/src/bun/companion/sites";
import { COOL_OFF_MS, createTunnels } from "../../../../desktop/src/bun/companion/tunnel";
import { createRegistry } from "../../../../desktop/src/bun/registry";
import { createTokenStore } from "../../../../desktop/src/bun/token-store";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { createDeviceHub } from "../devices/hub";
import { createDeviceService } from "../devices/service";
import {
  createIdentityAccess,
  createMembershipLookup,
  issueBackgroundActor,
} from "../identity/access";
import { configureYtdlp, ytdlpPlugin } from "../integrations/plugins/ytdlp";
import type { PluginContext } from "../integrations/plugins/registry";
import { egressUseRecorder } from "./audit";
import { createEgressGateway } from "./gateway";
import { createEgressService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

/** The address the site is "at" on the internet. The desktop connects to it through the stand-in below. */
const SITE_IP = "93.184.216.34";
const VIDEO = `http://${SITE_IP}/watch?v=abc123`;
const OWNER = `egress-owner-${uuidv7()}`;

type Seen = { face: "server-address" | "home-address"; path: string };

suite("a site that refuses the server's address, reached through the person's computer", () => {
  const dir = mkdtempSync(join(tmpdir(), "zetta-home-egress-"));

  // ---- the site ----------------------------------------------------------------------------------------------------------------
  const seen: Seen[] = [];
  const PATTERN = (n: number) => Buffer.from(Uint8Array.from({ length: n }, (_, i) => i % 251));
  const bigBody = PATTERN(8_000_000);
  let sites: HttpServer[] = [];
  let serverFacePort = 0;
  let homeFacePort = 0;
  const listen = (s: HttpServer) =>
    new Promise<number>((r) =>
      s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)),
    );

  // ---- the remote server ------------------------------------------------------------------------------------------------------
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const lookup = createMembershipLookup(db);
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
  const hub = createDeviceHub({ timeoutMs: 5_000, openTimeoutMs: 5_000 });
  const devices = createDeviceService({ db, hub });
  const gateway = createEgressGateway({ hub });
  /** The administrator's switch (`homeEgress`). */
  const switchOn = { value: true };
  const egress = createEgressService({
    gateway,
    devices,
    enabled: async () => switchOn.value,
    bindUse: egressUseRecorder(db),
    botName: async () => "ops",
  });
  const stubAuth = {
    $context: Promise.resolve({ baseURL: "http://127.0.0.1/api/auth" }),
    api: { getJwks: async () => ({ keys: [] }) },
    handler: () => new Response("n/a"),
  };
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    devices: {
      access,
      devices,
      hub,
      auth: stubAuth as never,
      resource: "http://127.0.0.1/api/mcp",
      actorFor: (id) => issueBackgroundActor(lookup, id),
    },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  let apiOrigin = "";
  let botId = "";
  let deviceId = "";
  let credential = "";
  let actor: Awaited<ReturnType<typeof issueBackgroundActor>> & {};

  // ---- the person's computer --------------------------------------------------------------------------------------------------
  const registry = createRegistry(join(dir, "servers.json"));
  const tokens = createTokenStore(join(dir, "tokens.json"), undefined, null);
  const approvals = createApprovals({ timeoutMs: 3_000 });
  const siteGrants = createSiteGrants(join(dir, "sites.json"));
  const usage = createUsage(join(dir, "usage.json"));
  const askedAbout: string[] = [];
  /** What the person at the computer does when asked: allow for good, allow once, refuse, or not answer at all. */
  const person: { answer: "always" | "once" | "deny" | "ignore" } = { answer: "always" };
  /** The app's clock. A site the person refused is not asked about again for a while; each test starts after that while. */
  let clock = Date.now();
  const tunnels = createTunnels({
    now: () => clock,
    grants: siteGrants,
    usage,
    approvals,
    serverName: () => "Remote server",
    // The app refuses every private address, and this machine has only those: the site is reached at a public address that is
    // connected to the stand-in below.
    lookup: async (host) => (host === "intranet.example.invalid" ? ["10.0.0.9"] : [SITE_IP]),
    dial: () => dialBun("127.0.0.1", homeFacePort),
  });
  const companion = createCompanion({
    registry,
    tokens,
    grants: createGrants(join(dir, "grants.json")),
    approvals,
    sites: siteGrants,
    tunnels,
    accessToken: async () => null,
  });
  let serverId = "";
  const answering = setInterval(() => {
    for (const q of approvals.list()) {
      askedAbout.push(`${q.bot}|${q.method}|${q.detail}`);
      if (person.answer !== "ignore") approvals.decide(q.id, person.answer);
    }
  }, 10);

  // ---- a program that stands in for yt-dlp ----------------------------------------------------------------------------------
  // Out directly, it reaches the site the way the server's own address does. Given `--proxy`, it asks that proxy for a tunnel first.
  const fake = join(dir, "bin", "yt-dlp");
  const writeFake = () => {
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(
      fake,
      `#!${process.execPath}
const net = require("node:net");
const args = process.argv.slice(2);
const at = args.indexOf("--proxy");
const proxy = at >= 0 ? new URL(args[at + 1]) : null;
const target = new URL(args[args.length - 1]);
const fail = (text) => { process.stderr.write("ERROR: " + text + "\\n"); process.exit(1); };
const ask = (socket, then) => {
  let out = Buffer.alloc(0);
  socket.on("data", (d) => { out = Buffer.concat([out, d]); });
  socket.on("error", () => fail("connection failed"));
  socket.on("close", () => then(out));
};
const parse = (raw) => { const i = raw.indexOf("\\r\\n\\r\\n"); return { status: Number(/^HTTP\\/1\\.[01] (\\d+)/.exec(raw.subarray(0, i).toString())?.[1]), body: raw.subarray(i + 4).toString() }; };
const done = (raw) => { const r = parse(raw); if (r.status === 429) fail("[youtube] abc123: Sign in to confirm you're not a bot"); if (r.status !== 200) fail("HTTP Error " + r.status); process.stdout.write(r.body); process.exit(0); };
const get = (socket) => socket.write("GET " + target.pathname + target.search + " HTTP/1.1\\r\\nHost: " + target.host + "\\r\\nConnection: close\\r\\n\\r\\n");
if (!proxy) {
  const s = net.connect({ host: "127.0.0.1", port: ${"${SERVER_FACE}"} }, () => get(s));
  ask(s, done);
} else {
  const s = net.connect({ host: proxy.hostname, port: Number(proxy.port) });
  const auth = Buffer.from(decodeURIComponent(proxy.username) + ":" + decodeURIComponent(proxy.password)).toString("base64");
  s.on("connect", () => s.write("CONNECT " + target.hostname + ":" + (target.port || 80) + " HTTP/1.1\\r\\nHost: " + target.host + "\\r\\nProxy-Authorization: Basic " + auth + "\\r\\n\\r\\n"));
  let head = Buffer.alloc(0), tunnelled = false, rest = Buffer.alloc(0);
  s.on("data", (d) => {
    if (tunnelled) { rest = Buffer.concat([rest, d]); return; }
    head = Buffer.concat([head, d]);
    const i = head.indexOf("\\r\\n\\r\\n");
    if (i < 0) return;
    const status = Number(/^HTTP\\/1\\.[01] (\\d+)/.exec(head.toString())?.[1]);
    if (status !== 200) fail("Unable to connect to proxy: HTTP " + status);
    tunnelled = true; rest = head.subarray(i + 4); get(s);
  });
  s.on("error", () => fail("proxy connection failed"));
  s.on("close", () => done(rest));
}
`.replace("${SERVER_FACE}", String(serverFacePort)),
    );
    chmodSync(fake, 0o755);
  };

  const ctx = (config: Record<string, string> = {}): PluginContext =>
    ({ userId: OWNER, actorUserId: OWNER, botId, config }) as unknown as PluginContext;
  const info = (config?: Record<string, string>) => {
    const handler = ytdlpPlugin.tools!.find((t) => t.name === "info")!.handler;
    const call = () => handler(ctx(config), { url: VIDEO });
    return actor.workspaceId ? tenant.run(actor.workspaceId, call) : call();
  };
  const outcome = (p: Promise<unknown>) =>
    p.then(
      (v) => ({ ok: true as const, v: v as Record<string, unknown> }),
      (e: { code?: string; safe?: string; fix?: string }) => ({
        ok: false as const,
        code: e.code,
        safe: e.safe,
        fix: e.fix,
      }),
    );
  const until = async (check: () => boolean, ms = 6_000) => {
    const end = Date.now() + ms;
    while (!check() && Date.now() < end) await Bun.sleep(15);
    return check();
  };
  const goOnline = async () => {
    if (!hub.canTunnel(deviceId)) {
      companion.setPaused(false);
      await companion.enable(serverId);
    }
    expect(await until(() => hub.canTunnel(deviceId), 8_000)).toBe(true);
  };

  beforeAll(async () => {
    // The site.
    const face =
      (name: Seen["face"]) =>
      (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => {
        seen.push({ face: name, path: req.url ?? "" });
        if (name === "server-address") {
          res
            .writeHead(429, { "content-type": "text/plain" })
            .end("Sign in to confirm you're not a bot");
          return;
        }
        if (req.url?.startsWith("/watch")) {
          res.writeHead(200, { "content-type": "application/json" }).end(
            JSON.stringify({
              title: "A talk",
              uploader: "Someone",
              duration: 60,
              formats: [{ height: 720 }],
            }),
          );
        } else if (req.url === "/big") {
          res.writeHead(200, { "content-length": bigBody.length }).end(bigBody);
        } else if (req.url === "/slow") {
          res.writeHead(200);
          const timer = setInterval(() => res.write(Buffer.alloc(2_000, 1)), 40);
          res.on("close", () => clearInterval(timer));
        } else res.writeHead(404).end();
      };
    const serverFace = httpServer(face("server-address"));
    const homeFace = httpServer(face("home-address"));
    sites = [serverFace, homeFace];
    serverFacePort = await listen(serverFace);
    homeFacePort = await listen(homeFace);
    writeFake();

    // The server's people and bots.
    const now = new Date();
    await db.insert(user).values({
      id: OWNER,
      name: OWNER,
      email: `${OWNER}@example.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await db
      .insert(membership)
      .values({ userId: OWNER, status: "active", joinedAt: now, updatedAt: now });
    botId = (
      await db
        .insert(bot)
        .values({
          ownerUserId: OWNER,
          kind: "specialist",
          visibility: "private",
          name: "ops",
          slug: `ops-${uuidv7().slice(-8)}`,
        })
        .returning({ id: bot.id })
    )[0]!.id;
    actor = (await issueBackgroundActor(lookup, OWNER))!;
    const made = await devices.create(actor, { name: "Work laptop", platform: "darwin" });
    deviceId = made.device.id;
    credential = made.credential;
    await devices.setBots(actor, deviceId, [botId]);

    // The server listens for real.
    app.listen({ port: 0, hostname: "127.0.0.1" });
    apiOrigin = `http://127.0.0.1:${app.server!.port}`;

    // The computer finds it, and the plugin is told how to leave the server.
    serverId = registry.add({ kind: "remote", webOrigin: apiOrigin, apiOrigin }).id;
    tokens.setDevice(serverId, { deviceId, credential, enabled: true });
    configureYtdlp({
      exec: undefined,
      which: (name) => (name === "yt-dlp" ? fake : null),
      binDir: () => join(dir, "bin"),
      outDir: () => join(dir, "out"),
      stagingDir: () => join(dir, "staging"),
      egress: (who) => egress.lease({ ...who, reach: "host" }),
    });
    await companion.enable(serverId);
    expect(await until(() => hub.canTunnel(deviceId), 8_000)).toBe(true);
  }, 60_000);

  afterAll(async () => {
    clearInterval(answering);
    configureYtdlp({ egress: undefined });
    companion.stop();
    app.stop(true);
    for (const s of sites) s.close();
    await db.$client.query("delete from audit_event where owner_user_id = $1", [OWNER]);
    await db.$client.query("delete from device where owner_user_id = $1", [OWNER]);
    await cleanupTestUsers(db, [OWNER]);
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    seen.length = 0;
    askedAbout.length = 0;
    person.answer = "always";
    switchOn.value = true;
    clock += COOL_OFF_MS + 1;
    siteGrants.revokeServer(serverId);
    usage.setCap(serverId, DEFAULT_DAILY_CAP);
    await devices.setBots(actor, deviceId, [botId]);
    await goOnline();
  });
  afterEach(() => expect(gateway.count()).toBe(0));

  describe("the yt-dlp plugin", () => {
    test("goes out from the server first, is refused as a bot, and succeeds through the computer after the person allows the site", async () => {
      const r = await outcome(info());
      expect(r).toMatchObject({ ok: true, v: { title: "A talk", channel: "Someone" } });
      // The site saw the server's address once (refused) and the person's connection once (served): never the other way round.
      expect(seen).toEqual([
        { face: "server-address", path: "/watch?v=abc123" },
        { face: "home-address", path: "/watch?v=abc123" },
      ]);
      // The person was asked once, by the bot's name and the site.
      expect(askedAbout).toEqual([`ops|connect|${SITE_IP}`]);
      expect(hub.streamCount(deviceId)).toBe(0);
    });

    test("the use is on the record: who, which bot, which computer, and no address or content", async () => {
      await outcome(info());
      let rows: (typeof auditEvent.$inferSelect)[] = [];
      expect(
        await until(() => {
          void db
            .select()
            .from(auditEvent)
            .where(and(eq(auditEvent.subjectId, deviceId), eq(auditEvent.detail, "device:egress")))
            .then((r) => (rows = r));
          return rows.length > 0;
        }),
      ).toBe(true);
      expect(rows[0]).toMatchObject({ detail: "device:egress", outcome: "ok", botId });
      expect(JSON.stringify(rows)).not.toContain(SITE_IP);
    });

    test("a site the person already allowed is not asked about again", async () => {
      await outcome(info());
      askedAbout.length = 0;
      seen.length = 0;
      expect((await outcome(info())).ok).toBe(true);
      expect(askedAbout).toEqual([]);
    });

    test("when the person says no, the plugin says why in words and nothing reaches the site through their connection", async () => {
      person.answer = "deny";
      const r = await outcome(info());
      expect(r).toMatchObject({ ok: false, code: "BLOCKED" });
      expect(r.ok === false && r.safe).toContain("bot check");
      expect(r.ok === false && r.fix).toContain("Share this computer");
      expect(seen.filter((s) => s.face === "home-address")).toEqual([]);
    });

    test("when nobody answers in time, it is refused the same way", async () => {
      person.answer = "ignore";
      expect(await outcome(info())).toMatchObject({ ok: false, code: "BLOCKED" });
      expect(seen.filter((s) => s.face === "home-address")).toEqual([]);
    }, 20_000);

    test("switched off by the administrator, the plugin behaves as it did before: refused, explained, and nobody is asked", async () => {
      switchOn.value = false;
      expect(await outcome(info())).toMatchObject({ ok: false, code: "BLOCKED" });
      expect(askedAbout).toEqual([]);
      expect(seen).toEqual([{ face: "server-address", path: "/watch?v=abc123" }]);
    });

    test("a computer that is not shared with the bot is never used", async () => {
      await devices.setBots(actor, deviceId, []);
      expect(await outcome(info())).toMatchObject({ ok: false, code: "BLOCKED" });
      expect(askedAbout).toEqual([]);
      expect(seen.every((s) => s.face === "server-address")).toBe(true);
    });

    test("network 'server' never uses the computer, 'computer' always does", async () => {
      expect(await outcome(info({ network: "server" }))).toMatchObject({
        ok: false,
        code: "BLOCKED",
      });
      expect(seen).toEqual([{ face: "server-address", path: "/watch?v=abc123" }]);
      seen.length = 0;
      expect((await outcome(info({ network: "computer" }))).ok).toBe(true);
      expect(seen).toEqual([{ face: "home-address", path: "/watch?v=abc123" }]);
    });

    test("with the app paused the computer is not reachable, and it comes back when resumed", async () => {
      companion.setPaused(true);
      expect(await until(() => !hub.canTunnel(deviceId))).toBe(true);
      expect(await outcome(info({ network: "computer" }))).toMatchObject({
        ok: false,
        code: "NO_COMPUTER",
      });
      await goOnline();
      expect((await outcome(info({ network: "computer" }))).ok).toBe(true);
    });

    test("stopping the sharing on the computer ends the possibility at once, and the server sees it", async () => {
      companion.disable(serverId);
      expect(await until(() => !hub.online(deviceId))).toBe(true);
      expect(await outcome(info())).toMatchObject({ ok: false, code: "BLOCKED" });
    });
  });

  describe("what a lease is, for a bot's shell and for any program that takes a proxy", () => {
    const lease = async () => (await egress.lease({ userId: OWNER, botId, reach: "host" }))!;

    test("real curl reaches the site through it, and the site sees the person's connection", async () => {
      if (!Bun.which("curl")) return;
      const l = await lease();
      const p = Bun.spawn(["curl", "-sS", "-m", "20", "-x", l.url, VIDEO], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const out = await new Response(p.stdout).text();
      await p.exited;
      l.close();
      expect(JSON.parse(out)).toMatchObject({ title: "A talk" });
      expect(seen).toEqual([{ face: "home-address", path: "/watch?v=abc123" }]);
    });

    test("a large download arrives whole and in order, and the computer counts it", async () => {
      const before = usage.used(serverId);
      const l = await lease();
      const res = await fetch(`http://${SITE_IP}/big`, { proxy: l.url });
      const body = Buffer.from(await res.arrayBuffer());
      l.close();
      expect(res.status).toBe(200);
      expect(body.length).toBe(bigBody.length);
      expect(Bun.hash(body)).toBe(Bun.hash(bigBody));
      expect(usage.used(serverId) - before).toBeGreaterThanOrEqual(bigBody.length);
    }, 60_000);

    test("twenty requests at once on one lease: one question, all answered", async () => {
      const l = await lease();
      const results = await Promise.all(
        Array.from({ length: 20 }, () =>
          fetch(`http://${SITE_IP}/watch?v=${uuidv7().slice(-6)}`, { proxy: l.url }).then((r) =>
            r.json(),
          ),
        ),
      );
      l.close();
      expect(results.every((r) => (r as { title: string }).title === "A talk")).toBe(true);
      expect(askedAbout).toHaveLength(1);
    }, 60_000);

    test("a lease works only with its own secret, and not after it is closed", async () => {
      const l = await lease();
      const wrong = await fetch(`http://${SITE_IP}/watch`, {
        proxy: l.url.replace(/lease:[^@]+@/, "lease:nope@"),
      }).catch((e) => e);
      expect(wrong instanceof Error || (wrong as Response).status === 407).toBe(true);
      l.close();
      const closed = await fetch(`http://${SITE_IP}/watch`, { proxy: l.url }).catch((e) => e);
      expect(closed instanceof Error || (closed as Response).status === 407).toBe(true);
      expect(seen.filter((s) => s.face === "home-address")).toEqual([]);
    });

    test("an address the app resolves to a private network is refused at the computer, and never connected", async () => {
      const l = await lease();
      const before = seen.length;
      const res = await fetch("http://intranet.example.invalid/watch", { proxy: l.url }).catch(
        (e) => e,
      );
      l.close();
      expect(res instanceof Error || (res as Response).status >= 400).toBe(true);
      expect(seen.length).toBe(before);
    });

    test("other ports and local names are refused before the computer is even asked", async () => {
      const l = await lease();
      for (const target of [
        "http://localhost/watch",
        "http://127.0.0.1/watch",
        `http://${SITE_IP}:8080/watch`,
        `http://${SITE_IP}:22/`,
      ]) {
        const res = await fetch(target, { proxy: l.url }).catch((e) => e);
        expect(res instanceof Error || (res as Response).status >= 400).toBe(true);
      }
      l.close();
      expect(seen).toEqual([]);
      expect(askedAbout).toEqual([]);
    });

    test("at the daily cap the computer refuses new connections", async () => {
      usage.setCap(serverId, 1);
      usage.add(serverId, 10);
      const l = await lease();
      const res = await fetch(VIDEO, { proxy: l.url }).catch((e) => e);
      l.close();
      expect(res instanceof Error || (res as Response).status >= 400).toBe(true);
      expect(seen).toEqual([]);
    });

    test("when the computer goes away in the middle of a transfer, the program is told at once and nothing is left open", async () => {
      const l = await lease();
      const res = await fetch(`http://${SITE_IP}/slow`, { proxy: l.url });
      const reader = res.body!.getReader();
      expect((await reader.read()).value?.length).toBeGreaterThan(0);
      companion.stop();
      const ended = await Promise.race([
        (async () => {
          try {
            for (;;) if ((await reader.read()).done) return "closed";
          } catch {
            return "errored";
          }
        })(),
        Bun.sleep(5_000).then(() => "still open"),
      ]);
      l.close();
      expect(ended).not.toBe("still open");
      expect(await until(() => hub.streamCount(deviceId) === 0)).toBe(true);
    }, 30_000);
  });

  describe("the server's own view of the computer", () => {
    test("it is listed as online and offering its connection, and as neither when it leaves", async () => {
      expect((await devices.list(OWNER)).find((d) => d.id === deviceId)).toMatchObject({
        online: true,
        sharesConnection: true,
      });
      companion.setPaused(true);
      expect(await until(() => !hub.online(deviceId))).toBe(true);
      expect((await devices.list(OWNER)).find((d) => d.id === deviceId)).toMatchObject({
        online: false,
        sharesConnection: false,
      });
    });

    test("revoking the computer on the server closes its connection and ends what it carried", async () => {
      const l = await egress.lease({ userId: OWNER, botId, reach: "host" });
      expect(l).toBeDefined();
      await devices.revoke(actor, deviceId);
      expect(await until(() => !hub.online(deviceId))).toBe(true);
      l!.close();
      const [row] = await db.select().from(device).where(eq(device.id, deviceId));
      expect(row?.revokedAt).not.toBeNull();
      // Nothing more is possible: the lease needs a computer that is connected, and this one is gone for good.
      expect(await egress.lease({ userId: OWNER, botId, reach: "host" })).toBeUndefined();
    });
  });
});
