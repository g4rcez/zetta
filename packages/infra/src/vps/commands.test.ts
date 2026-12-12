import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import production from "../../environments/production";
import { buildEnvironment, releaseName } from "../core/build";
import { UpdateRefused } from "../core/errors";
import * as commands from "./commands";
import { CommandError } from "./commands";
import { parseEnvironment } from "./environment";
import { PATHS, RELEASE_ID } from "./layout";
import { rsyncHost, sshOptions, type Remote } from "../core/ssh";
import { findWorkspace, resolveVersions, type Workspace } from "../core/workspace";

const workspace = findWorkspace();
const environment = parseEnvironment("production", production.define, {
  DEPLOY_HOST: "203.0.113.7",
  DEPLOY_DOMAIN: "zetta.example.invalid",
});

/** A server that records what it is asked. `probes` answers each login check in turn, then yes. */
function fakeServer(
  options: {
    probes?: boolean[];
    failing?: string;
    status?: number;
    workspace?: Workspace;
    /** What the server answers to a short command. */
    answer?: string;
  } = {},
) {
  const log: string[] = [];
  const said: string[] = [];
  const probes = [...(options.probes ?? [])];
  const connect = (user: string): Remote => ({
    user,
    probe: async () => {
      const answer = probes.shift() ?? true;
      log.push(`${user}:probe:${answer}`);
      return answer;
    },
    run: async (step) => {
      log.push(`${user}:${step.id}`);
      return step.id === options.failing ? (options.status ?? 1) : 0;
    },
    capture: async (command) => {
      log.push(`${user}:capture:${command.split(" ")[0]}`);
      return options.answer ?? "";
    },
    interactive: async (command) => {
      log.push(`${user}:interactive:${command}`);
      return 0;
    },
    upload: async (_, destination) => void log.push(`${user}:upload:${destination}`),
    download: async () => {},
    close: async () => {},
  });
  const context: commands.Context = {
    environment,
    versions: resolveVersions(workspace),
    connect,
    mode: "dry-run",
    say: (line) => void said.push(line),
    program: "zetta infra",
    workspace: options.workspace ?? workspace,
  };
  return { log, said, context };
}

describe("bootstrap", () => {
  test("uses root only until the admin login works, and closes root login after that", async () => {
    const { log, context } = fakeServer({ probes: [false] });
    await commands.bootstrap(context);
    expect(log.slice(0, 6)).toEqual([
      "deploy:probe:false",
      "root:accounts",
      "root:admin",
      "deploy:probe:true",
      "deploy:sshd",
      "deploy:probe:true",
    ]);
    expect(log.filter((line) => line.startsWith("root:"))).toEqual(["root:accounts", "root:admin"]);
  });

  test("changes nothing when the name of the service account is taken", async () => {
    const { log, context } = fakeServer({ probes: [false], failing: "accounts" });
    await expect(commands.bootstrap(context)).rejects.toThrow(/"accounts" failed/);
    expect(log).toEqual(["deploy:probe:false", "root:accounts"]);
  });

  test("names the next commands the way this program was called", async () => {
    const { said, context } = fakeServer();
    await commands.bootstrap(context);
    expect(said.at(-1)).toContain("2. zetta infra deploy --env production");
  });

  test("keeps root login open when the admin login does not work", async () => {
    const { log, context } = fakeServer({ probes: [false, false] });
    await expect(commands.bootstrap(context)).rejects.toThrow(/root login stays open/);
    expect(log).not.toContain("deploy:sshd");
  });

  test("takes the SSH change back when a new login fails after it", async () => {
    const { log, context } = fakeServer({ probes: [true, true, false] });
    await expect(commands.bootstrap(context)).rejects.toThrow(/was removed/);
    expect(log.at(-1)).toBe("deploy:capture:rm");
  });

  test("asks for a restart after a kernel upgrade and stops there", async () => {
    const { log, context } = fakeServer({ failing: "packages", status: 75 });
    await expect(commands.bootstrap(context)).rejects.toThrow(/Restart the server/);
    expect(log.at(-1)).toBe("deploy:packages");
  });
});

