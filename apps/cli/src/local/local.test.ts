import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { main } from "../cli";
import type { Exec, ExecOptions, ExecResult } from "./exec";
import { findLocalInstall, zettaPaths, type LocalInstall } from "./install";
import { createSupervisor } from "./supervisor";
import { readLast, takeLock } from "./state";
import { ensureToken, readToken } from "./token";
import { remoteHeadOf, runUpdate } from "./update";

const HEAD = "a".repeat(40);
const REMOTE = "b".repeat(40);
const TOKEN = "t".repeat(43);

type Call = { command: string[]; options?: ExecOptions };
type Rule = [
  match: RegExp,
  answer: ExecResult | ((call: Call) => ExecResult | Promise<ExecResult>),
];

/** git, docker and the installer played from a list: the first rule whose pattern matches the command line answers. */
function fake(...rules: Rule[]) {
  const calls: Call[] = [];
  const exec: Exec = async (command, options) => {
    const call = { command: [...command], options };
    calls.push(call);
    const line = command.join(" ");
    for (const [match, answer] of rules) {
      if (!match.test(line)) continue;
      const result = typeof answer === "function" ? await answer(call) : answer;
      for (const text of result.out.split("\n")) if (text) options?.onLine?.(text);
      return result;
    }
    return { code: 0, out: "" };
  };
  const ran = (pattern: RegExp) => calls.filter((c) => pattern.test(c.command.join(" ")));
  return { exec, calls, ran };
}
const ok = (out = ""): ExecResult => ({ code: 0, out });
const no = (out = ""): ExecResult => ({ code: 1, out });

let dir = "";
let home = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "zetta-cli-home-"));
  dir = join(home, "zetta");
  mkdirSync(join(dir, ".zetta"), { recursive: true });
  writeFileSync(join(dir, "docker-compose.yml"), "services: {}\n");
  writeFileSync(join(dir, ".zetta", "installed"), "");
  writeFileSync(join(dir, ".env"), "ZETTA_WEB_PORT=3001\nZETTA_API_PORT=3055\n");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const git = (extra: Rule[] = []): Rule[] => [
  [/remote get-url origin/, ok("https://github.com/g4rcez/zetta.git")],
  [/^docker info/, ok()],
  [/rev-parse HEAD/, ok(HEAD)],
  ...extra,
];
const installOf = (): LocalInstall => ({
  dir,
  runtime: "docker",
  paths: zettaPaths(dir),
  apiUrl: "http://127.0.0.1:3055",
});

describe("finding the installation on this computer", () => {
  test("a folder install.sh made is found, with the API port of its .env", async () => {
    const { exec } = fake(...git());
    const found = await findLocalInstall({ exec, env: {}, home });
    expect(found).toMatchObject({ dir, runtime: "docker", apiUrl: "http://127.0.0.1:3055" });
  });

  test("podman answers when docker does not", async () => {
    const { exec } = fake([/^docker info/, no()], [/^podman info/, ok()], ...git());
    expect((await findLocalInstall({ exec, env: {}, home }))?.runtime).toBe("podman");
  });

  test("a clone somebody develops in has no marker, so the VPS commands stay theirs", async () => {
    rmSync(join(dir, ".zetta", "installed"));
    const { exec } = fake(...git());
    expect(await findLocalInstall({ exec, env: {}, home })).toBeUndefined();
    // ZETTA_DIR says "this one", on purpose.
    expect(await findLocalInstall({ exec, env: { ZETTA_DIR: dir }, home })).toBeDefined();
  });

  test("a folder that is not a Zetta clone, or has no compose file, is not an installation", async () => {
    expect(
      await findLocalInstall({
        exec: fake([/remote get-url/, ok("https://example.invalid/other.git")]).exec,
        env: {},
        home,
      }),
    ).toBeUndefined();
    rmSync(join(dir, "docker-compose.yml"));
    expect(await findLocalInstall({ exec: fake(...git()).exec, env: {}, home })).toBeUndefined();
  });

  test("an installation with no container engine running says so", async () => {
    const { exec } = fake([/ info$/, no()], ...git());
    await expect(findLocalInstall({ exec, env: {}, home })).rejects.toThrow(
      "docker or podman, and neither answers",
    );
  });
});

