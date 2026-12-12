import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { main } from "../cli";
import type { Exec, ExecOptions, ExecResult } from "./exec";
import { zettaPaths, type LocalInstall } from "./install";
import {
  listSnapshots,
  pruneSnapshots,
  restoreSnapshot,
  snapshotName,
  takeSnapshot,
} from "./snapshot";
import { takeLock } from "./state";
import { runUpdate } from "./update";

const HEAD = "a".repeat(40);
const NEW = "b".repeat(40);
const CONTAINER = "zetta-test-pg";
const MB = 1024 * 1024;

type Call = { command: string[]; options?: ExecOptions };
type Rule = [
  match: RegExp,
  answer: ExecResult | ((call: Call) => ExecResult | Promise<ExecResult>),
];

/** The engine, git and the installer played from a list: the first rule whose pattern matches the command line answers. */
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
  const lines = () => calls.map((c) => c.command.join(" "));
  const ran = (pattern: RegExp) => calls.filter((c) => pattern.test(c.command.join(" ")));
  return { exec, calls, lines, ran };
}
const ok = (out = ""): ExecResult => ({ code: 0, out });
const no = (out = ""): ExecResult => ({ code: 1, out });

let home = "";
let dir = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "zetta-snapshot-"));
  dir = join(home, "zetta");
  mkdirSync(join(dir, ".zetta"), { recursive: true });
  writeFileSync(join(dir, "docker-compose.yml"), "services: {}\n");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const installOf = (): LocalInstall => ({
  dir,
  runtime: "docker",
  paths: zettaPaths(dir),
  apiUrl: "http://127.0.0.1:3055",
});
const backups = () => join(zettaPaths(dir).state, "backups");
const now = () => new Date("2026-12-09T15:30:00.000Z");

/** A database of `size` bytes in a running container, whose dump the fake writes to wherever `cp` is asked to put it. */
const database = (size: number, extra: Rule[] = []): Rule[] => [
  [/ps -q/, ok("abc123")],
  [/pg_database_size/, ok(`${size}`)],
  [/__drizzle_migrations/, ok("42")],
  [/cp zetta-test-pg:/, (call) => (writeFileSync(call.command.at(-1)!, "PGDMP-fake"), ok())],
  ...extra,
];
const plenty = () => 10_000 * MB;