describe("deploy", () => {
  test("uploads, installs, migrates, switches and prunes, in that order", async () => {
    const { log, context } = fakeServer();
    await commands.deploy(context);
    expect(
      log.map((line) =>
        line
          .split(":")
          .slice(0, 2)
          .join(":")
          .replace(/\/srv.*/, ""),
      ),
    ).toEqual([
      "deploy:probe",
      "deploy:preflight",
      "deploy:prepare",
      "deploy:upload",
      "deploy:install",
      "deploy:migrate",
      "deploy:activate",
      "deploy:prune",
      "deploy:updater",
    ]);
  });

  test.each(["preflight", "install"])("never migrates when %s fails", async (failing) => {
    const { log, context } = fakeServer({ failing });
    await expect(commands.deploy(context)).rejects.toThrow(failing);
    expect(log).not.toContain("deploy:migrate");
    expect(log).not.toContain("deploy:activate");
  });

  test("never switches when a migration fails", async () => {
    const { log, context } = fakeServer({ failing: "migrate" });
    await expect(commands.deploy(context)).rejects.toThrow("migrate");
    expect(log).not.toContain("deploy:activate");
  });

  test("with no clone, a dry run names the public repository and fetches nothing", async () => {
    const { log, said, context } = fakeServer({
      workspace: { mode: "standalone", values: "/nowhere", valuesLabel: "~/.config/zetta/infra" },
    });
    await commands.deploy(context, { ref: "0123456789abcdef" });
    expect(said.join("\n")).toContain(
      "The code is 0123456789abcdef of https://github.com/g4rcez/zetta.git.",
    );
    expect(said.join("\n")).toContain("would build commit 0123456789abcdef");
    expect(log).toContain("deploy:activate");
  });

  test("a source that is neither a folder nor an address is refused before anything is built", async () => {
    const { log, context } = fakeServer();
    await expect(commands.deploy(context, { repo: "--upload-pack=id" })).rejects.toThrow(
      /not a folder here or the address/,
    );
    expect(log).not.toContain("deploy:prepare");
  });

  describe("with work that is not committed", () => {
    const clones: string[] = [];
    afterEach(() => {
      for (const clone of clones.splice(0)) rmSync(clone, { recursive: true, force: true });
    });
    /** A clone with one commit and `count` tracked files; `change` rewrites the first ones. */
    function clone(count = 3, change = 0) {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "zetta-deploy-test-")));
      clones.push(root);
      const git = (...args: string[]) => {
        const done = Bun.spawnSync(
          ["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args],
          { cwd: root },
        );
        if (done.exitCode !== 0) throw new Error(done.stderr.toString());
      };
      git("init", "--quiet", "--initial-branch=main");
      for (let index = 0; index < count; index++)
        writeFileSync(join(root, `file-${String(index).padStart(2, "0")}.txt`), "one\n");
      git("add", ".");
      git("commit", "--quiet", "-m", "one");
      for (let index = 0; index < change; index++)
        writeFileSync(join(root, `file-${String(index).padStart(2, "0")}.txt`), "two\n");
      return root;
    }
    const inClone = (root: string): Workspace => ({
      mode: "checkout",
      root,
      values: "/nowhere",
      valuesLabel: "nowhere",
    });

    test("stops before the server is touched, names the files and says what to do", async () => {
      const root = clone(3, 2);
      const { log, context } = fakeServer({ workspace: inClone(root) });
      context.mode = "apply";
      const error = await commands.deploy(context).catch((e) => e);
      expect(error).toBeInstanceOf(CommandError);
      const message = (error as Error).message;
      expect(message).toContain("file-00.txt, file-01.txt");
      expect(message).not.toContain("file-02.txt");
      expect(message).toContain("these changes would be left out");
      expect(message).toContain(
        "Commit them, or deploy another ref: zetta infra deploy --ref <git ref>",
      );
      expect(log).toEqual([]);
    });

    test("lists 20 files and counts the rest", async () => {
      const { context } = fakeServer({ workspace: inClone(clone(25, 25)) });
      context.mode = "apply";
      const message = ((await commands.deploy(context).catch((e) => e)) as Error).message;
      expect(message).toContain("file-19.txt");
      expect(message).not.toContain("file-20.txt");
      expect(message).toContain(" and 5 more.");
    });

    test("a file git does not know about does not stop it", async () => {
      const root = clone();
      writeFileSync(join(root, "untracked.txt"), "new\n");
      const { said, log, context } = fakeServer({ workspace: inClone(root) });
      await commands.deploy(context);
      expect(said.join("\n")).not.toContain("would stop");
      expect(log).toContain("deploy:activate");
    });

    test("a dry run says it would stop, and goes on to show the rest", async () => {
      const { said, log, context } = fakeServer({ workspace: inClone(clone(3, 1)) });
      await commands.deploy(context);
      expect(said.join("\n")).toContain(
        "would stop: There are changes here that are not committed: file-00.txt.",
      );
      expect(log).toContain("deploy:activate");
    });

    test("another ref is not affected: it is built from that commit, whatever the files are", async () => {
      const root = clone(3, 3);
      const dry = fakeServer({ workspace: inClone(root) });
      await commands.deploy(dry.context, { ref: "main" });
      expect(dry.said.join("\n")).not.toContain("would stop");
      const real = fakeServer({ workspace: inClone(root) });
      real.context.mode = "apply";
      // It gets to the build (which the fake server cannot do): the refusal is the build's, not the one about files.
      const error = await commands.deploy(real.context, { ref: "main" }).catch((e) => e);
      expect(error).toBeInstanceOf(UpdateRefused);
      expect((error as UpdateRefused).code).toBe("BUILD");
    });
  });

  test("migrate runs only the migration step, which takes its own backup", async () => {
    const { log, context } = fakeServer();
    await commands.migrate(context);
    expect(log).toEqual(["deploy:probe:true", "deploy:migrate"]);
  });
});