describe("the launcher token", () => {
  test("is written once, kept after, and the .env stays private with its other lines", () => {
    const paths = zettaPaths(dir);
    expect(readToken(paths)).toBeUndefined();
    const first = ensureToken(paths);
    expect(first.created).toBe(true);
    expect(first.token.length).toBeGreaterThanOrEqual(32);
    const again = ensureToken(paths);
    expect(again).toEqual({ token: first.token, created: false });
    const text = readFileSync(paths.rootEnv, "utf8");
    expect(text).toContain("ZETTA_API_PORT=3055");
    expect(text.match(/ZETTA_LAUNCHER_TOKEN=/g)).toHaveLength(1);
    expect(statSync(paths.rootEnv).mode & 0o777).toBe(0o600);
  });

  test("a token too short to count is replaced", () => {
    const paths = zettaPaths(dir);
    writeFileSync(paths.rootEnv, "ZETTA_LAUNCHER_TOKEN=short\n");
    expect(ensureToken(paths).created).toBe(true);
    expect(readToken(paths)!.length).toBeGreaterThanOrEqual(32);
  });
});

describe("asking git whether there is a newer commit", () => {
  test("reads the branch the checkout follows and downloads nothing", async () => {
    const { exec, calls } = fake(
      [/@\{upstream\}/, ok("origin/release")],
      [/ls-remote/, ok(`${REMOTE}\trefs/heads/release`)],
    );
    expect(await remoteHeadOf(dir, exec)).toBe(REMOTE);
    const asked = calls.find((c) => c.command.includes("ls-remote"))!;
    expect(asked.command.slice(-2)).toEqual(["origin", "refs/heads/release"]);
    expect(calls.some((c) => c.command.includes("fetch") || c.command.includes("pull"))).toBe(
      false,
    );
  });

  test("a checkout that follows nothing asks about main, and being offline is null", async () => {
    const offline = fake([/@\{upstream\}/, no()], [/ls-remote/, no("could not resolve host")]);
    expect(await remoteHeadOf(dir, offline.exec)).toBeNull();
    expect(offline.calls.find((c) => c.command.includes("ls-remote"))!.command.at(-1)).toBe(
      "refs/heads/main",
    );
  });
});

