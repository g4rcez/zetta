// The database snapshot of the Docker install: one is taken before every `zetta update` (migrations only go forward, so a dump taken before
// them is the only way back), the newest three are kept, and `zetta restore` puts one back. The dump is written inside the database container
// and copied out with `<runtime> cp`, because an `Exec` carries text lines only. The files are private (0600): they hold sealed secrets and
// personal data, and are never uploaded anywhere.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Exec } from "./exec";
import type { LocalInstall, ZettaPaths } from "./install";
import { releaseLock, takeLock } from "./state";

/** The compose service's container (docker-compose.yml). The one place the name is written; the environment and the deps can replace it. */
export const POSTGRES_CONTAINER = process.env.ZETTA_POSTGRES_CONTAINER?.trim() || "zetta-postgres";
/** How many snapshots stay. */
export const KEEP_SNAPSHOTS = 3;
const DATABASE = "zetta";
const SUPERUSER = "postgres";
/** Where the dump lives for a moment inside the database container. */
const DUMP_IN_CONTAINER = "/tmp/zetta-snapshot.dump";
const NAME = /^postgres-\d{8}T\d{6}Z-before-update\.dump$/;
const COMMIT = /^[0-9a-f]{7,64}$/i;
const MB = 1024 * 1024;

export const backupsDir = (paths: ZettaPaths) => join(paths.state, "backups");

export const mb = (bytes: number) => `${(bytes / MB).toFixed(1)} MB`;
/** A size for a person: KB under a megabyte, else MB. */
export const sizeLabel = (bytes: number) =>
  bytes < MB ? `${Math.max(1, Math.round(bytes / 1024))} KB` : mb(bytes);

/** `postgres-20261209T153000Z-before-update.dump`: the UTC time sorts as text. */
export const snapshotName = (at: Date) =>
  `postgres-${at
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replace(/[-:]/g, "")}-before-update.dump`;

/** The last few lines an engine printed, for a message that says why a step failed. */
const tail = (out: string) =>
  out
    .trim()
    .split("\n")
    .slice(-4)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" | ") || "no output";

type Engine = { exec: Exec; runtime: LocalInstall["runtime"]; container: string };
const inContainer = (e: Engine, ...command: string[]) =>
  e.exec([e.runtime, "exec", e.container, ...command]);
const psql = (e: Engine, database: string, ...args: string[]) =>
  inContainer(e, "psql", "-U", SUPERUSER, "-d", database, ...args);

/** Is the database container running? `error` when the engine did not answer. */
async function databaseUp(e: Engine): Promise<"up" | "down" | "error"> {
  const asked = await e.exec([e.runtime, "ps", "-q", "--filter", `name=^${e.container}$`]);
  if (asked.code !== 0) return "error";
  return asked.out.trim() ? "up" : "down";
}

export type SnapshotDeps = {
  exec: Exec;
  /** The commit the code is on now: the code that matches the data this snapshot holds. */
  from: string;
  now?: () => Date;
  container?: string;
  /** Free bytes where the backups go; the real disk by default. */
  freeBytes?: (dir: string) => number;
  keep?: number;
};
export type SnapshotResult =
  | { outcome: "done"; file: string; bytes: number; migrations: number | null }
  | { outcome: "skipped" | "refused" | "failed"; reason: string };

const realFree = (dir: string) => {
  const disk = statfsSync(dir);
  return Number(disk.bavail) * Number(disk.bsize);
};

/**
 * Dumps the database before an update. `skipped`: there is no database to protect (a first install, a stopped stack). `refused`: the disk is
 * short. `failed`: the dump did not work. The caller stops the update on the last two. Never throws.
 */
