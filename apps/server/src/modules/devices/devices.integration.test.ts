import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { device } from "@zetta/db/schema/devices";
import { membership } from "@zetta/db/schema/identity";
import { eq } from "@zetta/db/query";
import { createApp } from "../../app";
import type { CatchUpCardItem } from "@zetta/core/catch-up";
import { createCatchUpActions } from "../catch-up/act";
import { buildQueue } from "../catch-up/queue";
import { events } from "../events/bus";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { createMachineService } from "../computer/machines";
import {
  issueBackgroundActor,
  createIdentityAccess,
  createMembershipLookup,
} from "../identity/access";
import { decodeData, encodeData, parseControl } from "@zetta/core/device-tunnel";
import { createDeviceHub } from "./hub";
import { attentionCards, createOwnerChannel } from "./owner-channel";
import { createDeviceService } from "./service";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const A = `dev-a-${uuidv7()}`;
const B = `dev-b-${uuidv7()}`;
const ids = [A, B];

suite("devices against postgres", () => {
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
  const hub = createDeviceHub({ timeoutMs: 2_000 });
  const owner = createOwnerChannel({ hub, cards: attentionCards(db) });
  const devices = createDeviceService({
    db,
    hub,
    maxPerUser: 3,
    ownerAccess: owner.ownerAccess,
    offers: owner,
  });
  const machines = createMachineService({
    db,
    connections: {} as never,
    runner: {} as never,
    devices,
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
      owner,
      auth: stubAuth as never,
      resource: "http://127.0.0.1/api/mcp",
      actorFor: (id) => issueBackgroundActor(lookup, id),
    },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  let botA = "";
  let botA2 = "";
  let botB = "";
  const actor = (id: string) => issueBackgroundActor(lookup, id).then((a) => a!);
  const call = async (as: string, method: string, path: string, body?: unknown) => {
    const res = await app.handle(
      new Request(`http://localhost${path}`, {
        method,
        headers: {
          "x-test-user": as,
          origin: "http://web.test",
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  };
  /** A computer that answers requests the way the desktop app does. */
  const answering = (
    id: string,
    reply: (method: string, params: Record<string, unknown>) => unknown,
  ) => {
    const sock = {
      send: (data: string) => {
        const m = JSON.parse(data) as {
          id: string;
          method: string;
          params: Record<string, unknown>;
        };
        queueMicrotask(() =>
          hub.receive(id, JSON.stringify({ id: m.id, ...(reply(m.method, m.params) as object) })),
        );
      },
      close() {},
    };
    hub.attach(id, sock);
    return sock;
  };

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values(
      ids.map((id) => ({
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
        ids.map((userId) => ({ userId, status: "active" as const, joinedAt: now, updatedAt: now })),
      );
    const mk = async (ownerUserId: string, name: string) =>
      (
        await db
          .insert(bot)
          .values({
            ownerUserId,
            kind: "specialist",
            visibility: "private",
            name,
            slug: `${name}-${uuidv7().slice(-8)}`,
          })
          .returning({ id: bot.id })
      )[0]!.id;
    botA = await mk(A, "ops");
    botA2 = await mk(A, "docs");
    botB = await mk(B, "theirs");
  });
  afterAll(async () => {
    await db.$client.query("delete from device where owner_user_id = any($1)", [ids]);
    await cleanupTestUsers(db, ids);
  });

  test("pairing gives a credential once, and only its hash is stored", async () => {
    const made = await devices.create(await actor(A), { name: "Work Mac", platform: "darwin" });
    expect(made.credential.startsWith("zdv_")).toBe(true);
    const [row] = await db.select().from(device).where(eq(device.id, made.device.id));
    expect(row!.credentialHash).toHaveLength(64);
    expect(JSON.stringify(row)).not.toContain(made.credential);
    expect(await devices.authenticate(made.credential)).toMatchObject({
      id: made.device.id,
      ownerUserId: A,
    });
    expect(await devices.authenticate(`${made.credential}x`)).toBeNull();
    expect(await devices.authenticate("zdv_nope")).toBeNull();
    expect(await devices.authenticate("")).toBeNull();
  });

  test("pairing the same name again replaces the credential: the old one stops working and its connection closes", async () => {
    const first = await devices.create(await actor(A), { name: "Laptop", platform: "linux" });
    let closed = 0;
    hub.attach(first.device.id, { send() {}, close: () => void closed++ });
    const second = await devices.create(await actor(A), { name: "Laptop", platform: "linux" });
    expect(second.device.id).toBe(first.device.id);
    expect(closed).toBe(1);
    expect(await devices.authenticate(first.credential)).toBeNull();
    expect(await devices.authenticate(second.credential)).toMatchObject({ id: first.device.id });
    await devices.revoke(await actor(A), "Laptop");
  });

  test("a name must be plain, a platform known, and a person has a limit", async () => {
    const a = await actor(A);
    for (const bad of [
      { name: "", platform: "darwin" },
      { name: "x".repeat(61), platform: "darwin" },
      { name: "Mac", platform: "plan9" },
      { name: "a/b", platform: "linux" },
    ])
      await expect(devices.create(a, bad)).rejects.toMatchObject({ code: "INVALID" });
    // A (limit 3) holds "Work Mac" already.
    await devices.create(a, { name: "Desk", platform: "linux" });
    await devices.create(a, { name: "Server", platform: "linux" });
    await expect(devices.create(a, { name: "Fourth", platform: "linux" })).rejects.toMatchObject({
      code: "LIMIT",
    });
    await devices.revoke(a, "Desk");
    await devices.revoke(a, "Server");
  });

  test("the list is the person's own, with who is online", async () => {
    const mine = await call(A, "GET", "/api/devices");
    expect(mine.status).toBe(200);
    expect(mine.json.items.map((d: { name: string }) => d.name)).toEqual(["Work Mac"]);
    expect(mine.json.items[0].online).toBe(false);
    expect((await call(B, "GET", "/api/devices")).json.items).toEqual([]);
    expect((await call("", "GET", "/api/devices")).status).toBe(401);
  });

  test("the list pages by cursor, oldest first", async () => {
    const a = await actor(A);
    await devices.create(a, { name: "Paged Desk", platform: "linux" });
    await devices.create(a, { name: "Paged Server", platform: "win32" });
    const all = await expectPage<{ name: string }>(
      (path) =>
        app.handle(new Request(`http://localhost${path}`, { headers: { "x-test-user": A } })),
      "/api/devices",
    );
    expect(all.map((d) => d.name)).toEqual(["Work Mac", "Paged Desk", "Paged Server"]);
    expect(JSON.stringify(all)).not.toContain("credential");
    await devices.revoke(a, "Paged Desk");
    await devices.revoke(a, "Paged Server");
  });

  test("a bot reaches a device only when the owner shared it, by the same call as a machine", async () => {
    const a = await actor(A);
    const [work] = await devices.list(A);
    const ctx = { botId: botA, botName: "ops" };
    const asked: { method: string; params: Record<string, unknown> }[] = [];
    answering(
      work!.id,
      (method, params) => (
        asked.push({ method, params }),
        { result: { output: "Darwin\n", exitCode: 0 } }
      ),
    );

    // Not shared yet: the bot cannot tell it exists.
    await expect(
      machines.exec(a, "Work Mac", { type: "run", command: "uname" }, ctx),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await machines.catalog(A, botA)).toEqual([]);

    const shared = await call(A, "PATCH", `/api/devices/${work!.id}`, { botIds: [botA] });
    expect(shared.json.device.botIds).toEqual([botA]);
    expect(await machines.catalog(A, botA)).toEqual([
      { name: "Work Mac", kind: "device", target: "darwin" },
    ]);
    const result = await machines.exec(a, "Work Mac", { type: "run", command: "uname" }, ctx);
    expect(result).toEqual({
      exitCode: 0,
      output: "Darwin\n",
      truncated: false,
      machine: "Work Mac",
    });
    expect(asked).toEqual([
      { method: "run", params: { command: "uname", bot: "ops", botId: botA } },
    ]);

    // Another bot of the same owner was not given it.
    await expect(
      machines.exec(a, "Work Mac", { type: "run", command: "uname" }, { botId: botA2 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Files are not carried by devices.
    await expect(
      machines.exec(a, "Work Mac", { type: "get", remote: "/x", local: "/y" }, ctx),
    ).rejects.toMatchObject({ code: "UNSUPPORTED" });
    const listed = await machines.exec(a, "Work Mac", { type: "list", path: "/tmp" }, ctx);
    expect(asked.at(-1)).toMatchObject({ method: "list", params: { path: "/tmp" } });
    expect(listed.exitCode).toBe(0);
  });

  test("a person cannot share a device with someone else's bot, nor reach another person's device", async () => {
    const [work] = await devices.list(A);
    expect((await call(A, "PATCH", `/api/devices/${work!.id}`, { botIds: [botB] })).status).toBe(
      400,
    );
    expect((await call(B, "PATCH", `/api/devices/${work!.id}`, { botIds: [botB] })).status).toBe(
      404,
    );
    expect((await call(B, "DELETE", `/api/devices/${work!.id}`)).status).toBe(404);
    await expect(
      machines.exec(await actor(B), "Work Mac", { type: "run", command: "id" }, { botId: botB }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("a refusal at the computer reaches the bot as DENIED; a computer that is off is unreachable", async () => {
    const a = await actor(A);
    const [work] = await devices.list(A);
    answering(work!.id, () => ({ error: { code: "DENIED" } }));
    await expect(
      machines.exec(a, "Work Mac", { type: "run", command: "rm -rf x" }, { botId: botA }),
    ).rejects.toMatchObject({ code: "DENIED" });
    hub.drop(work!.id);
    await expect(
      machines.exec(a, "Work Mac", { type: "run", command: "ls" }, { botId: botA }),
    ).rejects.toMatchObject({ code: "UNREACHABLE" });
  });

  test("output is capped before it reaches the bot", async () => {
    const a = await actor(A);
    const [work] = await devices.list(A);
    answering(work!.id, () => ({ result: { output: "x".repeat(200_000), exitCode: 0 } }));
    const r = await machines.exec(a, "Work Mac", { type: "run", command: "yes" }, { botId: botA });
    expect(r.output).toHaveLength(64 * 1024);
    expect(r.truncated).toBe(true);
    hub.drop(work!.id);
  });

  test("pairing over HTTP needs an access token; revoking closes the connection and removes the grants", async () => {
    const noToken = await app.handle(
      new Request("http://localhost/api/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "X", platform: "linux" }),
      }),
    );
    expect(noToken.status).toBe(401);
    const [work] = await devices.list(A);
    let closed = 0;
    hub.attach(work!.id, { send() {}, close: () => void closed++ });
    expect((await call(A, "DELETE", `/api/devices/${work!.id}`)).status).toBe(200);
    expect(closed).toBe(1);
    expect(await devices.list(A)).toEqual([]);
    expect(await devices.catalog(A, botA)).toEqual([]);
    expect(await devices.authenticate("zdv_anything")).toBeNull();
  });

  test("over a real WebSocket: only a paired credential connects, requests reach the app and its answers come back, revoking closes it", async () => {
    const a = await actor(A);
    const made = await devices.create(a, { name: "Socket Mac", platform: "darwin" });
    await devices.setBots(a, made.device.id, [botA]);
    app.listen({ port: 0, hostname: "127.0.0.1" });
    const base = `ws://127.0.0.1:${app.server!.port}/api/devices/connect`;
    try {
      const open = (credential: string) =>
        new Promise<WebSocket | "refused">((resolve) => {
          const ws = new WebSocket(base, {
            headers: { authorization: `Bearer ${credential}` },
          } as never);
          ws.onopen = () => resolve(ws);
          ws.onerror = () => resolve("refused");
        });
      expect(await open("zdv_wrong")).toBe("refused");
      expect(await open("")).toBe("refused");

      const ws = (await open(made.credential)) as WebSocket;
      expect(ws).not.toBe("refused");
      const received: { id: string; method: string; params: Record<string, unknown> }[] = [];
      ws.onmessage = (event) => {
        const m = JSON.parse(String(event.data)) as (typeof received)[number];
        received.push(m);
        ws.send(JSON.stringify({ id: m.id, result: { output: "from the app\n", exitCode: 0 } }));
      };
      for (let i = 0; i < 50 && !hub.online(made.device.id); i++) await Bun.sleep(20);
      expect(hub.online(made.device.id)).toBe(true);
      ws.send("ping");

      const r = await machines.exec(
        a,
        "Socket Mac",
        { type: "run", command: "echo hi" },
        { botId: botA, botName: "ops" },
      );
      expect(r).toMatchObject({ exitCode: 0, output: "from the app\n", machine: "Socket Mac" });
      expect(received[0]).toMatchObject({
        method: "run",
        params: { command: "echo hi", bot: "ops" },
      });
      expect((await devices.list(A)).find((d) => d.id === made.device.id)).toMatchObject({
        online: true,
      });

      const closed = new Promise<void>((resolve) => (ws.onclose = () => resolve()));
      await devices.revoke(a, made.device.id);
      await closed;
      expect(hub.online(made.device.id)).toBe(false);
      expect(await open(made.credential)).toBe("refused");
    } finally {
      app.stop(true);
    }
  });

  test("the owner's other devices are told when a computer is paired, connects, drops, is shared and is removed", async () => {
    const a = await actor(A);
    const heard: string[] = [];
    const stop = events.subscribe(A, (topic) => heard.push(topic));
    const somebodyElse: string[] = [];
    const stopOther = events.subscribe(B, (topic) => somebodyElse.push(topic));
    const settleBus = () => Bun.sleep(250);
    app.listen({ port: 0, hostname: "127.0.0.1" });
    const base = `ws://127.0.0.1:${app.server!.port}/api/devices/connect`;
    try {
      const made = await devices.create(a, { name: "Live Mac", platform: "darwin" });
      await settleBus();
      expect(heard).toEqual(["devices"]); // paired
      heard.length = 0;

      const ws = await new Promise<WebSocket>((resolve, reject) => {
        const w = new WebSocket(base, {
          headers: { authorization: `Bearer ${made.credential}` },
        } as never);
        w.onopen = () => resolve(w);
        w.onerror = () => reject(new Error("refused"));
      });
      await settleBus();
      expect(heard).toEqual(["devices"]); // connected

      heard.length = 0;
      const closed = new Promise<void>((resolve) => (ws.onclose = () => resolve()));
      ws.close();
      await closed;
      await settleBus();
      expect(heard).toEqual(["devices"]); // dropped
      expect(hub.online(made.device.id)).toBe(false);

      heard.length = 0;
      await devices.setBots(a, made.device.id, [botA]);
      await settleBus();
      expect(heard).toEqual(["devices"]); // shared

      heard.length = 0;
      await devices.revoke(a, made.device.id);
      await settleBus();
      expect(heard).toEqual(["devices"]); // removed
      // Only the owner hears it.
      expect(somebodyElse).toEqual([]);
    } finally {
      stop();
      stopOther();
      app.stop(true);
    }
  });

  test("a request waiting at the computer reaches its person's queue, is answered from there, and the answer reaches the computer", async () => {
    const a = await actor(A);
    const b = await actor(B);
    const made = await devices.create(a, { name: "Queue Mac", platform: "darwin" });
    const queue = (who: typeof a) =>
      buildQueue({ db, listProposals: async () => [], deviceApprovals: owner }, who);
    const cards = async (who: typeof a) =>
      (await queue(who)).filter(
        (i): i is CatchUpCardItem => i.source === "card" && i.kind === "device_approval",
      );
    const actions = createCatchUpActions({ db, deviceApprovals: owner } as never);
    app.listen({ port: 0, hostname: "127.0.0.1" });
    const base = `ws://127.0.0.1:${app.server!.port}/api/devices/connect`;
    const until = async (check: () => boolean | Promise<boolean>, ms = 3_000) => {
      for (let i = 0; i < ms / 25; i++) {
        if (await check()) return true;
        await Bun.sleep(25);
      }
      return false;
    };
    try {
      const ws = await new Promise<WebSocket>((resolve, reject) => {
        const w = new WebSocket(base, {
          headers: { authorization: `Bearer ${made.credential}` },
        } as never);
        w.onopen = () => resolve(w);
        w.onerror = () => reject(new Error("refused"));
      });
      const orders: unknown[] = [];
      ws.onmessage = (event) => void orders.push(JSON.parse(String(event.data)));
      const say = (n: object) => ws.send(JSON.stringify(n));
      const request = (id: string, over: object = {}) =>
        say({
          type: "approval",
          id,
          method: "run",
          detail: "git status",
          bot: "Ops",
          expiresAt: Date.now() + 120_000,
          ...over,
        });
      const waiting = (n: number) => until(async () => (await cards(a)).length === n);
      const first = uuidv7();

      // Until the computer says it takes answers, what it shows stays at the computer.
      request(first);
      await Bun.sleep(150);
      expect(await cards(a)).toEqual([]);
      say({ type: "capabilities", ownerAccess: true });
      expect(await until(() => owner.ownerAccess(made.device.id))).toBe(true);
      expect((await devices.list(A)).find((d) => d.id === made.device.id)).toMatchObject({
        online: true,
        ownerAccess: true,
      });

      // Shown now, it is a card in the queue, with the command in full.
      request(first);
      expect(await waiting(1)).toBe(true);
      const [card] = await cards(a);
      expect(card).toMatchObject({
        title: "Ops wants to run a command on Queue Mac",
        detail: "git status",
        actions: { act: "accept", actLabel: "Allow once", deny: "deny", denyLabel: "Deny" },
      });
      // Nobody else sees it, or can answer it.
      expect(await cards(b)).toEqual([]);
      await expect(actions.act(b, card!.id, {})).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(orders).toEqual([]);

      // Allow once: the order reaches the computer. The card goes when the computer says the request is over.
      await actions.act(a, card!.id, {});
      expect(await until(() => orders.length === 1)).toBe(true);
      expect(orders[0]).toEqual({ type: "decide", id: first, decision: "once" });
      say({ type: "approval_closed", id: first });
      expect(await waiting(0)).toBe(true);

      // Deny reaches the computer too.
      const second = uuidv7();
      request(second, { method: "connect", detail: "example.com" });
      expect(await waiting(1)).toBe(true);
      const [site] = await cards(a);
      expect(site!.title).toBe("Ops wants to reach a site through Queue Mac");
      await actions.deny(a, site!.id);
      expect(await until(() => orders.length === 2)).toBe(true);
      expect(orders[1]).toEqual({ type: "decide", id: second, decision: "deny" });
      say({ type: "approval_closed", id: second });
      expect(await waiting(0)).toBe(true);

      // Answered at the computer first: the card goes without anyone touching it.
      const third = uuidv7();
      request(third);
      expect(await waiting(1)).toBe(true);
      say({ type: "approval_closed", id: third });
      expect(await waiting(0)).toBe(true);

      // The person takes the say back: what was shown is withdrawn.
      request(uuidv7());
      expect(await waiting(1)).toBe(true);
      say({ type: "capabilities", ownerAccess: false });
      expect(await waiting(0)).toBe(true);
      expect((await devices.list(A)).find((d) => d.id === made.device.id)).toMatchObject({
        ownerAccess: false,
      });

      // The connection drops: nothing it showed is left waiting for an answer that can no longer go anywhere.
      say({ type: "capabilities", ownerAccess: true });
      expect(await until(() => owner.ownerAccess(made.device.id))).toBe(true);
      request(uuidv7());
      expect(await waiting(1)).toBe(true);
      ws.close();
      expect(await waiting(0)).toBe(true);
      expect(owner.ownerAccess(made.device.id)).toBe(false);
      expect(orders).toHaveLength(2);
    } finally {
      app.stop(true);
    }
  });

  test("over a real WebSocket: a computer carries a connection, bytes go both ways as binary frames, and it ends when the socket does", async () => {
    const a = await actor(A);
    const made = await devices.create(a, { name: "Tunnel Mac", platform: "darwin" });
    app.listen({ port: 0, hostname: "127.0.0.1" });
    const base = `ws://127.0.0.1:${app.server!.port}/api/devices/connect`;
    try {
      const ws = await new Promise<WebSocket>((resolve, reject) => {
        const w = new WebSocket(base, {
          headers: { authorization: `Bearer ${made.credential}` },
        } as never);
        w.binaryType = "arraybuffer";
        w.onopen = () => resolve(w);
        w.onerror = () => reject(new Error("refused"));
      });
      // The "computer": answers an open, then upper-cases what it is sent.
      const opens: unknown[] = [];
      ws.onmessage = (event) => {
        if (typeof event.data === "string") {
          const c = parseControl(event.data);
          if (c?.type === "open") {
            opens.push({ host: c.host, port: c.port, bot: c.bot });
            ws.send(JSON.stringify({ type: "opened", stream: c.stream }));
            ws.send(encodeData(c.stream, Buffer.from("from the site")));
          }
          return;
        }
        const frame = decodeData(new Uint8Array(event.data as ArrayBuffer));
        if (frame)
          ws.send(encodeData(frame.stream, Buffer.from(frame.bytes.toString().toUpperCase())));
      };
      ws.send(JSON.stringify({ type: "hello", tunnel: true }));
      for (let i = 0; i < 50 && !hub.canTunnel(made.device.id); i++) await Bun.sleep(20);
      expect(hub.canTunnel(made.device.id)).toBe(true);
      expect((await devices.list(A)).find((d) => d.id === made.device.id)).toMatchObject({
        online: true,
        sharesConnection: true,
      });

      const end = await hub.openStream(made.device.id, {
        host: "www.youtube.com",
        port: 443,
        bot: "ops",
        botId: botA,
      });
      expect(opens).toEqual([{ host: "www.youtube.com", port: 443, bot: "ops" }]);
      const chunks: string[] = [];
      end.on("data", (d: Buffer) => chunks.push(String(d)));
      end.write(Buffer.alloc(100_000, "a"));
      for (let i = 0; i < 100 && chunks.join("").length < 13 + 100_000; i++) await Bun.sleep(20);
      const got = chunks.join("");
      expect(got.startsWith("from the site")).toBe(true);
      expect(got.slice(13)).toBe("A".repeat(100_000));

      const closed = new Promise<void>((resolve) => end.once("close", () => resolve()));
      ws.close();
      await closed;
      expect(hub.streamCount(made.device.id)).toBe(0);
    } finally {
      app.stop(true);
    }
  });
  test("a computer's screen picture is trusted for nothing: only a real JPEG of a sane size is passed on, and every refusal is explained", async () => {
    const a = await actor(A);
    const b = await actor(B);
    const made = await devices.create(a, { name: "Liar Mac", platform: "darwin" });
    const id = made.device.id;
    const sent: unknown[] = [];
    let next: object = { result: { jpeg: Buffer.from([0xff, 0xd8, 0xff, 9]).toString("base64") } };
    answering(id, (method) => {
      sent.push(method);
      return next;
    });
    const screenOf = (who: typeof a) => devices.screen(who, id);
    const code = async (p: Promise<unknown>) =>
      p.then(
        () => "ok",
        (e) => (e as { code?: string }).code ?? "other",
      );

    await owner.connected({
      id,
      ownerUserId: A,
      workspaceId: a.workspaceId ?? "",
      name: "Liar Mac",
    });
    // Connected but the person has not let the other devices in: nothing is even asked.
    expect(await code(screenOf(a))).toBe("DENIED");
    expect(sent).toEqual([]);
    // In, but the computer does not offer a screen.
    await owner.handle(id, { type: "capabilities", ownerAccess: true });
    expect(await code(screenOf(a))).toBe("UNSUPPORTED");
    // Offering it.
    await owner.handle(id, { type: "capabilities", ownerAccess: true, screen: true });
    expect(Array.from(await screenOf(a))).toEqual([0xff, 0xd8, 0xff, 9]);
    expect(sent).toEqual(["screenshot"]);
    // Somebody else's computer does not exist.
    expect(await code(screenOf(b))).toBe("NOT_FOUND");
    // A computer that sends something else than a JPEG, nothing, or far too much.
    next = { result: { jpeg: Buffer.from("<html>not a picture</html>").toString("base64") } };
    expect(await code(screenOf(a))).toBe("UNAVAILABLE");
    next = { result: {} };
    expect(await code(screenOf(a))).toBe("UNAVAILABLE");
    next = { result: { jpeg: "A".repeat(8 * 1024 * 1024 + 4) } };
    expect(await code(screenOf(a))).toBe("UNAVAILABLE");
    // A computer that answers with an error is unavailable, not a crash.
    next = { error: { code: "UNAVAILABLE" } };
    expect(await code(screenOf(a))).not.toBe("ok");
    // The switch comes off: no more pictures, and the offer goes with it.
    await owner.handle(id, { type: "capabilities", ownerAccess: false });
    expect(await code(screenOf(a))).toBe("DENIED");
    expect(owner.screen(id)).toBe(false);
  });
});