describe("the update", () => {
  const now = () => new Date("2026-12-06T10:00:00.000Z");

  test("pulls, then runs the installer it just pulled, and writes how it ended", async () => {
    let head = HEAD;
    const { exec, calls } = fake(
      [/pull --ff-only/, () => ((head = REMOTE), ok("Updating"))],
      [/rev-parse HEAD/, () => ok(head)],
      [/install\.sh/, ok("Zetta is running.")],
    );
    const said: string[] = [];
    const result = await runUpdate(installOf(), { exec, now, pid: 4242, say: (l) => said.push(l) });
    expect(result).toEqual({
      outcome: "done",
      from: HEAD.slice(0, 12),
      to: REMOTE.slice(0, 12),
      at: "2026-12-06T10:00:00.000Z",
      logFile: zettaPaths(dir).updateLog,
    });
    const order = calls.map((c) => c.command.join(" "));
    expect(order.findIndex((c) => c.includes("pull --ff-only"))).toBeLessThan(
      order.findIndex((c) => c.includes("install.sh")),
    );
    const installer = calls.find((c) => c.command.includes(join(dir, "install.sh")))!;
    expect(installer.options?.env).toEqual({ ZETTA_DIR: dir, ZETTA_INSTALL_FROM_CLI: "1" });
    expect(installer.options?.cwd).toBe(dir);
    expect(readLast(zettaPaths(dir).last)).toEqual(result);
    expect(readFileSync(zettaPaths(dir).updateLog, "utf8")).toContain("Zetta is running.");
    expect(said.join("\n")).toContain("Updated");
    // The token is there before the containers are replaced, and the lock is free again.
    expect(readToken(zettaPaths(dir))).toBeDefined();
    expect(existsSync(zettaPaths(dir).lock)).toBe(false);
  });

  test("a pull that cannot fast-forward ends as failed and never runs the installer", async () => {
    const { exec, ran } = fake(
      [/pull --ff-only/, no("fatal: Not possible to fast-forward")],
      ...git(),
    );
    const result = await runUpdate(installOf(), { exec, now, pid: 4242 });
    expect(result.outcome).toBe("failed");
    expect(ran(/install\.sh/)).toHaveLength(0);
    expect(readFileSync(zettaPaths(dir).updateLog, "utf8")).toContain("could not fast-forward");
    expect(existsSync(zettaPaths(dir).lock)).toBe(false);
  });

  test("an installer that fails ends as failed, with the new commit named", async () => {
    let head = HEAD;
    const { exec } = fake(
      [/pull --ff-only/, () => ((head = REMOTE), ok())],
      [/rev-parse HEAD/, () => ok(head)],
      [/install\.sh/, no("error: build failed")],
    );
    const result = await runUpdate(installOf(), { exec, now, pid: 4242 });
    expect(result).toMatchObject({ outcome: "failed", to: REMOTE.slice(0, 12) });
    expect(readFileSync(zettaPaths(dir).updateLog, "utf8")).toContain("build failed");
  });

  test("a second update while one runs is refused, and a dead owner's lock is taken over", async () => {
    const paths = zettaPaths(dir);
    expect(takeLock(paths.lock, process.pid)).toBe(true);
    const busy = fake(...git());
    // This process holds the lock; the update runs as another pid.
    const refused = await runUpdate(installOf(), { exec: busy.exec, now, pid: process.pid + 1 });
    expect(refused.outcome).toBe("failed");
    expect(busy.ran(/pull/)).toHaveLength(0);
    rmSync(paths.lock);
    writeFileSync(paths.lock, "2147483646\n");
    const free = fake(...git());
    expect((await runUpdate(installOf(), { exec: free.exec, now, pid: 4242 })).outcome).toBe(
      "done",
    );
  });
});

