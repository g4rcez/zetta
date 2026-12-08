import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "../registry";
import { createTokenStore } from "../token-store";
import { createApprovals } from "./approvals";
import { createCompanion, deviceNameFrom, type SocketLike } from "./client";
import { listFolder, runCommand, shellFor, type Spawn, type streamCommand } from "./exec";
import { createGrants, guardedWords } from "./policy";
import type { EngineRunner } from "./engine";
import type { ScreenCapture } from "./screen";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zetta-companion-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("guarded commands", () => {
  test("deletes, root and mail are found anywhere in a command line", () => {
    expect(guardedWords("ls -la")).toEqual([]);
    expect(guardedWords("rm -rf build")).toEqual(["rm"]);
    expect(guardedWords("cd x && sudo apt install y; echo ok")).toEqual(["sudo"]);
    expect(guardedWords("cat a | mail bob")).toEqual(["mail"]);
    expect(guardedWords("/bin/rm file")).toEqual(["rm"]);
    expect(guardedWords("echo $(rmdir d)")).toEqual(["rmdir"]);
    expect(guardedWords("RM file")).toEqual(["rm"]);
  });
  test("a word that only contains one is not a match", () => {
    expect(guardedWords("npm run format-check && git status")).toEqual([]);
    expect(guardedWords("cat rmfile.txt farm.log")).toEqual([]);
    expect(guardedWords("echo storm")).toEqual([]);
  });
});

describe("grants", () => {
  test("are kept in a private file, per server and bot, and can be taken back", () => {
    const file = join(root, "grants.json");
    const grants = createGrants(file);
    expect(grants.allows("s1", "b1")).toBe(false);
    grants.allow("s1", "b1");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(createGrants(file).allows("s1", "b1")).toBe(true);
    expect(createGrants(file).allows("s1", "b2")).toBe(false);
    expect(grants.revoke("s1", "b1")).toBe(true);
    expect(grants.revoke("s1", "b1")).toBe(false);
    grants.allow("s2", "b1");
    grants.revokeServer("s2");
    expect(grants.list()).toEqual([]);
  });
  test("a damaged file is moved aside and everything asks again", () => {
    const file = join(root, "grants.json");
    writeFileSync(file, "{ nope");
    expect(createGrants(file, () => 9).allows("s", "b")).toBe(false);
    expect(statSync(`${file}.unreadable-9`).isFile()).toBe(true);
  });
});

describe("approvals", () => {
  test("wait for an answer and pass it on; unknown ids are refused", async () => {
    const approvals = createApprovals({ newId: () => "a1" });
    const asked = approvals.ask({
      serverName: "Cloud",
      bot: "ops",
      method: "run",
      detail: "ls",
      guarded: [],
    });
    expect(approvals.list()).toHaveLength(1);
    expect(approvals.decide("a1", "once")).toBe(true);
    expect(await asked).toBe("once");
    expect(approvals.decide("a1", "once")).toBe(false);
    expect(approvals.list()).toEqual([]);
  });
  test("a guarded command can only be allowed once, whatever is pressed", async () => {
    const approvals = createApprovals({ newId: () => "a1" });
    const asked = approvals.ask({
      serverName: "Cloud",
      bot: "ops",
      method: "run",
      detail: "rm x",
      guarded: ["rm"],
    });
    approvals.decide("a1", "always");
    expect(await asked).toBe("once");
  });
  test("no answer in time is a refusal", async () => {
    const approvals = createApprovals({ timeoutMs: 20 });
    expect(
      await approvals.ask({ serverName: "C", bot: "b", method: "run", detail: "ls", guarded: [] }),
    ).toBe("deny");
  });
  test("denyAll refuses everything that waits, and every change is reported", async () => {
    const seen: number[] = [];
    const approvals = createApprovals({ onChange: (all) => seen.push(all.length) });
    const one = approvals.ask({
      serverName: "C",
      bot: "b",
      method: "run",
      detail: "a",
      guarded: [],
    });
    const two = approvals.ask({
      serverName: "C",
      bot: "b",
      method: "run",
      detail: "b",
      guarded: [],
    });
    approvals.denyAll();
    expect(await Promise.all([one, two])).toEqual(["deny", "deny"]);
    expect(seen).toEqual([1, 2, 1, 0]);
  });
});

