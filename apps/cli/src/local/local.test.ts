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

import {
  type LauncherResult,
  type UpdatePreview,
  type UpdateProgress,
  upgradeLegacyResult,
} from "@zetta/core/update-check";
import { waitFor } from "@zetta/core/wait-for";
import { main } from "../cli";
import type { Exec, ExecOptions, ExecResult } from "./exec";
import { findLocalInstall, zettaPaths, type LocalInstall } from "./install";
import { composeHost, type ComposeHostOptions } from "./compose-host";
import { createSupervisor, type SupervisedHost } from "./supervisor";
import { readLast, takeLock } from "./state";
import { ensureToken, readToken } from "./token";
import { remoteHeadOf, runUpdate } from "./update";
import { exec as realExec } from "./exec";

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
    expect(result).toMatchObject({
      outcome: "done",
      from: HEAD.slice(0, 12),
      to: REMOTE.slice(0, 12),
      at: "2026-12-06T10:00:00.000Z",
      logFile: zettaPaths(dir).updateLog,
      reason: null,
    });
    // The steps the Docker install has, in order, each with a time (the clock here does not move).
    expect(result.steps.map((s) => [s.name, s.state])).toEqual([
      ["snapshot", "skipped"],
      ["pull", "done"],
      ["installer", "done"],
    ]);
    expect(result.logTail).toContain("Zetta is running.");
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
    expect(result.reason?.code).toBe("PULL");
    expect(result.reason?.text).toContain("could not fast-forward");
    expect(result.steps.map((s) => [s.name, s.state])).toEqual([
      ["snapshot", "skipped"],
      ["pull", "failed"],
    ]);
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
    expect(result.reason?.code).toBe("INSTALLER");
    expect(result.steps.at(-1)).toMatchObject({ name: "installer", state: "failed" });
    expect(result.logTail).toContain("error: build failed");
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

describe("a folder with nothing to pull from (real git)", () => {
  const sh = (cwd: string, script: string) => {
    const done = Bun.spawnSync(["bash", "-ec", script], { cwd });
    if (done.exitCode !== 0) throw new Error(done.stderr.toString());
    return done.stdout.toString().trim();
  };
  /** git is real, against a repository in a folder; docker and the installer are played. */
  const mixed = () => {
    const played = fake([/install\.sh/, ok("Zetta is running.")]);
    const exec: Exec = (command, options) =>
      command[0] === "git" ? realExec(command, options) : played.exec(command, options);
    return { exec, ran: played.ran };
  };
  const REPAIR = () => `cd "${dir}" && git switch main && git branch -u origin/main`;

  beforeEach(() => {
    rmSync(dir, { recursive: true });
    sh(
      home,
      `git init -q -b main source
       cd source
       git config user.name Test && git config user.email test@example.invalid
       git commit -q --allow-empty -m one
       git branch fix/gone
       cd .. && git clone -q source zetta
       cd source && git commit -q --allow-empty -m two`,
    );
  });

  test("the app's update refuses a branch with no upstream before the snapshot, and the command it gives repairs it", async () => {
    sh(dir, "git switch -q --no-track -c fix/local");
    const { exec, ran } = mixed();
    const host = composeHost(installOf(), TOKEN, exec);
    const refused = await host.update();
    expect(refused.outcome).toBe("failed");
    expect(refused.reason?.code).toBe("PULL");
    expect(refused.reason?.text).toContain("the branch fix/local");
    expect(refused.reason?.text).toContain(REPAIR());
    expect(refused.steps.map((s) => [s.name, s.state])).toEqual([["pull", "failed"]]);
    expect(ran(/./)).toHaveLength(0);

    sh(home, REPAIR());
    expect((await host.update()).outcome).toBe("done");
    expect(sh(dir, "git log -1 --format=%s")).toBe("two");
  });

  test("a branch deleted on GitHub is refused", async () => {
    sh(dir, "git switch -q fix/gone");
    sh(join(home, "source"), "git branch -q -D fix/gone");
    const { exec, ran } = mixed();
    const result = await runUpdate(installOf(), { exec });
    expect(result.reason?.text).toContain("the branch fix/gone");
    expect(result.reason?.text).toContain(REPAIR());
    expect(ran(/./)).toHaveLength(0);
  });

  test("the bare commit a restore leaves is refused", async () => {
    sh(dir, "git checkout -q --detach");
    const { exec, ran } = mixed();
    const result = await runUpdate(installOf(), { exec });
    expect(result.reason?.text).toContain("a commit without a branch");
    expect(result.reason?.text).toContain(REPAIR());
    expect(ran(/./)).toHaveLength(0);
  });

  test("GitHub not answering is not blamed on the branch", async () => {
    sh(home, "mv source moved");
    const { exec } = mixed();
    const result = await runUpdate(installOf(), { exec });
    expect(result.reason?.text).toContain("GitHub did not answer");
    expect(result.reason?.text).not.toContain("git switch");
  });
});