describe("taking a snapshot", () => {
  test("asks the size, checks the disk, dumps in the container, copies out, cleans up and writes the sidecar", async () => {
    const { exec, lines } = fake(...database(100 * MB));
    const result = await takeSnapshot(installOf(), {
      exec,
      from: HEAD,
      now,
      container: CONTAINER,
      freeBytes: plenty,
    });
    const file = join(backups(), "postgres-20261209T153000Z-before-update.dump");
    expect(result).toEqual({ outcome: "done", file, bytes: "PGDMP-fake".length, migrations: 42 });
    const order = lines();
    const at = (pattern: RegExp) => order.findIndex((line) => pattern.test(line));
    const steps = [
      /^docker ps -q --filter name=\^zetta-test-pg\$/,
      /^docker exec zetta-test-pg psql -U postgres -d zetta -tAc select pg_database_size\('zetta'\)$/,
      /^docker exec zetta-test-pg pg_dump -U postgres -Fc -f \/tmp\/zetta-snapshot\.dump zetta$/,
      /^docker cp zetta-test-pg:\/tmp\/zetta-snapshot\.dump /,
      /^docker exec zetta-test-pg rm -f \/tmp\/zetta-snapshot\.dump$/,
    ].map(at);
    expect(steps.every((n) => n >= 0)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    expect(order[steps[3]!]).toEndWith(` ${file}`);
    // Both files are private, and the sidecar says what the snapshot is of.
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(`${file}.json`).mode & 0o777).toBe(0o600);
    expect(statSync(backups()).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(`${file}.json`, "utf8"))).toEqual({
      commit: HEAD,
      createdAt: "2026-12-09T15:30:00.000Z",
      bytes: "PGDMP-fake".length,
      migrations: 42,
    });
  });

  test("no database container running: skipped, with the reason, and nothing else is asked", async () => {
    const { exec, calls } = fake([/ps -q/, ok("")]);
    const result = await takeSnapshot(installOf(), {
      exec,
      from: HEAD,
      now,
      container: CONTAINER,
      freeBytes: plenty,
    });
    expect(result).toEqual({
      outcome: "skipped",
      reason: "no database is running, nothing to snapshot",
    });
    expect(calls).toHaveLength(1);
    expect(existsSync(backups())).toBe(false);
  });

  test("less than 2x the database size free: refused, naming both sizes in MB, and nothing is dumped", async () => {
    const { exec, ran } = fake(...database(100 * MB));
    const result = await takeSnapshot(installOf(), {
      exec,
      from: HEAD,
      now,
      container: CONTAINER,
      freeBytes: () => 150 * MB,
    });
    expect(result.outcome).toBe("refused");
    if (result.outcome !== "refused") return;
    expect(result.reason).toContain("100.0 MB");
    expect(result.reason).toContain("150.0 MB");
    expect(ran(/pg_dump/)).toHaveLength(0);
    expect(readdirSync(backups())).toEqual([]);
  });

  test("exactly 2x is enough", async () => {
    const { exec } = fake(...database(100 * MB));
    const result = await takeSnapshot(installOf(), {
      exec,
      from: HEAD,
      now,
      container: CONTAINER,
      freeBytes: () => 200 * MB,
    });
    expect(result.outcome).toBe("done");
  });

  test("a dump that fails: failed, nothing left in the folder, the copy in the container removed", async () => {
    const { exec, ran } = fake(...database(MB, [[/pg_dump/, no("pg_dump: error: out of space")]]));
    const result = await takeSnapshot(installOf(), {
      exec,
      from: HEAD,
      now,
      container: CONTAINER,
      freeBytes: plenty,
    });
    expect(result.outcome).toBe("failed");
    if (result.outcome === "failed") expect(result.reason).toContain("out of space");
    expect(ran(/cp /)).toHaveLength(0);
    expect(ran(/rm -f \/tmp\/zetta-snapshot\.dump/)).toHaveLength(1);
    expect(readdirSync(backups())).toEqual([]);
  });

  test("a copy that fails after writing part of the file: failed, the partial file removed", async () => {
    const { exec } = fake(...database(MB).filter(([match]) => !match.source.startsWith("cp ")), [
      /cp zetta-test-pg:/,
      (call) => (writeFileSync(call.command.at(-1)!, "PGD"), no("Error: no space left")),
    ]);
    const result = await takeSnapshot(installOf(), {
      exec,
      from: HEAD,
      now,
      container: CONTAINER,
      freeBytes: plenty,
    });
    expect(result.outcome).toBe("failed");
    expect(readdirSync(backups())).toEqual([]);
  });

  test("a size that cannot be read is a failure, not a guess", async () => {
    const { exec } = fake(
      [/ps -q/, ok("abc")],
      [/pg_database_size/, no("psql: connection refused")],
    );
    const result = await takeSnapshot(installOf(), {
      exec,
      from: HEAD,
      now,
      container: CONTAINER,
      freeBytes: plenty,
    });
    expect(result.outcome).toBe("failed");
  });

  test("the container is the one the environment names, and a test never reaches the real one by default name", async () => {
    const { exec, calls } = fake(...database(MB));
    await takeSnapshot(installOf(), {
      exec,
      from: HEAD,
      now,
      container: CONTAINER,
      freeBytes: plenty,
    });
    expect(calls.every((c) => !c.command.includes("zetta-postgres"))).toBe(true);
  });
});