describe("the supervisor", () => {
  type Sent = { url: string; body: any; auth: string | null };
  function server(replies: Array<{ request?: string; check?: string } | "down">) {
    const sent: Sent[] = [];
    let n = 0;
    const doFetch = (async (url: string, init: RequestInit) => {
      sent.push({
        url,
        body: JSON.parse(String(init.body)),
        auth: new Headers(init.headers).get("authorization"),
      });
      const reply = replies[Math.min(n++, replies.length - 1)];
      if (reply === "down") throw new Error("connect ECONNREFUSED");
      return Response.json({ request: "none", check: "on", ...reply });
    }) as unknown as typeof fetch;
    return { sent, doFetch };
  }
  const make = (
    replies: Parameters<typeof server>[0],
    extra: Partial<Parameters<typeof createSupervisor>[0]> = {},
    rules: Rule[] = [],
  ) => {
    const s = server(replies);
    const f = fake(
      ...rules,
      [/@\{upstream\}/, ok("origin/main")],
      [/ls-remote/, ok(`${REMOTE}\trefs/heads/main`)],
      [/rev-parse HEAD/, ok(HEAD)],
    );
    const supervisor = createSupervisor({
      install: installOf(),
      token: TOKEN,
      exec: f.exec,
      fetch: s.doFetch,
      now: () => 1_000_000,
      ...extra,
    });
    return { supervisor, ...s, ...f };
  };

  test("reports to the API port on this computer with the token and what it knows", async () => {
    const { supervisor, sent } = make([{ check: "off" }]);
    await supervisor.beat();
    expect(sent[0]).toEqual({
      url: "http://127.0.0.1:3055/api/launcher/heartbeat",
      auth: `Bearer ${TOKEN}`,
      body: { phase: "idle", head: HEAD, remoteHead: null, lastResult: null },
    });
  });

  test("checks by itself the first time, then not for a day, and never with the check off", async () => {
    let t = 1_000_000;
    const on = make([{}], { now: () => t });
    await on.supervisor.beat();
    expect(on.ran(/ls-remote/)).toHaveLength(1);
    // The result reaches the server in the report that follows the check.
    expect(on.sent.at(-1)!.body).toMatchObject({ phase: "idle", head: HEAD, remoteHead: REMOTE });
    await on.supervisor.beat();
    expect(on.ran(/ls-remote/)).toHaveLength(1);
    t += 24 * 60 * 60 * 1000 + 1;
    await on.supervisor.beat();
    expect(on.ran(/ls-remote/)).toHaveLength(2);

    const off = make([{ check: "off" }]);
    await off.supervisor.beat();
    await off.supervisor.beat();
    expect(off.ran(/ls-remote/)).toHaveLength(0);
  });

  test("a check the app asks for runs even with the check switch off, and says it is checking", async () => {
    const { supervisor, sent, ran } = make([{ request: "check", check: "off" }]);
    await supervisor.beat();
    expect(ran(/ls-remote/)).toHaveLength(1);
    expect(sent.map((s) => s.body.phase)).toEqual(["idle", "checking", "idle"]);
  });

  test("an offline check keeps what was known and tries again in an hour", async () => {
    let t = 1_000_000;
    const { supervisor, ran } = make([{}], { now: () => t }, [
      [/ls-remote/, no("could not resolve host")],
    ]);
    await supervisor.beat();
    expect(supervisor.snapshot().remoteHead).toBeNull();
    t += 30 * 60 * 1000;
    await supervisor.beat();
    expect(ran(/ls-remote/)).toHaveLength(1);
    t += 31 * 60 * 1000;
    await supervisor.beat();
    expect(ran(/ls-remote/)).toHaveLength(2);
  });

  test("an update the app asks for runs once, is reported as updating, then with its result, then hands over", async () => {
    const result = {
      outcome: "done" as const,
      from: "aaaaaaaaaaaa",
      to: "bbbbbbbbbbbb",
      at: "2026-12-06T10:00:00.000Z",
      logFile: "update.log",
    };
    let updates = 0;
    let handedOver = 0;
    const { supervisor, sent } = make([{ request: "update" }], {
      update: async () => {
        updates++;
        // A report while the update runs is only a keepalive: it asks for nothing and starts nothing.
        await supervisor.beat();
        return result;
      },
      onUpdated: () => void handedOver++,
    });
    await supervisor.beat();
    expect(updates).toBe(1);
    expect(handedOver).toBe(1);
    expect(sent.map((s) => s.body.phase)).toEqual(["idle", "updating", "updating", "idle"]);
    expect(sent.at(-1)!.body.lastResult).toEqual(result);
  });

  test("a failed update is reported and the program stays", async () => {
    let handedOver = 0;
    const { supervisor, sent } = make([{ request: "update" }], {
      update: async () => ({
        outcome: "failed",
        from: "aaaaaaaaaaaa",
        to: "aaaaaaaaaaaa",
        at: "2026-12-06T10:00:00.000Z",
        logFile: "update.log",
      }),
      onUpdated: () => void handedOver++,
    });
    await supervisor.beat();
    expect(handedOver).toBe(0);
    expect(sent.at(-1)!.body).toMatchObject({ phase: "idle", lastResult: { outcome: "failed" } });
  });

  test("a server that is down (an update replaces its container) is not an error", async () => {
    const { supervisor, ran } = make(["down"]);
    await supervisor.beat();
    await supervisor.beat();
    expect(ran(/ls-remote/)).toHaveLength(0);
    expect(supervisor.snapshot().phase).toBe("idle");
  });

  test("the last result of an earlier run is sent again after a restart", async () => {
    const last = {
      outcome: "done",
      from: "aaaaaaaaaaaa",
      to: "bbbbbbbbbbbb",
      at: "2026-12-06T10:00:00.000Z",
      logFile: "update.log",
    };
    writeFileSync(zettaPaths(dir).last, JSON.stringify(last));
    const { supervisor, sent } = make([{ check: "off" }]);
    await supervisor.beat();
    expect(sent[0]!.body.lastResult).toEqual(last);
  });
});