describe("running commands", () => {
  const stream = (text: string) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(text));
        c.close();
      },
    });
  const spawnOf =
    (out: string, err = "", code = 0): Spawn =>
    () => ({ stdout: stream(out), stderr: stream(err), exited: Promise.resolve(code), kill() {} });

  test("takes both outputs and the exit code, in the shell of the system", async () => {
    let seen: string[] = [];
    const result = await runCommand("echo hi", {
      spawn: (command) => ((seen = command), spawnOf("hi\n", "warn\n", 3)(command, {} as never)),
    });
    expect(result).toEqual({ exitCode: 3, output: "hi\nwarn\n", truncated: false });
    expect(seen).toEqual(["/bin/sh", "-c", "echo hi"]);
    expect(shellFor("win32")[0]).toBe("cmd.exe");
  });
  test("output is capped", async () => {
    const result = await runCommand("yes", { spawn: spawnOf("x".repeat(200_000)) });
    expect(result.output).toHaveLength(64 * 1024);
    expect(result.truncated).toBe(true);
  });
  test("the app's own environment does not reach the command", async () => {
    let env: Record<string, string> = {};
    await runCommand("env", {
      env: { PATH: "/bin", HOME: "/h", ZETTA_SECRET: "leak", ANTHROPIC_API_KEY: "sk-test" },
      spawn: (_c, o) => ((env = o.env), spawnOf("")(_c, o)),
    });
    expect(env).toEqual({ PATH: "/bin", HOME: "/h" });
  });
  test("a command that runs too long is stopped", async () => {
    const hang: Spawn = (_c, { signal }) => {
      const gate = new Promise<number>((resolve) =>
        signal.addEventListener("abort", () => resolve(137)),
      );
      return { stdout: stream(""), stderr: stream(""), exited: gate, kill() {} };
    };
    const result = await runCommand("sleep 99", { spawn: hang, timeoutMs: 30 });
    expect(result.exitCode).toBe(124);
  });
  test("a program that cannot start is reported", async () => {
    const result = await runCommand("x", {
      spawn: () => {
        throw new Error("ENOENT");
      },
    });
    expect(result).toMatchObject({ exitCode: 127 });
  });
  test("a real command runs for real", async () => {
    const result = await runCommand("echo real-run", { cwd: root });
    expect(result).toEqual({ exitCode: 0, output: "real-run\n", truncated: false });
  });
  test("lists a folder", async () => {
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "a.txt"), "12345");
    expect(await listFolder(root)).toEqual({
      exitCode: 0,
      output: "- a.txt 5\nd sub",
      truncated: false,
    });
    expect((await listFolder(join(root, "missing"))).exitCode).toBe(1);
    expect(await listFolder("sub", root)).toEqual({ exitCode: 0, output: "", truncated: false });
  });
});

describe("device name", () => {
  test("is made from the host name in a form the server accepts", () => {
    expect(deviceNameFrom("Allans-MacBook-Pro.local")).toBe("Allans-MacBook-Pro");
    expect(deviceNameFrom("my/odd:name!")).toBe("my odd name");
    expect(deviceNameFrom("***")).toBe("My computer");
    expect(deviceNameFrom("x".repeat(100))).toHaveLength(60);
  });
});

/** A socket the test controls: the server's side sends with `receive`, and what the app sent is in `sent`. */
function fakeSocket() {
  const s = {
    sent: [] as string[],
    closed: false,
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  } as unknown as SocketLike & {
    sent: string[];
    closed: boolean;
    receive(m: unknown): void;
    open(): void;
    drop(): void;
  };
  // Binary data frames (tunnelled bytes) are not what these tests look at.
  s.send = (d) => void s.sent.push(typeof d === "string" ? d : "<binary>");
  s.close = () => {
    s.closed = true;
    s.onclose?.({});
  };
  s.receive = (m) => s.onmessage?.({ data: JSON.stringify(m) });
  s.open = () => s.onopen?.({});
  s.drop = () => s.onclose?.({});
  return s;
}