describe("update", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  /** A repository with an old and a new commit on main. */
  function repository() {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "zetta-update-test-")));
    folders.push(folder);
    const git = (date: string, ...args: string[]) => {
      const done = Bun.spawnSync(
        ["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args],
        { cwd: folder, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } },
      );
      if (done.exitCode !== 0) throw new Error(done.stderr.toString());
      return done.stdout.toString().trim();
    };
    git("", "init", "--quiet", "--initial-branch=main");
    writeFileSync(join(folder, "file.txt"), "one\n");
    git("", "add", ".");
    git("2026-01-01T00:00:00Z", "commit", "--quiet", "-m", "one");
    const old = git("", "rev-parse", "HEAD");
    writeFileSync(join(folder, "file.txt"), "two\n");
    git("2026-02-01T00:00:00Z", "commit", "--quiet", "-am", "two");
    return { url: `file://${folder}`, folder, old, newest: git("", "rev-parse", "HEAD") };
  }
  const running = (commit: string, date: string) =>
    `20260101T000000Z-${commit.slice(0, 12)}\n${date}`;
  const steps = (log: string[]) => log.filter((line) => !/:(probe|capture)/.test(line));

  test("reads the running release from the name of the link and the day of its commit", () => {
    expect(
      commands.parseRunning("20260101T000000Z-0123456789ab\n2026-01-01T10:00:00+00:00"),
    ).toEqual({
      id: "20260101T000000Z-0123456789ab",
      commit: "0123456789ab",
      date: "2026-01-01T10:00:00+00:00",
      source: "unknown",
      ref: undefined,
    });
    expect(commands.parseRunning("20260101T000000Z-0123456789ab")?.date).toBeUndefined();
    expect(commands.parseRunning("")).toBeUndefined();
    expect(commands.parseRunning("\n")).toBeUndefined();
    expect(commands.parseRunning("$(reboot)\n2026-01-01")).toBeUndefined();
  });

  test("reads where the release came from, and an old release that says nothing is unknown", () => {
    const id = "20260101T000000Z-0123456789ab";
    const date = "2026-01-01T10:00:00+00:00";
    expect(commands.parseRunning(`${id}\n${date}\ngithub\nmain`)).toMatchObject({
      source: "github",
      ref: "main",
      date,
    });
    expect(commands.parseRunning(`${id}\n${date}\nclone\nHEAD`)).toMatchObject({
      source: "clone",
      ref: "HEAD",
    });
    // Two lines, as a release made before the origin was written prints them.
    expect(commands.parseRunning(`${id}\n${date}`)).toMatchObject({
      source: "unknown",
      ref: undefined,
    });
    // Lines that are not what a release writes are not believed.
    expect(commands.parseRunning(`${id}\n${date}\nelsewhere\n$(reboot)`)).toMatchObject({
      source: "unknown",
      ref: undefined,
    });
  });

  test("the command that reads the running release prints what the file holds, old or new", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "zetta-running-test-")));
    folders.push(root);
    const run = (link: string) =>
      Bun.spawnSync(["sh", "-c", commands.RUNNING_RELEASE.replaceAll(PATHS.current, link)]);
    const read = (text: string) => {
      const release = join(root, "releases", "20260101T000000Z-0123456789ab");
      mkdirSync(release, { recursive: true });
      writeFileSync(join(release, "release.env"), text);
      rmSync(join(root, "current"), { force: true });
      symlinkSync(release, join(root, "current"));
      return commands.parseRunning(run(join(root, "current")).stdout.toString());
    };
    const before =
      "ZETTA_BUILD_COMMIT=0123456\nZETTA_BUILD_DATE=2026-01-01T10:00:00Z\nZETTA_INSTALL_KIND=vps\n";
    expect(read(before)).toMatchObject({
      date: "2026-01-01T10:00:00Z",
      source: "unknown",
      ref: undefined,
    });
    expect(read(`${before}ZETTA_BUILD_SOURCE=other\nZETTA_BUILD_REF=release/v1\n`)).toMatchObject({
      date: "2026-01-01T10:00:00Z",
      source: "other",
      ref: "release/v1",
    });
    // Nothing deployed: no link, nothing printed, and still a clean exit.
    const none = run(join(root, "no-such-link"));
    expect(none.exitCode).toBe(0);
    expect(commands.parseRunning(none.stdout.toString())).toBeUndefined();
  });

  test("does nothing when the server already runs the newest commit, and fetches nothing to know it", async () => {
    const { url, newest } = repository();
    const { log, said, context } = fakeServer({ answer: running(newest, "2026-02-01T00:00:00Z") });
    context.mode = "apply";
    await commands.update(context, { repo: url, ref: "main" });
    expect(said.join("\n")).toContain("Up to date");
    expect(steps(log)).toEqual([]);
  });

  test("--check says an update is waiting and changes nothing", async () => {
    const { url, old, newest } = repository();
    const { log, said, context } = fakeServer({ answer: running(old, "2026-01-01T00:00:00Z") });
    context.mode = "apply";
    await commands.update(context, { repo: url, ref: "main", check: true });
    const text = said.join("\n");
    expect(text).toContain(`Running: 20260101T000000Z-${old.slice(0, 12)} of 2026-01-01`);
    expect(text).toContain(`Newest:  ${newest.slice(0, 12)} of 2026-02-01`);
    expect(text).toContain("An update is waiting. Install it: zetta infra update --env production");
    expect(steps(log)).toEqual([]);
  });

  test("never goes back to older code, which would meet a newer database", async () => {
    const { url, old, newest } = repository();
    const { log, context } = fakeServer({ answer: running(newest, "2026-02-01T00:00:00Z") });
    context.mode = "apply";
    await expect(commands.update(context, { repo: url, ref: old })).rejects.toThrow(
      /would go back in time.*deploy --ref <git ref>/,
    );
    expect(steps(log)).toEqual([]);
  });

  test("releases the newest commit as a deploy does", async () => {
    const { folder, old, newest } = repository();
    const { log, said, context } = fakeServer({ answer: running(old, "2026-01-01T00:00:00Z") });
    await commands.update(context, { repo: folder });
    expect(said.join("\n")).toContain(`would build commit ${newest}`);
    expect(steps(log).map((line) => line.split(":").slice(0, 2).join(":"))).toEqual([
      "deploy:preflight",
      "deploy:prepare",
      "deploy:upload",
      "deploy:install",
      "deploy:migrate",
      "deploy:activate",
      "deploy:prune",
      "deploy:updater",
    ]);
  });

  test("on the server itself it checks the memory first, never restarts the updater, and builds on the disk", async () => {
    const { folder, old } = repository();
    const { log, said, context } = fakeServer({ answer: running(old, "2026-01-01T00:00:00Z") });
    context.builder = "server";
    context.workRoot = "/srv/zetta/updater/build";
    await commands.update(context, { repo: folder });
    const sequence = steps(log).map((line) => line.split(":").slice(0, 2).join(":"));
    expect(sequence).toEqual([
      "deploy:preflight",
      "deploy:capacity",
      "deploy:prepare",
      "deploy:upload",
      "deploy:install",
      "deploy:migrate",
      "deploy:activate",
      "deploy:prune",
    ]);
    // The step that asks for a restart would stop the command that runs it.
    expect(said.join("\n")).not.toContain("The updater runs the new program");
  });

  test("says it installed nothing when the server already runs the newest commit, and that it installed when it did", async () => {
    const { url, old, newest } = repository();
    const same = fakeServer({ answer: running(newest, "2026-02-01T00:00:00Z") });
    same.context.mode = "apply";
    expect(await commands.update(same.context, { repo: url, ref: "main" })).toBe("unchanged");
    const behind = fakeServer({ answer: running(old, "2026-01-01T00:00:00Z") });
    expect(await commands.update(behind.context, { repo: url, ref: "main" })).toBe("installed");
    const check = fakeServer({ answer: running(old, "2026-01-01T00:00:00Z") });
    check.context.mode = "apply";
    expect(await commands.update(check.context, { repo: url, ref: "main", check: true })).toBe(
      "waiting",
    );
  });

  test("an older remote is refused with the code NEVER_BACK", async () => {
    const { url, old, newest } = repository();
    const { context } = fakeServer({ answer: running(newest, "2026-02-01T00:00:00Z") });
    context.mode = "apply";
    const error = await commands.update(context, { repo: url, ref: old }).catch((e) => e);
    expect(error).toBeInstanceOf(UpdateRefused);
    expect((error as UpdateRefused).code).toBe("NEVER_BACK");
    expect((error as UpdateRefused).message).toContain("An update would go back in time");
  });

  test("a check against an older remote reports the refusal and exits like the other answers, and builds nothing", async () => {
    const { url, old, newest } = repository();
    const asked = fakeServer({ answer: running(newest, "2026-02-01T00:00:00Z") });
    asked.context.mode = "apply";
    const refusal = await commands
      .update(asked.context, { repo: url, ref: old })
      .catch((e) => e as UpdateRefused);
    const check = fakeServer({ answer: running(newest, "2026-02-01T00:00:00Z") });
    check.context.mode = "apply";
    expect(await commands.update(check.context, { repo: url, ref: old, check: true })).toBe(
      "refused",
    );
    const said = check.said.join("\n");
    expect(said).toContain((refusal as UpdateRefused).message);
    expect(said).not.toContain("An update is waiting");
    expect(check.log.some((line) => line.includes(":upload:") || line.includes(":release"))).toBe(
      false,
    );
  });

  test("reports each step as it starts and ends, in order", async () => {
    const { folder, old } = repository();
    const { context } = fakeServer({ answer: running(old, "2026-01-01T00:00:00Z") });
    const events: string[] = [];
    context.builder = "server";
    context.step = (event) => events.push(`${event.name}:${event.state}`);
    await commands.update(context, { repo: folder });
    expect(events).toEqual([
      "preflight:start",
      "preflight:done",
      "capacity:start",
      "capacity:done",
      "prepare:start",
      "prepare:done",
      "upload:start",
      "upload:done",
      "install:start",
      "install:done",
      "migrate:start",
      "migrate:done",
      "activate:start",
      "activate:done",
      "prune:start",
      "prune:done",
    ]);
  });

  test.each([
    ["capacity", 1, "MEMORY"],
    ["preflight", 28, "DISK"],
    ["install", 1, "INSTALL"],
    ["migrate", 1, "MIGRATE"],
    ["activate", 1, "NOT_READY_ROLLED_BACK"],
  ] as const)("a failing %s step is refused with the code %s", async (failing, status, code) => {
    const { folder, old } = repository();
    const { context } = fakeServer({
      answer: running(old, "2026-01-01T00:00:00Z"),
      failing,
      status,
    });
    context.builder = "server";
    const events: string[] = [];
    context.step = (event) => events.push(`${event.name}:${event.state}`);
    const error = await commands.update(context, { repo: folder }).catch((e) => e);
    expect(error).toBeInstanceOf(UpdateRefused);
    expect((error as UpdateRefused).code).toBe(code);
    expect(events.at(-1)).toBe(`${failing}:failed`);
  });

  test("a preflight that fails for another reason than the disk has no code of its own", async () => {
    const { folder, old } = repository();
    const { context } = fakeServer({
      answer: running(old, "2026-01-01T00:00:00Z"),
      failing: "preflight",
    });
    const error = await commands.update(context, { repo: folder }).catch((e) => e);
    expect(error).toBeInstanceOf(CommandError);
    expect(error).not.toBeInstanceOf(UpdateRefused);
  });

  test("a build that cannot start is refused with the code BUILD, and the step says it failed", async () => {
    const { folder, old } = repository();
    // In apply mode the build runs; the server answers `uname -m` with a line that is no system, so it stops before compiling anything.
    const { context } = fakeServer({ answer: running(old, "2026-01-01T00:00:00Z") });
    context.mode = "apply";
    const events: string[] = [];
    context.step = (event) => events.push(`${event.name}:${event.state}`);
    const error = await commands.update(context, { repo: folder }).catch((e) => e);
    expect(error).toBeInstanceOf(UpdateRefused);
    expect((error as UpdateRefused).code).toBe("BUILD");
    expect(events).toContain("build:start");
    expect(events.at(-1)).toBe("build:failed");
  });

  test("with nothing named, the newest code is main of the public repository, in a clone too", async () => {
    const { said, context } = fakeServer();
    await commands.update(context, { check: true });
    expect(said.join("\n")).toContain("main of https://github.com/g4rcez/zetta.git");
  });
});