describe("keeping three", () => {
  test("five snapshots are cut to the newest three, and the oldest pairs go away together", () => {
    mkdirSync(backups(), { recursive: true });
    const days = ["01", "02", "03", "04", "05"];
    for (const day of days) {
      const file = join(backups(), `postgres-202612${day}T100000Z-before-update.dump`);
      writeFileSync(file, "x");
      writeFileSync(`${file}.json`, "{}");
    }
    writeFileSync(join(backups(), "notes.txt"), "mine");
    const removed = pruneSnapshots(backups(), 3);
    expect(removed.map((f) => f.slice(backups().length + 1))).toEqual([
      "postgres-20261201T100000Z-before-update.dump",
      "postgres-20261202T100000Z-before-update.dump",
    ]);
    expect(readdirSync(backups()).sort()).toEqual([
      "notes.txt",
      "postgres-20261203T100000Z-before-update.dump",
      "postgres-20261203T100000Z-before-update.dump.json",
      "postgres-20261204T100000Z-before-update.dump",
      "postgres-20261204T100000Z-before-update.dump.json",
      "postgres-20261205T100000Z-before-update.dump",
      "postgres-20261205T100000Z-before-update.dump.json",
    ]);
  });

  test("taking a fourth snapshot prunes after it is safely written", async () => {
    mkdirSync(backups(), { recursive: true });
    for (const day of ["01", "02", "03"]) {
      writeFileSync(join(backups(), `postgres-202612${day}T100000Z-before-update.dump`), "x");
    }
    const { exec } = fake(...database(MB));
    const result = await takeSnapshot(installOf(), {
      exec,
      from: HEAD,
      now,
      container: CONTAINER,
      freeBytes: plenty,
    });
    expect(result.outcome).toBe("done");
    expect(listSnapshots(zettaPaths(dir)).map((s) => s.name)).toEqual([
      "postgres-20261209T153000Z-before-update.dump",
      "postgres-20261203T100000Z-before-update.dump",
      "postgres-20261202T100000Z-before-update.dump",
    ]);
  });

  /** A snapshot of the code at `commit` with `migrations` recorded, as an earlier update left it. */
  const earlier = (day: string, commit: string, migrations: number) =>
    seed(`postgres-202612${day}T100000Z-before-update.dump`, commit, { migrations });
  const take = (from: string, at = now) => {
    const { exec } = fake(...database(MB));
    return takeSnapshot(installOf(), {
      exec,
      from,
      now: at,
      container: CONTAINER,
      freeBytes: plenty,
    });
  };
  const names = () => listSnapshots(zettaPaths(dir)).map((s) => s.name);

  test("two snapshots of the same code and migrations leave one: the newer", async () => {
    expect((await take(HEAD, () => new Date("2026-12-09T10:00:00.000Z"))).outcome).toBe("done");
    expect((await take(HEAD, () => new Date("2026-12-09T11:00:00.000Z"))).outcome).toBe("done");
    expect(names()).toEqual(["postgres-20261209T110000Z-before-update.dump"]);
    // The sidecar of the replaced one went with it.
    expect(readdirSync(backups()).sort()).toEqual([
      "postgres-20261209T110000Z-before-update.dump",
      "postgres-20261209T110000Z-before-update.dump.json",
    ]);
  });

  test("a different commit, or a different migration count, keeps both", async () => {
    earlier("01", NEW, 42);
    earlier("02", HEAD, 41);
    expect((await take(HEAD)).outcome).toBe("done");
    expect(names()).toEqual([
      "postgres-20261209T153000Z-before-update.dump",
      "postgres-20261202T100000Z-before-update.dump",
      "postgres-20261201T100000Z-before-update.dump",
    ]);
  });

  test("three distinct snapshots and a duplicate of the newest: three remain and the oldest one is not evicted by the duplicate", async () => {
    earlier("01", "1".repeat(40), 40);
    earlier("02", "2".repeat(40), 41);
    earlier("03", HEAD, 42);
    expect((await take(HEAD)).outcome).toBe("done");
    expect(names()).toEqual([
      "postgres-20261209T153000Z-before-update.dump",
      "postgres-20261202T100000Z-before-update.dump",
      "postgres-20261201T100000Z-before-update.dump",
    ]);
  });

  test("a snapshot that fails replaces nothing", async () => {
    earlier("03", HEAD, 42);
    const { exec } = fake(...database(MB, [[/pg_dump/, no("boom")]]));
    await takeSnapshot(installOf(), {
      exec,
      from: HEAD,
      now,
      container: CONTAINER,
      freeBytes: plenty,
    });
    expect(names()).toEqual(["postgres-20261203T100000Z-before-update.dump"]);
  });

  test("a snapshot with no sidecar, or an unknown migration count, is never taken for a duplicate", async () => {
    seed("postgres-20261201T100000Z-before-update.dump", null);
    seed("postgres-20261202T100000Z-before-update.dump", HEAD, { migrations: null });
    expect((await take(HEAD)).outcome).toBe("done");
    expect(names()).toHaveLength(3);
  });

  test("a failed snapshot prunes nothing", async () => {
    mkdirSync(backups(), { recursive: true });
    for (const day of ["01", "02", "03"]) {
      writeFileSync(join(backups(), `postgres-202612${day}T100000Z-before-update.dump`), "x");
    }
    const { exec } = fake(...database(MB, [[/pg_dump/, no("boom")]]));
    await takeSnapshot(installOf(), {
      exec,
      from: HEAD,
      now,
      container: CONTAINER,
      freeBytes: plenty,
    });
    expect(listSnapshots(zettaPaths(dir))).toHaveLength(3);
  });

  test("the name carries the UTC time", () => {
    expect(snapshotName(new Date("2026-12-09T15:30:00.000Z"))).toBe(
      "postgres-20261209T153000Z-before-update.dump",
    );
  });
});