export async function takeSnapshot(
  install: LocalInstall,
  deps: SnapshotDeps,
): Promise<SnapshotResult> {
  const engine: Engine = {
    exec: deps.exec,
    runtime: install.runtime,
    container: deps.container ?? POSTGRES_CONTAINER,
  };
  const folder = backupsDir(install.paths);
  const file = join(folder, snapshotName((deps.now ?? (() => new Date()))()));
  let started = false;
  try {
    const up = await databaseUp(engine);
    if (up === "down")
      return { outcome: "skipped", reason: "no database is running, nothing to snapshot" };
    if (up === "error")
      return { outcome: "failed", reason: `${install.runtime} did not say which containers run` };

    const sizeAsked = await psql(
      engine,
      DATABASE,
      "-tAc",
      `select pg_database_size('${DATABASE}')`,
    );
    const size = Number(sizeAsked.out.trim());
    if (sizeAsked.code !== 0 || !/^\d+$/.test(sizeAsked.out.trim()))
      return {
        outcome: "failed",
        reason: `the database size could not be read: ${tail(sizeAsked.out)}`,
      };

    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    const free = (deps.freeBytes ?? realFree)(folder);
    if (free < 2 * size)
      return {
        outcome: "refused",
        reason: `not enough free disk for a snapshot: the database is ${mb(size)} and ${mb(free)} are free (twice the database size is needed)`,
      };

    const counted = await psql(
      engine,
      DATABASE,
      "-tAc",
      "select count(*) from drizzle.__drizzle_migrations",
    );
    const migrations =
      counted.code === 0 && /^\d+$/.test(counted.out.trim()) ? Number(counted.out.trim()) : null;

    started = true;
    const dumped = await inContainer(
      engine,
      "pg_dump",
      "-U",
      SUPERUSER,
      "-Fc",
      "-f",
      DUMP_IN_CONTAINER,
      DATABASE,
    );
    if (dumped.code !== 0)
      return { outcome: "failed", reason: `pg_dump failed: ${tail(dumped.out)}` };
    const copied = await deps.exec([
      install.runtime,
      "cp",
      `${engine.container}:${DUMP_IN_CONTAINER}`,
      file,
    ]);
    if (copied.code !== 0)
      return { outcome: "failed", reason: `the dump could not be copied out: ${tail(copied.out)}` };
    chmodSync(file, 0o600);
    await inContainer(engine, "rm", "-f", DUMP_IN_CONTAINER);
    started = false;

    const bytes = statSync(file).size;
    writeFileSync(
      `${file}.json`,
      `${JSON.stringify({ commit: deps.from, createdAt: (deps.now ?? (() => new Date()))().toISOString(), bytes, migrations })}\n`,
      { mode: 0o600 },
    );
    chmodSync(`${file}.json`, 0o600);
    // Only now that the new one exists: its twins go (it holds the newest data for that code), then the oldest beyond the limit.
    supersedeSnapshots(install.paths, file, deps.from, migrations);
    pruneSnapshots(folder, deps.keep ?? KEEP_SNAPSHOTS);
    return { outcome: "done", file, bytes, migrations };
  } catch (error) {
    return { outcome: "failed", reason: (error as Error).message };
  } finally {
    // A dump that did not finish leaves nothing behind: not a partial file here, not a copy in the container.
    if (started) {
      rmSync(file, { force: true });
      rmSync(`${file}.json`, { force: true });
      try {
        await inContainer(engine, "rm", "-f", DUMP_IN_CONTAINER);
      } catch {
        // The container is gone; so is its copy.
      }
    }
  }
}

/**
 * Removes the snapshots (each dump and its sidecar) that are of the same code (`commit`) and the same migration count as the new `file`:
 * the new one is the better restore point for that version, and a twin would only push an older, different one out of the kept few. A
 * snapshot whose sidecar is missing, has no commit or has no migration count is never taken for a twin. Returns the dumps removed.
 */
export function supersedeSnapshots(
  paths: ZettaPaths,
  file: string,
  commit: string,
  migrations: number | null,
): string[] {
  if (migrations === null || !COMMIT.test(commit)) return [];
  const removed = listSnapshots(paths).filter(
    (entry) =>
      entry.file !== file &&
      entry.migrations === migrations &&
      entry.commit?.toLowerCase() === commit.toLowerCase(),
  );
  for (const entry of removed) {
    rmSync(entry.file, { force: true });
    rmSync(`${entry.file}.json`, { force: true });
  }
  return removed.map((entry) => entry.file);
}