describe("status", () => {
  const LAST = JSON.stringify({
    outcome: "failed",
    from: "aaaaaaaaaaaa",
    to: "aaaaaaaaaaaa",
    at: "2026-12-10T09:00:00.000Z",
    logFile: "/srv/zetta/updater/updater.log",
    reason: { code: "DISK", text: "The disk is nearly full." },
    startedAt: "2026-12-10T08:59:00.000Z",
    finishedAt: "2026-12-10T09:00:00.000Z",
    steps: [{ name: "preflight", state: "failed", ms: 2000 }],
    logTail: [],
  });

  test("ends with how the last update went, read from the updater's file as the admin user", async () => {
    const { log, said, context } = fakeServer({ answer: LAST });
    context.mode = "apply";
    await commands.status(context);
    const text = said.join("\n");
    expect(text).toContain("== Last update");
    expect(text).toContain("Outcome:  failed");
    expect(text).toContain("Reason:   The disk is nearly full. (DISK)");
    expect(text).toContain("  preflight    failed   2s");
    expect(text.indexOf("== Status")).toBeLessThan(text.indexOf("== Last update"));
    // The file belongs to the admin user: the read needs no root.
    expect(log).toContain("deploy:capture:cat");
  });

  test("says so when no update has gone through the updater, and when the file cannot be read", async () => {
    const none = fakeServer({ answer: "" });
    none.context.mode = "apply";
    await commands.status(none.context);
    expect(none.said.join("\n")).toContain("No update has run through the updater yet.");
    const garbage = fakeServer({ answer: "{ not json" });
    garbage.context.mode = "apply";
    await commands.status(garbage.context);
    expect(garbage.said.join("\n")).toContain("The record of the last update could not be read.");
  });

  test("a read that fails does not fail the status", async () => {
    const { said, context } = fakeServer();
    context.mode = "apply";
    const connect = context.connect;
    context.connect = (user) => ({
      ...connect(user),
      capture: async () => {
        throw new Error("the connection dropped");
      },
    });
    await commands.status(context);
    expect(said.join("\n")).toContain("The record of the last update could not be read.");
  });
});