describe("the update and the snapshot", () => {
  /** git and the installer: the pull moves the head, the installer is what must not run when the snapshot stops the update. */
  const update = (rules: Rule[], checkout = { head: HEAD }) => {
    return fake(
      [/pull --ff-only/, () => ((checkout.head = NEW), ok("Updating"))],
      [/rev-parse HEAD/, () => ok(checkout.head)],
      ...rules,
      [/install\.sh/, ok("Zetta is running.")],
    );
  };
  const deps = (exec: Exec, extra: object = {}) => ({
    exec,
    now,
    pid: 4242,
    snapshot: { container: CONTAINER, freeBytes: plenty },
    ...extra,
  });

  test("takes the snapshot before the pull, with the commit the folder is on, and the installer comes last", async () => {
    const { exec, lines } = update(database(MB));
    const result = await runUpdate(installOf(), deps(exec));
    expect(result.outcome).toBe("done");
    const order = lines();
    const pull = order.findIndex((l) => l.includes("pull --ff-only"));
    const dump = order.findIndex((l) => l.includes("pg_dump"));
    const installer = order.findIndex((l) => l.includes("install.sh"));
    expect(dump).toBeGreaterThanOrEqual(0);
    expect(dump).toBeLessThan(pull);
    expect(pull).toBeLessThan(installer);
    const [snapshot] = listSnapshots(zettaPaths(dir));
    expect(snapshot!.commit).toBe(HEAD);
  });

  test("a failed snapshot stops the update before the pull: nothing moved, the outcome is failed and `to` is `from`", async () => {
    const { exec, ran } = update(database(MB, [[/pg_dump/, no("pg_dump: error: boom")]]));
    const said: string[] = [];
    const result = await runUpdate(installOf(), deps(exec, { say: (l: string) => said.push(l) }));
    expect(result.outcome).toBe("failed");
    expect(result.to).toBe(result.from);
    expect(ran(/pull --ff-only/)).toHaveLength(0);
    expect(ran(/install\.sh/)).toHaveLength(0);
    expect(said.join("\n")).toContain("The update was stopped before anything changed: ");
    expect(said.join("\n")).toContain("boom");
    expect(result.reason?.code).toBe("SNAPSHOT");
    expect(result.reason?.text).toContain("boom");
    expect(result.steps).toEqual([{ name: "snapshot", state: "failed", ms: expect.any(Number) }]);
  });

  test("a refused snapshot (the disk is short) stops the update before the pull too", async () => {
    const { exec, ran } = update(database(100 * MB));
    const said: string[] = [];
    const result = await runUpdate(
      installOf(),
      deps(exec, {
        snapshot: { container: CONTAINER, freeBytes: () => MB },
        say: (l: string) => said.push(l),
      }),
    );
    expect(result.outcome).toBe("failed");
    expect(result.to).toBe(result.from);
    expect(ran(/pull --ff-only/)).toHaveLength(0);
    expect(ran(/install\.sh/)).toHaveLength(0);
    expect(said.join("\n")).toContain("The update was stopped before anything changed: ");
  });

  test("a second update after a stopped one records the code that still runs, not a newer one", async () => {
    const checkout = { head: HEAD };
    const first = update(database(MB, [[/pg_dump/, no("boom")]]), checkout);
    await runUpdate(installOf(), deps(first.exec));
    expect(checkout.head).toBe(HEAD);
    const second = update(database(MB), checkout);
    const result = await runUpdate(installOf(), deps(second.exec));
    expect(result.outcome).toBe("done");
    expect(listSnapshots(zettaPaths(dir)).map((s) => s.commit)).toEqual([HEAD]);
    expect(checkout.head).toBe(NEW);
  });

  test("no database running: skipped, and the update goes on with a line that says so", async () => {
    const { exec, ran } = update([[/ps -q/, ok("")]]);
    const said: string[] = [];
    const result = await runUpdate(installOf(), deps(exec, { say: (l: string) => said.push(l) }));
    expect(result.outcome).toBe("done");
    expect(ran(/pull --ff-only/)).toHaveLength(1);
    expect(ran(/install\.sh/)).toHaveLength(1);
    expect(said.join("\n")).toContain("no database is running, nothing to snapshot");
  });

  test("a pull that fails after the snapshot ends as failed, runs no installer and leaves the snapshot", async () => {
    const { exec, ran } = fake(
      ...database(MB),
      [/pull --ff-only/, no("fatal")],
      [/rev-parse HEAD/, ok(HEAD)],
    );
    const result = await runUpdate(installOf(), deps(exec));
    expect(result.outcome).toBe("failed");
    expect(result.to).toBe(result.from);
    expect(ran(/install\.sh/)).toHaveLength(0);
    expect(listSnapshots(zettaPaths(dir))).toHaveLength(1);
  });
});