const finishedResult = (): LauncherResult =>
  upgradeLegacyResult({
    outcome: "done",
    from: "aaaaaaaaaaaa",
    to: "bbbbbbbbbbbb",
    at: "2026-12-06T10:00:00.000Z",
    logFile: "update.log",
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
    extra: Partial<Parameters<typeof createSupervisor>[0]> &
      Pick<ComposeHostOptions, "update"> = {},
    rules: Rule[] = [],
  ) => {
    const s = server(replies);
    const f = fake(
      ...rules,
      [/@\{upstream\}/, ok("origin/main")],
      [/ls-remote/, ok(`${REMOTE}\trefs/heads/main`)],
      [/rev-parse HEAD/, ok(HEAD)],
    );
    const { update, ...rest } = extra;
    const supervisor = createSupervisor({
      host: composeHost(installOf(), TOKEN, f.exec, update ? { update } : {}),
      fetch: s.doFetch,
      now: () => 1_000_000,
      ...rest,
    });
    return { supervisor, ...s, ...f };
  };

  test("reports to the API port on this computer with the token and what it knows", async () => {
    const { supervisor, sent } = make([{ check: "off" }]);
    await supervisor.beat();
    expect(sent[0]).toEqual({
      url: "http://127.0.0.1:3055/api/launcher/heartbeat",
      auth: `Bearer ${TOKEN}`,
      // A Docker install has no rule for what an update would do, so it says nothing, in words the server accepts.
      body: {
        phase: "idle",
        head: HEAD,
        remoteHead: null,
        lastResult: null,
        preview: null,
        progress: null,
      },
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
    const result = upgradeLegacyResult({
      outcome: "done",
      from: "aaaaaaaaaaaa",
      to: "bbbbbbbbbbbb",
      at: "2026-12-06T10:00:00.000Z",
      logFile: "update.log",
    });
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

  test("the host of a Docker install gives the update the callback that tells its progress", async () => {
    let received: unknown;
    const host = composeHost(installOf(), TOKEN, fake().exec, {
      update: async (_install, deps) => {
        received = deps.onProgress;
        return finishedResult();
      },
    });
    const told: unknown[] = [];
    const onProgress = (p: unknown) => void told.push(p);
    await host.update(onProgress);
    expect(received).toBe(onProgress);
    // Without one, the update gets none.
    await host.update();
    expect(received).toBeUndefined();
  });

  test("a failed update is reported and the program stays", async () => {
    let handedOver = 0;
    const { supervisor, sent } = make([{ request: "update" }], {
      update: async () =>
        upgradeLegacyResult({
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
    // A file written before results said why is sent in the current shape, with the rest filled in.
    expect(sent[0]!.body.lastResult).toEqual({
      ...last,
      reason: null,
      startedAt: last.at,
      finishedAt: last.at,
      steps: [],
      logTail: [],
    });
  });

  test("an update that was killed is reported as interrupted when the supervisor starts, before any new one", async () => {
    const paths = zettaPaths(dir);
    writeFileSync(paths.lock, "2147483646\n");
    const { supervisor, sent } = make([{ check: "off" }]);
    supervisor.start();
    try {
      await waitFor(() => sent.length > 0);
    } finally {
      supervisor.stop();
    }
    expect(sent[0]!.body.lastResult).toMatchObject({
      outcome: "failed",
      reason: { code: "INTERRUPTED" },
    });
    expect(readLast(paths.last)?.reason?.code).toBe("INTERRUPTED");
  });

  test("a result of the current shape is sent again whole", async () => {
    const last = {
      outcome: "failed",
      from: "aaaaaaaaaaaa",
      to: "aaaaaaaaaaaa",
      at: "2026-12-06T10:05:00.000Z",
      logFile: "update.log",
      reason: { code: "PULL", text: "git could not fast-forward" },
      startedAt: "2026-12-06T10:00:00.000Z",
      finishedAt: "2026-12-06T10:05:00.000Z",
      steps: [{ name: "pull", state: "failed", ms: 300_000 }],
      logTail: ["Pulling the newest code"],
    };
    writeFileSync(zettaPaths(dir).last, JSON.stringify(last));
    const { supervisor, sent } = make([{ check: "off" }]);
    await supervisor.beat();
    expect(sent[0]!.body.lastResult).toEqual(last);
  });
});

describe("the supervisor and what an update would do", () => {
  const preview = (action: UpdatePreview["action"], commit: string): UpdatePreview => ({
    action,
    code: action === "refuse" ? "NEVER_BACK" : action === "none" ? "UP_TO_DATE" : null,
    running: { commit: HEAD.slice(0, 12), date: "2026-02-01T00:00:00Z", source: "clone" },
    remote: { commit, date: "2026-01-01T00:00:00Z" },
  });
  const result = (outcome: LauncherResult["outcome"]) =>
    ({
      ...upgradeLegacyResult({
        outcome: "failed",
        from: HEAD.slice(0, 12),
        to: HEAD.slice(0, 12),
        at: "2026-12-06T10:00:00.000Z",
        logFile: "update.log",
      }),
      outcome,
    }) satisfies LauncherResult;

  /** A host that works out `answers` in turn (the last one repeats), and counts how often it was asked. */
  function make(
    answers: Array<UpdatePreview | null | "throws">,
    options: { remote?: string | null; outcome?: LauncherResult["outcome"] } = {},
  ) {
    const sent: Array<{ phase: string; preview: UpdatePreview | null | undefined }> = [];
    let asked = 0;
    const host: SupervisedHost = {
      apiUrl: "http://127.0.0.1:3055",
      token: TOKEN,
      head: async () => HEAD,
      remoteHead: async () => (options.remote === undefined ? REMOTE : options.remote),
      update: async () => result(options.outcome ?? "failed"),
      readLast: () => null,
      preview: async () => {
        const answer = answers[Math.min(asked++, answers.length - 1)];
        if (answer === "throws") throw new Error("git is gone");
        return answer ?? null;
      },
    };
    let replies = ["none"];
    const doFetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sent.push({ phase: body.phase, preview: body.preview });
      return Response.json({ request: replies.shift() ?? "none", check: "on" });
    }) as unknown as typeof fetch;
    const supervisor = createSupervisor({ host, fetch: doFetch, now: () => 1_000_000 });
    return {
      supervisor,
      sent,
      asked: () => asked,
      reply: (...next: string[]) => void (replies = next),
    };
  }

  test("is null until a check, then the report after the check carries what it found", async () => {
    const found = preview("refuse", REMOTE);
    const { supervisor, sent, asked } = make([found]);
    await supervisor.beat();
    expect(sent.map((s) => [s.phase, s.preview?.action ?? null])).toEqual([
      ["idle", null],
      ["checking", null],
      ["idle", "refuse"],
    ]);
    expect(sent.at(-1)!.preview).toEqual(found);
    expect(asked()).toBe(1);
    expect(supervisor.snapshot().preview).toEqual(found);
  });

  test("is not worked out again on each report, only after a check or an update", async () => {
    const { supervisor, sent, asked } = make([preview("install", REMOTE)]);
    await supervisor.beat();
    await supervisor.beat();
    await supervisor.beat();
    expect(asked()).toBe(1);
    // The reports in between still carry it.
    expect(sent.at(-1)!.preview?.action).toBe("install");
  });

  test("is worked out again after an update that failed, and the last report carries the new one", async () => {
    const { supervisor, sent, asked, reply } = make(
      [preview("install", REMOTE), preview("refuse", REMOTE)],
      { outcome: "failed" },
    );
    await supervisor.beat();
    expect(asked()).toBe(1);
    reply("update");
    await supervisor.beat();
    expect(asked()).toBe(2);
    expect(sent.at(-1)).toMatchObject({ phase: "idle", preview: { action: "refuse" } });
    // The update was reported as running before the new answer was.
    expect(sent.some((s) => s.phase === "updating")).toBe(true);
  });

  test("is worked out again after an update that found nothing newer", async () => {
    const { supervisor, sent, asked, reply } = make(
      [preview("install", REMOTE), preview("none", REMOTE)],
      { outcome: "unchanged" },
    );
    await supervisor.beat();
    reply("update");
    await supervisor.beat();
    expect(asked()).toBe(2);
    expect(sent.at(-1)!.preview?.action).toBe("none");
  });

  test("is null when GitHub cannot be read, or when the host cannot work it out", async () => {
    const offline = make([preview("install", REMOTE)], { remote: null });
    await offline.supervisor.beat();
    expect(offline.asked()).toBe(0);
    expect(offline.sent.at(-1)!.preview).toBeNull();

    const broken = make(["throws"]);
    await broken.supervisor.beat();
    expect(broken.asked()).toBe(1);
    expect(broken.sent.at(-1)).toMatchObject({ phase: "idle", preview: null });
  });
});

describe("the supervisor and the progress of an update", () => {
  const STARTED = "2026-12-12T10:00:00.000Z";
  const finished = (): LauncherResult => ({
    ...upgradeLegacyResult({
      outcome: "done",
      from: HEAD.slice(0, 12),
      to: REMOTE.slice(0, 12),
      at: "2026-12-12T10:05:00.000Z",
      logFile: "update.log",
    }),
    steps: [{ name: "pull", state: "done", ms: 1000 }],
  });

  /** A host whose update tells its progress, then waits until the test lets it end. */
  function make() {
    const sent: Array<{
      phase: string;
      progress: UpdateProgress | null | undefined;
      lastResult: LauncherResult | null;
    }> = [];
    let tell: (p: UpdateProgress | null) => void = () => {};
    let release: () => void = () => {};
    const host: SupervisedHost = {
      apiUrl: "http://127.0.0.1:3055",
      token: TOKEN,
      head: async () => HEAD,
      remoteHead: async () => REMOTE,
      update: async (onProgress) => {
        tell = onProgress ?? (() => {});
        tell({ startedAt: STARTED, current: null, steps: [] });
        await new Promise<void>((resolve) => (release = resolve));
        tell(null);
        return finished();
      },
      readLast: () => null,
    };
    let replies = ["update"];
    const doFetch = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      sent.push({ phase: body.phase, progress: body.progress, lastResult: body.lastResult });
      return Response.json({ request: replies.shift() ?? "none", check: "off" });
    }) as unknown as typeof fetch;
    const supervisor = createSupervisor({ host, fetch: doFetch, now: () => 1_000_000 });
    return {
      supervisor,
      sent,
      tell: (p: UpdateProgress | null) => tell(p),
      release: () => release(),
    };
  }

  test("a report while the update runs carries the steps so far, and a step is reported at once", async () => {
    const t = make();
    const running = t.supervisor.beat();
    await waitFor(() => t.sent.some((s) => s.progress?.current === null && s.phase === "updating"));
    const during = () => t.sent.filter((s) => s.phase === "updating");
    const before = during().length;
    t.tell({
      startedAt: STARTED,
      current: "build",
      steps: [{ name: "pull", state: "done", ms: 5 }],
    });
    await waitFor(() => during().length === before + 1);
    expect(during().at(-1)!.progress).toEqual({
      startedAt: STARTED,
      current: "build",
      steps: [{ name: "pull", state: "done", ms: 5 }],
    });
    // The 10 second report in between says the same, without asking for anything.
    await t.supervisor.beat();
    expect(during().at(-1)!.progress?.current).toBe("build");
    expect(t.supervisor.snapshot().phase).toBe("updating");
    t.release();
    await running;
  });

  test("when the update ends the report has no progress and the new result", async () => {
    const t = make();
    const running = t.supervisor.beat();
    await waitFor(() => t.sent.some((s) => s.phase === "updating"));
    t.tell({ startedAt: STARTED, current: "pull", steps: [] });
    t.release();
    await running;
    const last = t.sent.at(-1)!;
    expect(last.phase).toBe("idle");
    expect(last.progress).toBeNull();
    expect(last.lastResult).toEqual(finished());
    // Nothing that said the update ended with the old result still in it while it was no longer running.
    expect(t.sent.filter((s) => s.phase === "updating").every((s) => s.lastResult === null)).toBe(
      true,
    );
  });

  test("an update's steps are not posted again when the host says it is over (null)", async () => {
    const t = make();
    const running = t.supervisor.beat();
    await waitFor(() => t.sent.some((s) => s.phase === "updating"));
    const count = t.sent.length;
    t.tell(null);
    expect(t.sent).toHaveLength(count);
    t.release();
    await running;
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

describe("zetta start and zetta stop with the updater as a service", () => {
  const original = process.env.ZETTA_DIR;
  let api: ReturnType<typeof Bun.serve> | undefined;
  beforeEach(() => {
    process.env.ZETTA_DIR = dir;
    // Zetta "answers" on the port the .env names, so `start` gets past waiting for it.
    api = Bun.serve({ port: 0, fetch: () => Response.json({ ok: true }) });
    writeFileSync(join(dir, ".env"), `ZETTA_API_PORT=${api.port}\n`);
  });
  afterEach(async () => {
    await api?.stop(true);
    if (original === undefined) delete process.env.ZETTA_DIR;
    else process.env.ZETTA_DIR = original;
  });

  const linux = { platform: "linux", uid: 1000, user: "zetta-test" } as const;
  const run = async (argv: string[], rules: Rule[]) => {
    const said: string[] = [];
    const f = fake(...rules);
    const status = await main(argv, (l) => said.push(l), {
      exec: f.exec,
      home,
      service: { ...linux, home },
    });
    return { status, text: said.join("\n"), ...f };
  };
  const unit = () => join(home, ".config", "systemd", "user", "zetta-updater.service");

  test("start builds when asked, registers the service and starts it", async () => {
    const { status, ran, text } = await run(["start", "--build"], git([[/is-active/, no()]]));
    expect(status).toBe(0);
    expect(ran(/docker compose up -d --build$/)).toHaveLength(1);
    expect(ran(/systemctl --user enable zetta-updater/)).toHaveLength(1);
    expect(ran(/systemctl --user enable --now zetta-updater/)).toHaveLength(1);
    expect(existsSync(unit())).toBe(true);
    expect(text).toContain("starts again after a reboot");
    expect(readFileSync(join(dir, ".env"), "utf8")).toContain("ZETTA_LAUNCHER_TOKEN=");
  });

  test("start without --build reuses the images", async () => {
    const { ran } = await run(["start"], git([[/is-active/, no()]]));
    expect(ran(/docker compose up -d$/)).toHaveLength(1);
    expect(ran(/--build/)).toHaveLength(0);
  });

  test("start while the installer's own updater runs registers the service and leaves the updater alone", async () => {
    const { status, ran } = await run(["start", "--build", "--keep-updater"], git());
    expect(status).toBe(0);
    expect(ran(/systemctl --user enable zetta-updater/)).toHaveLength(1);
    expect(ran(/enable --now|restart/)).toHaveLength(0);
    expect(existsSync(unit())).toBe(true);
  });

  test("with no service manager and the installer's updater running, start touches no updater", async () => {
    const { status, text, ran } = await run(
      ["start", "--keep-updater"],
      git([[/systemctl --user --version/, { code: 127, out: "not found" }]]),
    );
    expect(status).toBe(0);
    expect(text).toContain("systemd does not answer");
    expect(ran(/enable/)).toHaveLength(0);
    expect(existsSync(join(dir, ".zetta", "supervisor.pid"))).toBe(false);
  });

  test("stop takes the service out of the boot before it stops the containers", async () => {
    await run(["start", "--keep-updater"], git());
    expect(existsSync(unit())).toBe(true);
    const { status, calls, text } = await run(["stop"], git());
    expect(status).toBe(0);
    const order = calls.map((c) => c.command.join(" "));
    expect(order.findIndex((c) => c.includes("disable --now zetta-updater"))).toBeGreaterThan(-1);
    expect(order.findIndex((c) => c.includes("disable --now"))).toBeLessThan(
      order.findIndex((c) => c.includes("docker compose stop")),
    );
    expect(existsSync(unit())).toBe(false);
    expect(text).toContain("Stopped the program that updates Zetta");
  });

  test("status says whether the updater starts again after a reboot", async () => {
    const before = await run(["status"], git());
    expect(before.text).toContain("Reboot      the updater does not start again by itself");
    await run(["start", "--keep-updater"], git());
    const after = await run(["status"], git());
    expect(after.text).toContain("Reboot      the updater starts again (systemd-user)");
  });

  test("service remove stops the updater and keeps the containers", async () => {
    await run(["start", "--keep-updater"], git());
    const { status, ran, text } = await run(["service", "remove"], git());
    expect(status).toBe(0);
    expect(existsSync(unit())).toBe(false);
    expect(ran(/docker compose stop/)).toHaveLength(0);
    expect(text).toContain("Zetta itself keeps running");
  });
});