describe("the database report", () => {
  test("runs as root, and a problem it finds is told apart from a report that broke", async () => {
    const fine = fakeServer();
    await commands.databaseStatus(fine.context);
    expect(fine.log).toEqual(["deploy:probe:true", "deploy:database-status"]);
    const problems = fakeServer({ failing: "database-status", status: 3 });
    await expect(commands.databaseStatus(problems.context)).rejects.toThrow(/needs attention/);
    const broken = fakeServer({ failing: "database-status", status: 1 });
    await expect(commands.databaseStatus(broken.context)).rejects.toThrow(/failed with status 1/);
  });
});

describe("what bootstrap says to do next", () => {
  test("in containers each person connects in the web app; on the host the server's CLI is signed in", async () => {
    for (const [sandbox, expected] of [
      ["podman", "connect your subscription in Studio > Accounts"],
      ["host", "zetta infra login claude-code --env production"],
    ] as const) {
      const { context, said } = fakeServer();
      context.environment = { ...environment, sandbox };
      await commands.bootstrap(context);
      expect(said.at(-1)).toContain(expected);
    }
  });
});

describe("signing an agent in", () => {
  test("runs as the zetta user with the pinned CLIs on the PATH", () => {
    const { context } = fakeServer();
    context.environment = { ...environment, sandbox: "host", agents: ["claude-code"] };
    const command = commands.loginCommand(context, "claude-code");
    expect(command).toStartWith("sudo -u zetta -H env -C /var/lib/zetta PATH=/opt/agents/bin:");
    expect(command).toEndWith("claude auth login");
    expect(() => commands.loginCommand(context, "codex")).toThrow(/does not install/);
  });

  test("in the podman sandbox signs one person in, inside the run image", () => {
    const { context } = fakeServer();
    context.environment = { ...environment, sandbox: "podman" };
    expect(() => commands.loginCommand(context, "claude-code")).toThrow(/--account/);
    expect(() => commands.loginCommand(context, "claude-code", "../../x")).toThrow(/--account/);
    const command = commands.loginCommand(context, "claude-code", "user_1");
    expect(command).toContain("/var/lib/zetta/harness-homes/user_1/claude-code");
    expect(command).toContain("zetta-harness:");
    expect(Bun.spawnSync(["bash", "-n", "-c", command]).exitCode).toBe(0);
  });

  test("the run image holds Codex too", () => {
    const { context } = fakeServer();
    context.environment = { ...environment, sandbox: "podman", agents: ["claude-code", "codex"] };
    const command = commands.loginCommand(context, "codex", "user_1");
    expect(command).toContain("/var/lib/zetta/harness-homes/user_1/codex");
    expect(command).toContain("codex login --device-auth");
    expect(Bun.spawnSync(["bash", "-n", "-c", command]).exitCode).toBe(0);
  });

  test("Pi is signed in from the app, not from here", () => {
    const { context } = fakeServer();
    context.environment = { ...environment, sandbox: "podman", agents: ["pi"] };
    expect(() => commands.loginCommand(context, "pi", "user_1")).toThrow("Studio > Accounts");
  });

  test("the run image and the server pin the same agent versions", () => {
    const { versions } = fakeServer().context;
    for (const [agent, name] of [
      ["claude-code", "CLAUDE_CODE_VERSION"],
      ["codex", "CODEX_VERSION"],
      ["pi", "PI_VERSION"],
    ] as const)
      expect(versions.harnessDockerfile).toContain(`ARG ${name}=${versions.agents[agent].version}`);
  });
});