/** A folder with snapshots of its own, as `takeSnapshot` leaves them. */
function seed(name: string, commit: string | null, extra: Record<string, unknown> = {}) {
  mkdirSync(backups(), { recursive: true, mode: 0o700 });
  const file = join(backups(), name);
  writeFileSync(file, "PGDMP-fake", { mode: 0o600 });
  if (commit !== null)
    writeFileSync(
      `${file}.json`,
      JSON.stringify({
        commit,
        createdAt: "2026-12-09T15:30:00.000Z",
        bytes: 10,
        migrations: 7,
        ...extra,
      }),
    );
  return file;
}
const OLD = "postgres-20261208T100000Z-before-update.dump";
const LAST = "postgres-20261209T153000Z-before-update.dump";

describe("listing snapshots", () => {
  test("newest first, with the date, size, commit and migrations of the sidecar", () => {
    seed(OLD, "c".repeat(40));
    seed(LAST, HEAD);
    const list = listSnapshots(zettaPaths(dir));
    expect(list.map((s) => s.name)).toEqual([LAST, OLD]);
    expect(list[0]).toMatchObject({ commit: HEAD, migrations: 7, bytes: 10 });
    expect(list[0]!.createdAt).toBe("2026-12-09T15:30:00.000Z");
  });

  test("a dump with no sidecar is listed with no commit", () => {
    seed(LAST, null);
    expect(listSnapshots(zettaPaths(dir))[0]).toMatchObject({ name: LAST, commit: null });
  });

  test("no folder is no snapshots", () => {
    expect(listSnapshots(zettaPaths(dir))).toEqual([]);
  });
});