/** Removes all but the newest `keep` snapshots (each dump and its sidecar). Returns the dumps removed, oldest first. */
export function pruneSnapshots(folder: string, keep: number): string[] {
  if (!existsSync(folder)) return [];
  const names = readdirSync(folder)
    .filter((name) => NAME.test(name))
    .sort();
  const removed = names.slice(0, Math.max(0, names.length - keep));
  for (const name of removed) {
    rmSync(join(folder, name), { force: true });
    rmSync(join(folder, `${name}.json`), { force: true });
  }
  return removed.map((name) => join(folder, name));
}

export type SnapshotEntry = {
  name: string;
  file: string;
  /** From the sidecar; `null` when the sidecar is missing or unreadable. */
  createdAt: string | null;
  bytes: number;
  commit: string | null;
  migrations: number | null;
};

/** The snapshots in `.zetta/backups`, newest first. */
export function listSnapshots(paths: ZettaPaths): SnapshotEntry[] {
  const folder = backupsDir(paths);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => NAME.test(name))
    .sort()
    .reverse()
    .map((name) => {
      const file = join(folder, name);
      let side: Record<string, unknown> = {};
      try {
        side = JSON.parse(readFileSync(`${file}.json`, "utf8")) ?? {};
      } catch {
        // No sidecar: the dump is still listed, with nothing known about it.
      }
      const text = (value: unknown) => (typeof value === "string" ? value : null);
      const count = (value: unknown) => (typeof value === "number" ? value : null);
      const commit = text(side.commit);
      return {
        name,
        file,
        createdAt: text(side.createdAt),
        bytes: statSync(file).size,
        commit: commit && COMMIT.test(commit) ? commit : null,
        migrations: count(side.migrations),
      };
    });
}

/** `last` (the newest), or the name of a listed snapshot (with or without `.dump`). A path never matches. */
export function findSnapshot(paths: ZettaPaths, which: string): SnapshotEntry | undefined {
  const all = listSnapshots(paths);
  if (which === "last") return all[0];
  return all.find((entry) => entry.name === which || entry.name === `${which}.dump`);
}

/** `2026-12-09 15:30 UTC` from the sidecar's time, else from the name. */
export function whenLabel(entry: SnapshotEntry): string {
  const at =
    entry.createdAt && !Number.isNaN(Date.parse(entry.createdAt))
      ? new Date(entry.createdAt)
      : null;
  if (at) return `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const m = /postgres-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/.exec(entry.name);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]} UTC` : entry.name;
}

export type RestoreDeps = {
  exec: Exec;
  say: (line: string) => void;
  container?: string;
  pid?: number;
};
export type RestoreResult =
  | { outcome: "done"; commit: string; branch: string }
  | { outcome: "refused"; reason: string }
  | { outcome: "failed"; step: string; reason: string };

/**
 * Puts a snapshot back: stops the app (the database keeps running), loads the dump into a fresh database, then checks out the commit that ran
 * before the update. The installer is NOT run: the person rebuilds with `zetta start --build`. A failure stops the sequence and says which step
 * and what state the install is in. Writes since the snapshot are lost. Never throws.
 */