describe("the local side", () => {
  test("a release id sorts by time and names the commit", () => {
    const id = releaseName(new Date("2026-11-25T09:05:07.123Z"), "0123456789abcdef");
    expect(id).toBe("20261125T090507Z-0123456789ab");
    expect(id).toMatch(RELEASE_ID);
  });

  test("the build sees nothing of this machine's own Zetta settings", () => {
    const built = buildEnvironment(
      { NODE_ENV: "production", ZETTA_SERVER_URL: "https://zetta.example.invalid" },
      {
        PATH: "/usr/bin",
        ZETTA_SERVER_URL: "http://localhost:3000",
        ZETTA_CONNECTION_KEY: "x",
        DATABASE_URL: "x",
        BETTER_AUTH_SECRET: "x",
        __VARLOCK_ENV: "{}",
        DEPLOY_HOST: "x",
        NODE_ENV: "development",
      },
    );
    expect(built).toEqual({
      PATH: "/usr/bin",
      NODE_ENV: "production",
      ZETTA_SERVER_URL: "https://zetta.example.invalid",
    });
  });

  test("a server builds with the Bun that bootstrap installed, because a program compiled from the compiled `zetta` crashes at start", () => {
    expect(commands.buildBunFor("server")).toBe(PATHS.bun);
    expect(commands.buildBunFor("computer")).toBeUndefined();
    expect(commands.buildBunFor(undefined)).toBeUndefined();
  });

  test("the public key is looked up next to the private one", () => {
    expect(commands.publicKeyPath("/k/id", "/h")).toBe("/k/id.pub");
    expect(commands.publicKeyPath("/k/id.pub", "/h")).toBe("/k/id.pub");
    expect(commands.publicKeyPath(undefined, "/h")).toBe("/h/.ssh/id_ed25519.pub");
  });

  test("ssh gets the port and the key, rsync an IPv6 address in brackets", () => {
    const options = sshOptions(
      { host: "h", port: 2222, user: "u", identityFile: "/k/id" },
      "/tmp/c",
    );
    expect(options.join(" ")).toContain("-p 2222 -i /k/id");
    expect(rsyncHost("2001:db8::1")).toBe("[2001:db8::1]");
    expect(rsyncHost("203.0.113.7")).toBe("203.0.113.7");
  });
});