describe("zetta update and zetta status", () => {
  const run = async (argv: string[], rules: Rule[]) => {
    const said: string[] = [];
    const f = fake(...rules);
    const status = await main(argv, (l) => said.push(l), { exec: f.exec });
    return { status, text: said.join("\n"), ...f };
  };
  const original = process.env.ZETTA_DIR;
  beforeEach(() => {
    process.env.ZETTA_DIR = dir;
  });
  afterEach(() => {
    if (original === undefined) delete process.env.ZETTA_DIR;
    else process.env.ZETTA_DIR = original;
  });

  test("update --check compares the checkout with GitHub", async () => {
    const behind = await run(
      ["update", "--check"],
      git([[/ls-remote/, ok(`${REMOTE}\trefs/heads/main`)]]),
    );
    expect(behind.status).toBe(0);
    expect(behind.text).toContain(`${HEAD.slice(0, 12)} -> ${REMOTE.slice(0, 12)}`);
    const current = await run(
      ["update", "--check"],
      git([[/ls-remote/, ok(`${HEAD}\trefs/heads/main`)]]),
    );
    expect(current.text).toContain("Up to date");
  });

  test("with an installation here, update does not reach for the VPS", async () => {
    const { ran } = await run(
      ["update", "--check"],
      git([[/ls-remote/, ok(`${HEAD}\trefs/heads/main`)]]),
    );
    expect(ran(/ssh/)).toHaveLength(0);
  });

  test("with no installation here, update and status are the VPS ones", async () => {
    rmSync(join(dir, "docker-compose.yml"));
    const said: string[] = [];
    const status = await main(["update", "--check", "--dry-run"], (l) => said.push(l), {
      exec: fake(...git()).exec,
    });
    expect(status).toBe(0);
    expect(said.join("\n")).toContain("main of https://github.com/g4rcez/zetta.git");
  });

  test("a flag only the VPS command has goes to the VPS command, not to the local one", async () => {
    const said: string[] = [];
    const f = fake(...git());
    await main(["update", "--check", "--dry-run"], (l) => said.push(l), { exec: f.exec });
    expect(said.join("\n")).toContain("main of https://github.com/g4rcez/zetta.git");
  });

  test("status shows the folder, the version, the updater and the containers", async () => {
    const { status, text, ran } = await run(
      ["status"],
      git([[/compose ps/, ok("zetta-server-1 running")]]),
    );
    expect(status).toBe(0);
    expect(text).toContain(`Folder      ${dir}`);
    expect(text).toContain(`Version     ${HEAD.slice(0, 12)}`);
    expect(text).toContain("Updater     off");
    expect(text).toContain("zetta-server-1 running");
    expect(ran(/docker compose ps/)).toHaveLength(1);
  });

  test("stop with nothing running still stops the containers", async () => {
    const { status, ran, text } = await run(["stop"], git());
    expect(status).toBe(0);
    expect(ran(/docker compose stop/)).toHaveLength(1);
    expect(text).toContain("Your data is kept");
  });

  test("start and stop say where to install from when there is no installation", async () => {
    rmSync(join(dir, "docker-compose.yml"));
    await expect(run(["start"], git())).rejects.toThrow(
      "curl -fsSL https://zettabot.app/install | bash",
    );
  });
});