describe("restoring", () => {
  const restore = (rules: Rule[], which: string = "last", extra: object = {}) => {
    const f = fake(...rules, [/rev-parse --abbrev-ref HEAD/, ok("main")], [/ps -q/, ok("abc123")]);
    const said: string[] = [];
    const run = () =>
      restoreSnapshot(installOf(), which, {
        exec: f.exec,
        container: CONTAINER,
        say: (l: string) => said.push(l),
        pid: 4242,
        ...extra,
      });
    return { ...f, run, said };
  };

  test("stops the app, loads the dump, recreates the database, sets the search_path, then checks out the commit and does not run the installer", async () => {
    const file = seed(LAST, HEAD);
    const t = restore([]);
    const result = await t.run();
    expect(result).toEqual({ outcome: "done", commit: HEAD, branch: "main" });
    const order = t.lines();
    const at = (pattern: RegExp) => order.findIndex((line) => pattern.test(line));
    const steps = [
      /^docker compose stop server web$/,
      new RegExp(
        `^docker cp ${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} zetta-test-pg:/tmp/zetta-snapshot\\.dump$`,
      ),
      /psql -U postgres -d postgres .*drop database if exists zetta with \(force\).*create database zetta/,
      /^docker exec zetta-test-pg pg_restore -U postgres --no-owner -d zetta \/tmp\/zetta-snapshot\.dump$/,
      /psql -U postgres -d postgres .*alter database zetta set search_path = zetta/,
      /^docker exec zetta-test-pg rm -f \/tmp\/zetta-snapshot\.dump$/,
      new RegExp(`^git -C ${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} checkout ${HEAD}$`),
    ].map(at);
    expect(steps.every((n) => n >= 0)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    expect(t.calls[steps[0]!]!.options?.cwd).toBe(dir);
    expect(t.ran(/install\.sh/)).toHaveLength(0);
    expect(t.ran(/compose up|compose start/)).toHaveLength(0);
    const text = t.said.join("\n");
    expect(text).toContain("Run: zetta start --build");
    expect(text).toContain("To go back to the newest code: git checkout main, then zetta update");
    // The update lock is free again.
    expect(existsSync(zettaPaths(dir).lock)).toBe(false);
  });

  test("a file name picks one of the listed snapshots, a path or an unknown name is refused", async () => {
    seed(OLD, "c".repeat(40));
    seed(LAST, HEAD);
    const picked = restore([], OLD);
    expect(await picked.run()).toMatchObject({ outcome: "done", commit: "c".repeat(40) });
    for (const bad of ["../../etc/passwd", "nope.dump", `${dir}/${OLD}`]) {
      const t = restore([], bad);
      expect((await t.run()).outcome).toBe("refused");
      expect(t.calls.filter((c) => !/rev-parse|ps -q/.test(c.command.join(" ")))).toHaveLength(0);
    }
  });

  test("a snapshot with no commit in its sidecar is refused before anything is touched", async () => {
    seed(LAST, null);
    const t = restore([]);
    const result = await t.run();
    expect(result.outcome).toBe("refused");
    expect(t.ran(/compose stop/)).toHaveLength(0);
  });

  test("no snapshots: refused", async () => {
    const t = restore([]);
    expect((await t.run()).outcome).toBe("refused");
    expect(t.ran(/compose stop/)).toHaveLength(0);
  });

  test("a database that is not running is refused before the app is stopped", async () => {
    seed(LAST, HEAD);
    const t = restore([[/ps -q/, ok("")]]);
    const result = await t.run();
    expect(result.outcome).toBe("refused");
    expect(t.ran(/compose stop/)).toHaveLength(0);
  });

  test("an update that is running refuses the restore", async () => {
    seed(LAST, HEAD);
    expect(takeLock(zettaPaths(dir).lock, process.pid)).toBe(true);
    const t = restore([], "last", { pid: process.pid + 1 });
    expect((await t.run()).outcome).toBe("refused");
    expect(t.ran(/compose stop/)).toHaveLength(0);
  });

  test("a step that fails stops the sequence and names the step and the state", async () => {
    seed(LAST, HEAD);
    const cases: Array<[RegExp, string]> = [
      [/compose stop/, "stopping the app"],
      [/docker cp/, "copying the snapshot into the database container"],
      [/drop database/, "recreating the database"],
      [/pg_restore/, "loading the snapshot"],
      [/alter database/, "setting the search_path"],
      [/rm -f/, "removing the copy in the database container"],
      [/ checkout /, "checking out the code"],
    ];
    for (const [pattern, step] of cases) {
      const t = restore([[pattern, no("boom")]]);
      const result = await t.run();
      expect(result).toMatchObject({ outcome: "failed", step });
      const text = t.said.join("\n");
      expect(text).toContain(`The restore stopped while ${step}`);
      expect(text).toContain("boom");
      if (!/compose stop/.test(pattern.source))
        expect(text).toContain("server and web containers are stopped");
      // Nothing after the failed step ran.
      const order = t.lines();
      const failed = order.findIndex((l) => pattern.test(l));
      for (const later of cases.slice(cases.findIndex(([p]) => p === pattern) + 1))
        expect(order.findIndex((l) => later[0].test(l))).toBe(-1);
      expect(failed).toBeGreaterThanOrEqual(0);
      expect(existsSync(zettaPaths(dir).lock)).toBe(false);
    }
  });
});

describe("zetta restore", () => {
  const run = async (args: string[], rules: Rule[] = []) => {
    mkdirSync(join(dir, ".zetta"), { recursive: true });
    writeFileSync(join(dir, ".zetta", "installed"), "");
    const f = fake(
      [/remote get-url origin/, ok("https://github.com/g4rcez/zetta.git")],
      [/^docker info/, ok()],
      ...rules,
      [/rev-parse --abbrev-ref HEAD/, ok("main")],
      [/ps -q/, ok("abc123")],
    );
    const said: string[] = [];
    const code = await main(["restore", ...args], (l) => said.push(l), { exec: f.exec, home });
    return { code, said: said.join("\n"), ...f };
  };

  test("with no argument it lists the snapshots and restores nothing", async () => {
    seed(OLD, "c".repeat(40));
    seed(LAST, HEAD);
    const r = await run([]);
    expect(r.code).toBe(0);
    expect(r.said).toContain(LAST);
    expect(r.said).toContain(HEAD.slice(0, 12));
    expect(r.said).toContain("7 migrations");
    expect(r.said).toContain("2026-12-09");
    expect(r.ran(/compose|pg_restore|checkout/)).toHaveLength(0);
  });

  test("with no snapshots it says there are none", async () => {
    const r = await run([]);
    expect(r.code).toBe(0);
    expect(r.said).toContain("There are no snapshots yet");
  });

  test("--last without --yes says what it would do, exits 2 and touches nothing", async () => {
    seed(LAST, HEAD);
    const r = await run(["--last"]);
    expect(r.code).toBe(2);
    expect(r.said).toContain("--yes");
    expect(r.said).toContain(LAST);
    expect(r.said).toContain("written after the snapshot is lost");
    expect(r.ran(/compose stop|pg_restore|checkout|docker cp|drop database/)).toHaveLength(0);
  });

  test("--last --yes restores and exits 0; a file name works too", async () => {
    seed(OLD, "c".repeat(40));
    seed(LAST, HEAD);
    const last = await run(["--last", "--yes"]);
    expect(last.code).toBe(0);
    expect(last.ran(/pg_restore/)).toHaveLength(1);
    expect(last.ran(new RegExp(`checkout ${HEAD}`))).toHaveLength(1);
    const named = await run([OLD, "--yes"]);
    expect(named.code).toBe(0);
    expect(named.ran(new RegExp(`checkout ${"c".repeat(40)}`))).toHaveLength(1);
  });

  test("a restore that fails exits 1", async () => {
    seed(LAST, HEAD);
    const r = await run(["--last", "--yes"], [[/pg_restore/, no("boom")]]);
    expect(r.code).toBe(1);
  });

  test("status shows the last snapshot, or none", async () => {
    const none = fake(
      [/remote get-url origin/, ok("https://github.com/g4rcez/zetta.git")],
      [/^docker info/, ok()],
      [/rev-parse HEAD/, ok(HEAD)],
    );
    mkdirSync(join(dir, ".zetta"), { recursive: true });
    writeFileSync(join(dir, ".zetta", "installed"), "");
    const before: string[] = [];
    await main(["status"], (l) => before.push(l), { exec: none.exec, home });
    expect(before.join("\n")).toContain("Last snapshot: none");
    seed(LAST, HEAD);
    const after: string[] = [];
    await main(["status"], (l) => after.push(l), { exec: none.exec, home });
    expect(after.join("\n")).toContain(
      `Last snapshot: 2026-12-09 15:30 UTC (1 KB), before ${HEAD.slice(0, 12)}`,
    );
  });
});