describe("companion", () => {
  function setup(
    options: {
      token?: string | null;
      pairStatus?: number;
      stream?: typeof streamCommand;
      screen?: ScreenCapture | null;
      engine?: EngineRunner | null;
    } = {},
  ) {
    const registry = createRegistry(join(root, "servers.json"));
    const remote = registry.add({
      name: "Cloud",
      kind: "remote",
      webOrigin: "https://cloud.example.invalid",
      apiOrigin: "https://cloud.example.invalid",
    });
    const tokens = createTokenStore(join(root, "tokens.json"));
    tokens.set(remote.id, { accessToken: "a", refreshToken: "r", expiresAt: 9e15, scope: "x" });
    const grants = createGrants(join(root, "grants.json"));
    const approvals = createApprovals({
      newId: (() => {
        let n = 0;
        return () => `p${++n}`;
      })(),
    });
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const urls: { url: string; credential: string }[] = [];
    const posts: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    const ran: string[] = [];
    let attention = 0;
    const companion = createCompanion({
      registry,
      tokens,
      grants,
      approvals,
      accessToken: async () => (options.token === undefined ? "access-1" : options.token),
      fetcher: (async (url: string, init: RequestInit) => {
        posts.push({
          url,
          headers: init.headers as Record<string, string>,
          body: JSON.parse(String(init.body)),
        });
        return options.pairStatus && options.pairStatus !== 200
          ? new Response("{}", { status: options.pairStatus })
          : Response.json({ device: { id: "dev-1" }, credential: "zdv_secret" });
      }) as never,
      socket: (url, credential) => {
        const s = fakeSocket();
        sockets.push(s);
        urls.push({ url, credential });
        return s;
      },
      hostname: () => "Work-Mac.local",
      platform: () => "darwin",
      run: async (command) => (
        ran.push(command),
        { exitCode: 0, output: `ran ${command}`, truncated: false }
      ),
      list: async (path) => ({ exitCode: 0, output: `listed ${path}`, truncated: false }),
      ...(options.stream && { stream: options.stream }),
      ...(options.screen && { screen: options.screen }),
      ...(options.engine && { engine: options.engine }),
      sleep: async () => {},
      attention: () => void attention++,
    });
    return {
      companion,
      registry,
      remote,
      tokens,
      grants,
      approvals,
      sockets,
      urls,
      posts,
      ran,
      attention: () => attention,
    };
  }
  const answers = (s: { sent: string[] }) =>
    s.sent.filter((x) => x !== "ping").map((x) => JSON.parse(x));
  const request = (
    s: ReturnType<typeof fakeSocket>,
    id: string,
    method: string,
    params: Record<string, unknown>,
  ) => s.receive({ id, method, params });
  const settle = () => Bun.sleep(5);

  test("turning sharing on pairs with the sign-in the app has, keeps the credential and connects with it", async () => {
    const s = setup();
    expect(await s.companion.enable(s.remote.id)).toBe(true);
    expect(s.posts[0]).toMatchObject({
      url: "https://cloud.example.invalid/api/devices",
      headers: { authorization: "Bearer access-1" },
      body: { name: "Work-Mac", platform: "darwin" },
    });
    expect(s.tokens.getDevice(s.remote.id)).toEqual({
      deviceId: "dev-1",
      credential: "zdv_secret",
      enabled: true,
    });
    expect(s.urls).toEqual([
      { url: "wss://cloud.example.invalid/api/devices/connect", credential: "zdv_secret" },
    ]);
    s.sockets[0]!.open();
    expect(s.companion.state(s.remote.id)).toEqual({
      enabled: true,
      connected: true,
      paused: false,
      ownerAccess: false,
      botRuns: false,
    });
  });

  test("a server that refuses, or no sign-in, leaves sharing off", async () => {
    expect(await setup({ pairStatus: 401 }).companion.enable("x")).toBe(false);
    const noSignIn = setup({ token: null });
    expect(await noSignIn.companion.enable(noSignIn.remote.id)).toBe(false);
    expect(noSignIn.sockets).toHaveLength(0);
    expect(noSignIn.companion.state(noSignIn.remote.id).enabled).toBe(false);
  });

  test("a bot nobody allowed asks first; allowing once runs it and the next one asks again", async () => {
    const s = setup();
    await s.companion.enable(s.remote.id);
    const socket = s.sockets[0]!;
    socket.open();
    request(socket, "r1", "run", { command: "uname -a", bot: "ops", botId: "bot-1" });
    await settle();
    expect(s.approvals.list()).toHaveLength(1);
    expect(s.approvals.list()[0]).toMatchObject({
      serverName: "Cloud",
      bot: "ops",
      method: "run",
      detail: "uname -a",
      guarded: [],
    });
    expect(s.attention()).toBe(1);
    expect(s.ran).toEqual([]);
    s.approvals.decide("p1", "once");
    await settle();
    expect(answers(socket)).toEqual([
      { id: "r1", result: { exitCode: 0, output: "ran uname -a", truncated: false } },
    ]);
    request(socket, "r2", "run", { command: "ls", bot: "ops", botId: "bot-1" });
    await settle();
    expect(s.approvals.list()).toHaveLength(1);
  });

  test("allowing always lets that bot's ordinary commands through, but not another bot's, and never a delete", async () => {
    const s = setup();
    await s.companion.enable(s.remote.id);
    const socket = s.sockets[0]!;
    socket.open();
    request(socket, "r1", "run", { command: "ls", bot: "ops", botId: "bot-1" });
    await settle();
    s.approvals.decide("p1", "always");
    await settle();
    expect(s.grants.allows(s.remote.id, "bot-1")).toBe(true);

    request(socket, "r2", "run", { command: "pwd", bot: "ops", botId: "bot-1" });
    await settle();
    expect(s.approvals.list()).toEqual([]);
    expect(s.ran).toEqual(["ls", "pwd"]);

    request(socket, "r3", "run", { command: "pwd", bot: "other", botId: "bot-2" });
    request(socket, "r4", "run", { command: "rm -rf data", bot: "ops", botId: "bot-1" });
    await settle();
    expect(s.approvals.list().map((a) => a.detail)).toEqual(["pwd", "rm -rf data"]);
    expect(s.approvals.list()[1]!.guarded).toEqual(["rm"]);
  });

  test("a refusal, or a request nobody answers, is DENIED and nothing runs", async () => {
    const s = setup();
    await s.companion.enable(s.remote.id);
    const socket = s.sockets[0]!;
    socket.open();
    request(socket, "r1", "run", { command: "ls", bot: "ops", botId: "bot-1" });
    await settle();
    s.approvals.decide("p1", "deny");
    await settle();
    expect(answers(socket)).toEqual([{ id: "r1", error: { code: "DENIED" } }]);
    expect(s.ran).toEqual([]);
  });

  test("a request with no bot id always asks, and anything but run and list is unsupported", async () => {
    const s = setup();
    await s.companion.enable(s.remote.id);
    const socket = s.sockets[0]!;
    socket.open();
    s.grants.allow(s.remote.id, "");
    request(socket, "r1", "run", { command: "ls" });
    request(socket, "r2", "put", { path: "/x" });
    request(socket, "r3", "run", { bot: "ops", botId: "bot-1" });
    await settle();
    expect(s.approvals.list()).toHaveLength(1);
    expect(answers(socket)).toEqual([
      { id: "r2", error: { code: "UNSUPPORTED" } },
      { id: "r3", error: { code: "UNSUPPORTED" } },
    ]);
  });

  test("listing asks like running does, and answers with the folder", async () => {
    const s = setup();
    await s.companion.enable(s.remote.id);
    const socket = s.sockets[0]!;
    socket.open();
    s.grants.allow(s.remote.id, "bot-1");
    request(socket, "r1", "list", { path: "/tmp", bot: "ops", botId: "bot-1" });
    await settle();
    expect(answers(socket)).toEqual([
      { id: "r1", result: { exitCode: 0, output: "listed /tmp", truncated: false } },
    ]);
  });

  test("pausing refuses what waits, drops the connections and refuses new requests; resuming reconnects", async () => {
    const s = setup();
    await s.companion.enable(s.remote.id);
    const socket = s.sockets[0]!;
    socket.open();
    request(socket, "r1", "run", { command: "ls", bot: "ops", botId: "bot-1" });
    await settle();
    s.companion.setPaused(true);
    await settle();
    expect(socket.closed).toBe(true);
    expect(answers(socket)).toEqual([{ id: "r1", error: { code: "DENIED" } }]);
    expect(s.companion.state(s.remote.id)).toEqual({
      enabled: true,
      connected: false,
      paused: true,
      ownerAccess: false,
      botRuns: false,
    });
    expect(s.sockets).toHaveLength(1);
    s.companion.setPaused(false);
    expect(s.sockets).toHaveLength(2);
  });

  test("turning sharing off closes the connection, forgets what was allowed and does not reconnect", async () => {
    const s = setup();
    await s.companion.enable(s.remote.id);
    s.sockets[0]!.open();
    s.grants.allow(s.remote.id, "bot-1");
    s.companion.disable(s.remote.id);
    await settle();
    expect(s.sockets[0]!.closed).toBe(true);
    expect(s.grants.allows(s.remote.id, "bot-1")).toBe(false);
    expect(s.tokens.getDevice(s.remote.id)?.enabled).toBe(false);
    expect(s.sockets).toHaveLength(1);
  });

  test("a connection that drops comes back, and start() reconnects what was on", async () => {
    const s = setup();
    await s.companion.enable(s.remote.id);
    s.sockets[0]!.open();
    s.sockets[0]!.drop();
    await settle();
    expect(s.sockets).toHaveLength(2);
    expect(s.companion.state(s.remote.id).connected).toBe(false);
    s.sockets[1]!.open();
    expect(s.companion.state(s.remote.id).connected).toBe(true);

    const again = createCompanion({
      registry: s.registry,
      tokens: s.tokens,
      grants: s.grants,
      approvals: s.approvals,
      accessToken: async () => null,
      socket: () => {
        const x = fakeSocket();
        s.sockets.push(x);
        return x;
      },
      sleep: async () => {},
    });
    again.start();
    expect(s.sockets).toHaveLength(3);
  });

  test("a keep-alive goes out while connected", async () => {
    const s = setup();
    const fast = createCompanion({
      registry: s.registry,
      tokens: s.tokens,
      grants: s.grants,
      approvals: s.approvals,
      accessToken: async () => "t",
      fetcher: (async () => Response.json({ device: { id: "d" }, credential: "zdv_x" })) as never,
      socket: () => {
        const x = fakeSocket();
        s.sockets.push(x);
        return x;
      },
      pingMs: 10,
      sleep: async () => {},
    });
    await fast.enable(s.remote.id);
    s.sockets[0]!.open();
    await Bun.sleep(35);
    expect(s.sockets[0]!.sent.filter((x) => x === "ping").length).toBeGreaterThanOrEqual(2);
    fast.stop();
  });
  describe("the owner's other devices", () => {
    const frames = (s: { sent: string[] }, type: string) =>
      answers(s).filter((f) => f.type === type);
    /** A server with sharing on and the connection open; the switch for the other devices is on unless said otherwise. */
    async function connected(on = true) {
      const s = setup();
      await s.companion.enable(s.remote.id);
      const socket = s.sockets[0]!;
      socket.open();
      if (on) expect(s.companion.setOwnerAccess(s.remote.id, true)).toBe(true);
      return { s, socket };
    }
    const ask = (socket: ReturnType<typeof fakeSocket>, id: string, command: string) =>
      request(socket, id, "run", { command, bot: "ops", botId: "bot-1" });
    const decide = (socket: ReturnType<typeof fakeSocket>, id: string, decision: string) =>
      socket.receive({ type: "decide", id, decision });

    test("nothing leaves the computer, and no order counts, until the person turns the switch on", async () => {
      const { s, socket } = await connected(false);
      ask(socket, "r1", "uname -a");
      await settle();
      expect(s.approvals.list()).toHaveLength(1);
      expect(answers(socket)).toEqual([]);
      expect(s.companion.state(s.remote.id).ownerAccess).toBe(false);
      decide(socket, "p1", "once");
      await settle();
      expect(s.approvals.list()).toHaveLength(1);
      expect(s.ran).toEqual([]);
    });

    test("with the switch on, a waiting request is shown in full and the server's answer settles it", async () => {
      const { s, socket } = await connected();
      expect(frames(socket, "capabilities")).toEqual([{ type: "capabilities", ownerAccess: true }]);
      ask(socket, "r1", "uname -a");
      await settle();
      expect(frames(socket, "approval")).toEqual([
        {
          type: "approval",
          id: "p1",
          method: "run",
          detail: "uname -a",
          bot: "ops",
          expiresAt: s.approvals.expiresAt("p1")!,
        },
      ]);
      decide(socket, "p1", "once");
      await settle();
      expect(s.ran).toEqual(["uname -a"]);
      expect(answers(socket).find((a) => a.id === "r1")).toEqual({
        id: "r1",
        result: { exitCode: 0, output: "ran uname -a", truncated: false },
      });
      expect(frames(socket, "approval_closed")).toEqual([{ type: "approval_closed", id: "p1" }]);
      expect(s.approvals.list()).toEqual([]);
    });

    test("a refusal from the server refuses the request and nothing runs", async () => {
      const { s, socket } = await connected();
      ask(socket, "r1", "uname -a");
      await settle();
      decide(socket, "p1", "deny");
      await settle();
      expect(s.ran).toEqual([]);
      expect(answers(socket).find((a) => a.id === "r1")).toEqual({
        id: "r1",
        error: { code: "DENIED" },
      });
    });

    test("the server can never say always, and an id that is not waiting does nothing", async () => {
      const { s, socket } = await connected();
      ask(socket, "r1", "uname -a");
      await settle();
      decide(socket, "p1", "always");
      decide(socket, "p1", "yes");
      decide(socket, "p999-unknown", "once");
      socket.receive({ type: "decide", id: "p1" });
      await settle();
      expect(s.approvals.list()).toHaveLength(1);
      expect(s.ran).toEqual([]);
      expect(s.grants.allows(s.remote.id, "bot-1")).toBe(false);
    });

    test("one server's answer never settles what another server asked", async () => {
      const { s, socket } = await connected();
      const second = s.registry.add({
        name: "Other",
        kind: "remote",
        webOrigin: "https://other.example.invalid",
        apiOrigin: "https://other.example.invalid",
      });
      s.tokens.set(second.id, { accessToken: "a", refreshToken: "r", expiresAt: 9e15, scope: "x" });
      await s.companion.enable(second.id);
      const other = s.sockets[1]!;
      other.open();
      // Even with the switch on for both, a request belongs to the server that asked.
      expect(s.companion.setOwnerAccess(second.id, true)).toBe(true);
      ask(socket, "r1", "uname -a");
      await settle();
      decide(other, "p1", "once");
      await settle();
      expect(s.approvals.list()).toHaveLength(1);
      expect(s.ran).toEqual([]);
      expect(frames(other, "approval")).toEqual([]);
      decide(socket, "p1", "once");
      await settle();
      expect(s.ran).toEqual(["uname -a"]);
    });

    test("a command that deletes, uses root or sends mail is never shown, and no order allows it", async () => {
      const { s, socket } = await connected();
      ask(socket, "r1", "rm -rf build");
      await settle();
      expect(frames(socket, "approval")).toEqual([]);
      expect(s.approvals.list()).toHaveLength(1);
      decide(socket, "p1", "once");
      await settle();
      expect(s.approvals.list()).toHaveLength(1);
      expect(s.ran).toEqual([]);
      // The person at the computer still can.
      s.approvals.decide("p1", "once");
      await settle();
      expect(s.ran).toEqual(["rm -rf build"]);
    });

    test("what is answered at the computer is taken off the other devices", async () => {
      const { s, socket } = await connected();
      ask(socket, "r1", "uname -a");
      await settle();
      s.approvals.decide("p1", "deny");
      await settle();
      expect(frames(socket, "approval_closed")).toEqual([{ type: "approval_closed", id: "p1" }]);
      // A late order for it does nothing.
      decide(socket, "p1", "once");
      await settle();
      expect(s.ran).toEqual([]);
    });

    test("turning the switch off takes what was shown off the other devices at once, and later orders do nothing", async () => {
      const { s, socket } = await connected();
      ask(socket, "r1", "uname -a");
      await settle();
      expect(s.companion.setOwnerAccess(s.remote.id, false)).toBe(true);
      expect(frames(socket, "approval_closed")).toEqual([{ type: "approval_closed", id: "p1" }]);
      expect(frames(socket, "capabilities")).toEqual([
        { type: "capabilities", ownerAccess: true },
        { type: "capabilities", ownerAccess: false },
      ]);
      expect(s.tokens.getDevice(s.remote.id)?.ownerAccess).toBe(false);
      decide(socket, "p1", "once");
      await settle();
      expect(s.approvals.list()).toHaveLength(1);
      expect(s.ran).toEqual([]);
    });

    test("turning the switch on shows what already waits", async () => {
      const { s, socket } = await connected(false);
      ask(socket, "r1", "uname -a");
      await settle();
      expect(answers(socket)).toEqual([]);
      s.companion.setOwnerAccess(s.remote.id, true);
      expect(frames(socket, "approval").map((a) => a.id)).toEqual(["p1"]);
    });

    test("after a reconnect, what still waits is shown again to the server", async () => {
      const { s, socket } = await connected();
      ask(socket, "r1", "uname -a");
      await settle();
      socket.drop();
      await settle();
      const again = s.sockets[1]!;
      again.open();
      expect(frames(again, "capabilities")).toEqual([{ type: "capabilities", ownerAccess: true }]);
      expect(frames(again, "approval").map((a) => a.id)).toEqual(["p1"]);
    });

    test("pausing stops the other devices' answers like everything else", async () => {
      const { s, socket } = await connected();
      ask(socket, "r1", "uname -a");
      await settle();
      s.companion.setPaused(true);
      await settle();
      decide(socket, "p1", "once");
      await settle();
      expect(s.ran).toEqual([]);
    });

    test("the switch needs sharing on, is stored, and turning sharing off turns it off", async () => {
      const s = setup();
      expect(s.companion.setOwnerAccess(s.remote.id, true)).toBe(false);
      await s.companion.enable(s.remote.id);
      expect(s.companion.setOwnerAccess(s.remote.id, true)).toBe(true);
      expect(s.tokens.getDevice(s.remote.id)?.ownerAccess).toBe(true);
      expect(s.companion.state(s.remote.id).ownerAccess).toBe(true);
      s.companion.disable(s.remote.id);
      expect(s.companion.state(s.remote.id).ownerAccess).toBe(false);
      await s.companion.enable(s.remote.id);
      expect(s.companion.state(s.remote.id).ownerAccess).toBe(false);
    });
  });
  describe("commands the person starts from another device", () => {
    type Finish = Awaited<ReturnType<typeof streamCommand>>;
    /** A command runner the test holds: what it prints, when it ends, and whether it was stopped. */
    function held() {
      const calls: {
        command: string;
        signal: AbortSignal;
        say(text: string): void;
        finish(result: Finish): void;
      }[] = [];
      const stream = ((command: string, o: Parameters<typeof streamCommand>[1]) =>
        new Promise<Finish>((resolve) => {
          const done = (r: Finish) => resolve(r);
          o.signal?.addEventListener("abort", () =>
            done({ exitCode: null, truncated: false, stopped: "cancelled" }),
          );
          calls.push({ command, signal: o.signal!, say: o.onChunk, finish: done });
        })) as typeof streamCommand;
      return { stream, calls };
    }
    const frames = (s: { sent: string[] }, type: string) =>
      answers(s).filter((f) => f.type === type);
    const ok: Finish = { exitCode: 0, truncated: false, stopped: null };
    async function ready(on = true) {
      const h = held();
      const s = setup({ stream: h.stream });
      await s.companion.enable(s.remote.id);
      const socket = s.sockets[0]!;
      socket.open();
      if (on) s.companion.setOwnerAccess(s.remote.id, true);
      return { s, socket, h };
    }
    const start = (
      socket: ReturnType<typeof fakeSocket>,
      id: string,
      command: string,
      confirmed = false,
    ) => socket.receive({ type: "run_start", id, command, confirmed });
    const cancel = (socket: ReturnType<typeof fakeSocket>, id: string) =>
      socket.receive({ type: "run_cancel", id });
    const wait = () => Bun.sleep(70);

    test("nothing runs until the person turned the switch on, and the refusal says why", async () => {
      const { socket, h } = await ready(false);
      start(socket, "run-1", "echo hi");
      await settle();
      expect(h.calls).toEqual([]);
      expect(frames(socket, "run_end")).toEqual([
        { type: "run_end", id: "run-1", exitCode: null, truncated: false, refused: "off" },
      ]);
    });

    test("with the switch on, what it prints goes back as it comes and the end carries the exit code", async () => {
      const { socket, h } = await ready();
      start(socket, "run-1", "echo hi");
      await settle();
      expect(h.calls.map((c) => c.command)).toEqual(["echo hi"]);
      h.calls[0]!.say("hi\n");
      await wait();
      expect(frames(socket, "run_output")).toEqual([
        { type: "run_output", id: "run-1", chunk: "hi\n" },
      ]);
      expect(frames(socket, "run_end")).toEqual([]);
      h.calls[0]!.finish({ exitCode: 7, truncated: true, stopped: null });
      await settle();
      expect(frames(socket, "run_end")).toEqual([
        { type: "run_end", id: "run-1", exitCode: 7, truncated: true },
      ]);
    });

    test("small pieces printed together leave as one, long output leaves in pieces that fit, in order", async () => {
      const { socket, h } = await ready();
      start(socket, "run-1", "yes");
      await settle();
      const c = h.calls[0]!;
      c.say("a");
      c.say("b");
      c.say("c");
      await wait();
      expect(frames(socket, "run_output").map((f) => f.chunk)).toEqual(["abc"]);
      c.say("x".repeat(9_000));
      c.finish(ok);
      await settle();
      const pieces = frames(socket, "run_output")
        .slice(1)
        .map((f) => f.chunk as string);
      expect(pieces.every((p) => p.length <= 4_000)).toBe(true);
      expect(pieces.join("")).toBe("x".repeat(9_000));
    });

    test("a command that deletes, uses root or sends mail needs the person's confirmation, here too", async () => {
      const { socket, h } = await ready();
      start(socket, "run-1", "rm -rf build");
      await settle();
      expect(h.calls).toEqual([]);
      expect(frames(socket, "run_end")).toEqual([
        {
          type: "run_end",
          id: "run-1",
          exitCode: null,
          truncated: false,
          refused: "needs_confirm",
        },
      ]);
      start(socket, "run-2", "rm -rf build", true);
      await settle();
      expect(h.calls.map((c) => c.command)).toEqual(["rm -rf build"]);
    });

    test("only a few run at once, and the same id is never started twice", async () => {
      const { socket, h } = await ready();
      for (const id of ["run-1", "run-2", "run-3"]) start(socket, id, "sleep 9");
      start(socket, "run-2", "sleep 9");
      await settle();
      expect(h.calls).toHaveLength(3);
      start(socket, "run-4", "sleep 9");
      await settle();
      expect(h.calls).toHaveLength(3);
      expect(frames(socket, "run_end")).toEqual([
        { type: "run_end", id: "run-4", exitCode: null, truncated: false, refused: "busy" },
      ]);
      // One ending makes room.
      h.calls[0]!.finish(ok);
      await settle();
      start(socket, "run-5", "sleep 9");
      await settle();
      expect(h.calls).toHaveLength(4);
    });

    test("stopping a command stops it, and stopping one that is not running does nothing", async () => {
      const { socket, h } = await ready();
      start(socket, "run-1", "sleep 9");
      await settle();
      cancel(socket, "run-unknown");
      await settle();
      expect(h.calls[0]!.signal.aborted).toBe(false);
      cancel(socket, "run-1");
      await settle();
      expect(h.calls[0]!.signal.aborted).toBe(true);
      expect(frames(socket, "run_end")).toEqual([
        { type: "run_end", id: "run-1", exitCode: null, truncated: false },
      ]);
    });

    test("one server cannot stop what another server started", async () => {
      const { s, socket, h } = await ready();
      const second = s.registry.add({
        name: "Other",
        kind: "remote",
        webOrigin: "https://other.example.invalid",
        apiOrigin: "https://other.example.invalid",
      });
      s.tokens.set(second.id, { accessToken: "a", refreshToken: "r", expiresAt: 9e15, scope: "x" });
      await s.companion.enable(second.id);
      const other = s.sockets[1]!;
      other.open();
      s.companion.setOwnerAccess(second.id, true);
      start(socket, "run-1", "sleep 9");
      await settle();
      cancel(other, "run-1");
      await settle();
      expect(h.calls[0]!.signal.aborted).toBe(false);
    });

    test("taking the say back, pausing, ending sharing or losing the connection stops what is running", async () => {
      for (const how of ["switch", "pause", "disable", "drop"] as const) {
        const { s, socket, h } = await ready();
        start(socket, "run-1", "sleep 9");
        await settle();
        expect(h.calls[0]!.signal.aborted).toBe(false);
        if (how === "switch") s.companion.setOwnerAccess(s.remote.id, false);
        if (how === "pause") s.companion.setPaused(true);
        if (how === "disable") s.companion.disable(s.remote.id);
        if (how === "drop") socket.drop();
        await settle();
        expect(h.calls[0]!.signal.aborted).toBe(true);
      }
    });

    test("a command that cannot be run is answered with an end, not silence", async () => {
      const failing = (() => Promise.reject(new Error("boom"))) as unknown as typeof streamCommand;
      const s = setup({ stream: failing });
      await s.companion.enable(s.remote.id);
      const socket = s.sockets[0]!;
      socket.open();
      s.companion.setOwnerAccess(s.remote.id, true);
      start(socket, "run-1", "echo hi");
      await settle();
      expect(frames(socket, "run_end")).toEqual([
        { type: "run_end", id: "run-1", exitCode: 127, truncated: false },
      ]);
    });
  });
  describe("showing the screen to the person's other devices", () => {
    const picture = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
    const screen = (fail = false): ScreenCapture & { taken: number } => ({
      taken: 0,
      async capture() {
        this.taken++;
        if (fail) throw new Error("no display");
        return picture;
      },
    });
    const ask = (socket: ReturnType<typeof fakeSocket>, id = "shot-1") =>
      socket.receive({ id, method: "screenshot", params: {} });
    async function ready(options: { screen?: ScreenCapture | null; on?: boolean } = {}) {
      const s = setup(options.screen ? { screen: options.screen } : {});
      await s.companion.enable(s.remote.id);
      const socket = s.sockets[0]!;
      socket.open();
      if (options.on !== false) s.companion.setOwnerAccess(s.remote.id, true);
      return { s, socket };
    }

    test("a computer that can show its screen says so, only while the switch is on", async () => {
      const { socket } = await ready({ screen: screen() });
      expect(answers(socket).filter((f) => f.type === "capabilities")).toEqual([
        { type: "capabilities", ownerAccess: true, screen: true },
      ]);
    });

    test("a computer that cannot (no capturer) says nothing about a screen and refuses to show one", async () => {
      const { socket } = await ready();
      expect(answers(socket).filter((f) => f.type === "capabilities")).toEqual([
        { type: "capabilities", ownerAccess: true },
      ]);
      ask(socket);
      await settle();
      expect(answers(socket).find((f) => f.id === "shot-1")).toEqual({
        id: "shot-1",
        error: { code: "UNSUPPORTED" },
      });
    });

    test("with the switch on, the picture comes back as base64 of the same bytes", async () => {
      const cap = screen();
      const { socket } = await ready({ screen: cap });
      ask(socket);
      await settle();
      const answer = answers(socket).find((f) => f.id === "shot-1")!;
      expect(Buffer.from(answer.result.jpeg, "base64")).toEqual(Buffer.from(picture));
      expect(cap.taken).toBe(1);
    });

    test("without the switch nothing is captured, and the answer is a refusal", async () => {
      const cap = screen();
      const { socket } = await ready({ screen: cap, on: false });
      ask(socket);
      await settle();
      expect(answers(socket)).toEqual([{ id: "shot-1", error: { code: "DENIED" } }]);
      expect(cap.taken).toBe(0);
    });

    test("paused, or after the switch goes off, it is refused again", async () => {
      const cap = screen();
      const { s, socket } = await ready({ screen: cap });
      s.companion.setOwnerAccess(s.remote.id, false);
      ask(socket, "late");
      await settle();
      expect(answers(socket).find((f) => f.id === "late")).toEqual({
        id: "late",
        error: { code: "DENIED" },
      });
      expect(cap.taken).toBe(0);
    });

    test("a display that cannot be captured is reported as unavailable, not as silence", async () => {
      const { socket } = await ready({ screen: screen(true) });
      ask(socket);
      await settle();
      expect(answers(socket).find((f) => f.id === "shot-1")).toEqual({
        id: "shot-1",
        error: { code: "UNAVAILABLE" },
      });
    });
  });
  describe("running the person's bots here", () => {
    type Run = {
      botId: string;
      args: readonly string[];
      signal: AbortSignal;
      out(t: string): void;
      err(t: string): void;
      end(r: { code: number | null; reason?: string }): void;
    };
    /** An engine whose runs the test finishes by hand. */
    function engine(available = true) {
      const runs: Run[] = [];
      const runner: EngineRunner = {
        available: () => available,
        run: (input, on) =>
          new Promise((resolve) => {
            const run: Run = {
              botId: input.botId,
              args: input.args,
              signal: on.signal,
              out: on.onOut,
              err: on.onErr,
              end: (r) => resolve(r as never),
            };
            on.signal.addEventListener(
              "abort",
              () => resolve({ code: null, reason: "cancelled" }),
              { once: true },
            );
            runs.push(run);
          }),
      };
      return { runner, runs };
    }
    const start = (
      socket: ReturnType<typeof fakeSocket>,
      id = "e1",
      args = ["-p", "hi"],
      botId = "bot-1",
    ) => socket.receive({ type: "engine_start", id, botId, args });
    const frames = (socket: ReturnType<typeof fakeSocket>, type: string) =>
      answers(socket).filter((f) => f.type === type);
    async function ready(
      options: { engine?: EngineRunner | null; owner?: boolean; bots?: boolean } = {},
    ) {
      const s = setup(options.engine ? { engine: options.engine } : {});
      await s.companion.enable(s.remote.id);
      const socket = s.sockets[0]!;
      socket.open();
      if (options.owner) s.companion.setOwnerAccess(s.remote.id, true);
      if (options.bots !== false) s.companion.setBotRuns(s.remote.id, true);
      return { s, socket };
    }

    test("it says it runs bots only once the person turned that on, and only when Claude Code is here", async () => {
      const off = await ready({ engine: engine().runner, bots: false });
      expect(frames(off.socket, "capabilities")).toEqual([]);
      const on = await ready({ engine: engine().runner });
      expect(frames(on.socket, "capabilities")).toEqual([
        { type: "capabilities", ownerAccess: false, botRuns: true },
      ]);
      const missing = await ready({ engine: engine(false).runner });
      expect(frames(missing.socket, "capabilities")).toEqual([
        { type: "capabilities", ownerAccess: false },
      ]);
    });

    test("it is its own switch: the other devices' say does not turn it on, nor off", async () => {
      const { s, socket } = await ready({ engine: engine().runner, owner: true });
      s.companion.setOwnerAccess(s.remote.id, false);
      const last = frames(socket, "capabilities").at(-1);
      expect(last).toEqual({ type: "capabilities", ownerAccess: false, botRuns: true });
      expect(s.companion.state(s.remote.id)).toMatchObject({ ownerAccess: false, botRuns: true });
    });

    test("with the switch on a bot's engine runs: what it prints goes back in pieces, and the end says how it went", async () => {
      const e = engine();
      const { socket } = await ready({ engine: e.runner });
      start(socket, "e1", ["-p", "--model", "sonnet", "hi"], "bot-9");
      await settle();
      expect(e.runs).toHaveLength(1);
      expect(e.runs[0]).toMatchObject({ botId: "bot-9", args: ["-p", "--model", "sonnet", "hi"] });
      e.runs[0]!.out("line one\n");
      e.runs[0]!.err("a hint");
      e.runs[0]!.out("x".repeat(9_000));
      await Bun.sleep(80);
      await settle();
      const out = frames(socket, "engine_out").map((f) => f.data as string);
      expect(out.join("")).toBe("line one\n" + "x".repeat(9_000));
      expect(Math.max(...out.map((d) => d.length))).toBeLessThanOrEqual(4_000);
      expect(frames(socket, "engine_err")).toEqual([
        { type: "engine_err", id: "e1", data: "a hint" },
      ]);
      e.runs[0]!.end({ code: 0 });
      await settle();
      expect(frames(socket, "engine_end")).toEqual([{ type: "engine_end", id: "e1", code: 0 }]);
    });

    test("without the switch nothing is started, whatever the server asks", async () => {
      const e = engine();
      const { socket } = await ready({ engine: e.runner, bots: false });
      start(socket);
      await settle();
      expect(e.runs).toHaveLength(0);
      expect(frames(socket, "engine_end")).toEqual([
        { type: "engine_end", id: "e1", code: null, reason: "off" },
      ]);
    });

    test("a computer without the engine refuses, and only a couple of bots run at once", async () => {
      const none = await ready({ engine: null });
      start(none.socket);
      await settle();
      expect(frames(none.socket, "engine_end")).toEqual([
        { type: "engine_end", id: "e1", code: null, reason: "not_installed" },
      ]);

      const e = engine();
      const { socket } = await ready({ engine: e.runner });
      start(socket, "a");
      start(socket, "b");
      start(socket, "c");
      await settle();
      expect(e.runs).toHaveLength(2);
      expect(frames(socket, "engine_end")).toEqual([
        { type: "engine_end", id: "c", code: null, reason: "busy" },
      ]);
    });

    test("Stop from the server, taking the switch back, and a dropped connection each end the engines that run", async () => {
      const e = engine();
      const { s, socket } = await ready({ engine: e.runner });
      start(socket, "a");
      start(socket, "b");
      await settle();
      socket.receive({ type: "engine_cancel", id: "a" });
      await settle();
      expect(e.runs[0]!.signal.aborted).toBe(true);
      expect(e.runs[1]!.signal.aborted).toBe(false);
      s.companion.setBotRuns(s.remote.id, false);
      await settle();
      expect(e.runs[1]!.signal.aborted).toBe(true);
      expect(frames(socket, "capabilities").at(-1)).toEqual({
        type: "capabilities",
        ownerAccess: false,
      });

      const again = engine();
      const second = await ready({ engine: again.runner });
      start(second.socket, "z");
      await settle();
      second.socket.close();
      await settle();
      expect(again.runs[0]!.signal.aborted).toBe(true);
    });

    test("an engine that blows up is reported as failed, not as silence", async () => {
      const { socket } = await ready({
        engine: { available: () => true, run: async () => Promise.reject(new Error("boom")) },
      });
      start(socket);
      await settle();
      expect(frames(socket, "engine_end")).toEqual([
        { type: "engine_end", id: "e1", code: null, reason: "failed" },
      ]);
    });

    test("turning sharing off turns the switch off with it", async () => {
      const { s } = await ready({ engine: engine().runner });
      s.companion.disable(s.remote.id);
      expect(s.companion.state(s.remote.id).botRuns).toBe(false);
    });
  });
});