export async function restoreSnapshot(
  install: LocalInstall,
  which: string,
  deps: RestoreDeps,
): Promise<RestoreResult> {
  const { say } = deps;
  const refuse = (reason: string): RestoreResult => {
    say(reason);
    return { outcome: "refused", reason };
  };
  const entry = findSnapshot(install.paths, which);
  if (!entry)
    return refuse(
      which === "last"
        ? "There are no snapshots to restore. Run: zetta restore"
        : `No snapshot is named ${which}. Run: zetta restore, to see the list.`,
    );
  if (!entry.commit)
    return refuse(
      `${entry.name} has no record of the code it belongs to (its .json is missing or has no commit), so the matching code cannot be checked out. Nothing was changed.`,
    );
  const commit = entry.commit;
  const engine: Engine = {
    exec: deps.exec,
    runtime: install.runtime,
    container: deps.container ?? POSTGRES_CONTAINER,
  };
  const pid = deps.pid ?? process.pid;
  if (!takeLock(install.paths.lock, pid))
    return refuse("An update is running. Wait for it to end, then restore. Nothing was changed.");
  try {
    if ((await databaseUp(engine)) !== "up")
      return refuse(
        `The database container (${engine.container}) is not running, so there is nothing to restore into. Start it with: ${install.runtime} compose up -d postgres. Nothing was changed.`,
      );
    const head = (
      await deps.exec(["git", "-C", install.dir, "rev-parse", "--abbrev-ref", "HEAD"])
    ).out.trim();
    const branch = head && head !== "HEAD" ? head : "main";

    const fail = (step: string, out: string, state: string): RestoreResult => {
      const reason = tail(out);
      say(`The restore stopped while ${step}: ${reason}`);
      say(state);
      return { outcome: "failed", step, reason };
    };
    const stopped = "The server and web containers are stopped.";
    const again = "Run the restore again: zetta restore --last --yes";

    say(`Restoring ${entry.name} (${whenLabel(entry)})`);
    const stop = await deps.exec([install.runtime, "compose", "stop", "server", "web"], {
      cwd: install.dir,
    });
    if (stop.code !== 0)
      return fail(
        "stopping the app",
        stop.out,
        "Some of the server and web containers may be stopped. The database was not changed.",
      );

    const copy = await deps.exec([
      install.runtime,
      "cp",
      entry.file,
      `${engine.container}:${DUMP_IN_CONTAINER}`,
    ]);
    if (copy.code !== 0)
      return fail(
        "copying the snapshot into the database container",
        copy.out,
        `${stopped} The database was not changed. Start them again with: zetta start`,
      );

    const fresh = await psql(
      engine,
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `drop database if exists ${DATABASE} with (force)`,
      "-c",
      `create database ${DATABASE}`,
    );
    if (fresh.code !== 0)
      return fail(
        "recreating the database",
        fresh.out,
        `${stopped} The database may be missing or empty. ${again}`,
      );

    const loaded = await inContainer(
      engine,
      "pg_restore",
      "-U",
      SUPERUSER,
      "--no-owner",
      "-d",
      DATABASE,
      DUMP_IN_CONTAINER,
    );
    if (loaded.code !== 0)
      return fail(
        "loading the snapshot",
        loaded.out,
        `${stopped} The database may be partly restored. ${again}`,
      );

    // pg_restore does not carry the database-level search_path, and the app's bare table names need it (scripts/restore-drill.sh).
    const path = await psql(
      engine,
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `alter database ${DATABASE} set search_path = ${DATABASE}`,
    );
    if (path.code !== 0)
      return fail(
        "setting the search_path",
        path.out,
        `${stopped} The data is loaded, but the database is not ready. ${again}`,
      );

    const clean = await inContainer(engine, "rm", "-f", DUMP_IN_CONTAINER);
    if (clean.code !== 0)
      return fail(
        "removing the copy in the database container",
        clean.out,
        `${stopped} The data is restored; only the copy at ${DUMP_IN_CONTAINER} in ${engine.container} is left.`,
      );

    const checkout = await deps.exec(["git", "-C", install.dir, "checkout", commit]);
    if (checkout.code !== 0)
      return fail(
        "checking out the code",
        checkout.out,
        `${stopped} The data is restored, but the folder is still on the newer code. Run: git -C "${install.dir}" checkout ${commit}, then: zetta start --build`,
      );

    say(
      `The data is back as it was at ${whenLabel(entry)}. The folder is on ${commit.slice(0, 12)}, the code that ran then.`,
    );
    say("Run: zetta start --build");
    say(`To go back to the newest code: git checkout ${branch}, then zetta update`);
    return { outcome: "done", commit, branch };
  } catch (error) {
    say(`The restore stopped: ${(error as Error).message}`);
    return { outcome: "failed", step: "running", reason: (error as Error).message };
  } finally {
    releaseLock(install.paths.lock, pid);
  }
}
