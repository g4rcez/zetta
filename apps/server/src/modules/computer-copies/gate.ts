/**
 * Runs and restores of a bot's computer never overlap. A restore writes lock files in the person's copies folder: one for a bot's browser
 * profile, one for the working folder that all of the person's code bots share. A run that a lock concerns waits for it to go. A run also
 * counts itself twice: in this process's memory, and in a marker file it keeps fresh in the same folder, which is how a restore in
 * another server process sees it. A restore takes its lock first and then looks for runs; a run counts itself first and then looks for a
 * lock, so one of the two always sees the other.
 */
import { mkdir, open, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { uuidv7 } from "@zetta/core/uuid";
import { dataDir } from "@zetta/core/zetta-home";
import type { PartName } from "./archive";

/** Where saved copies live: `<data>/computer-copies/<person>/<bot>/`. Inside the server's data root, never served over HTTP. */
export const copiesRoot = () => dataDir("computer-copies");

export const safeId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_");
const LOCK_PREFIX = ".restoring-";
/** A lock older than this is left by a server that stopped mid-restore: it no longer holds anybody back. */
export const LOCK_STALE_MS = 6 * 60 * 60_000;
const RUN_PREFIX = ".run-";
/** How often a run refreshes its marker file, and after how long without that the marker is left by a process that died. */
export const RUN_BEAT_MS = 10_000;
export const RUN_STALE_MS = 90_000;

type Lock = { botId: string; part: PartName; at: number };
type Marker = { botId: string; code: "yes" | "no" };

const active = new Map<string, number>();
const botKey = (userId: string, botId: string) => `${userId}\0${botId}`;
const codeKey = (userId: string) => `${userId}\0code`;
const bump = (key: string, by: number) => {
  const n = (active.get(key) ?? 0) + by;
  if (n > 0) active.set(key, n);
  else active.delete(key);
};

/** Runs of this process on the parts of a computer a restore would replace. */
export function activeRuns(userId: string, botId: string, parts: readonly PartName[]): number {
  return (
    (parts.includes("profile") ? (active.get(botKey(userId, botId)) ?? 0) : 0) +
    (parts.includes("files") ? (active.get(codeKey(userId)) ?? 0) : 0)
  );
}

const names = (dir: string, prefix: string) =>
  readdir(dir).then(
    (all) => all.filter((n) => n.startsWith(prefix)),
    () => [] as string[],
  );
const json = <T>(path: string) =>
  readFile(path, "utf8")
    .then((t) => JSON.parse(t) as T)
    .catch(() => undefined);
const age = (path: string, now: number) =>
  stat(path).then(
    (s) => now - s.mtimeMs,
    () => Infinity,
  );

/** Runs of any process on this disk that a restore of `parts` would disturb. Markers of dead processes are removed on the way. */
async function markedRuns(
  dir: string,
  botId: string,
  parts: readonly PartName[],
): Promise<boolean> {
  const now = Date.now();
  for (const name of await names(dir, RUN_PREFIX)) {
    const path = join(dir, name);
    if ((await age(path, now)) >= RUN_STALE_MS) {
      await rm(path, { force: true }).catch(() => {});
      continue;
    }
    // One that cannot be read yet is still being written: its run looks for the lock after, and sees it.
    const m = await json<Marker>(path);
    if (!m) continue;
    if (parts.includes("profile") && m.botId === botId) return true;
    if (parts.includes("files") && m.code === "yes") return true;
  }
  return false;
}

/**
 * Keeps a marker of one run in the person's copies folder, and returns what removes it. Without that folder there are no copies, so
 * nothing can be restored and nothing is written; the beat writes the marker once the folder is there.
 */
async function markRun(dir: string, marker: Marker, beatMs: number): Promise<() => Promise<void>> {
  const path = join(dir, `${RUN_PREFIX}${uuidv7()}`);
  const beat = async () => {
    const now = new Date();
    try {
      await utimes(path, now, now);
    } catch {
      // Not written yet (no folder then), or taken as left behind after this process slept.
      await writeFile(path, JSON.stringify(marker), { mode: 0o600 }).catch(() => {});
    }
  };
  let beating = beat();
  await beating;
  const timer = setInterval(() => {
    beating = beat();
  }, beatMs);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await beating;
    await rm(path, { force: true }).catch(() => {});
  };
}

/** The person's restores in progress (stale locks are left out). */
export async function restoreLocks(
  root: string,
  userId: string,
  now = Date.now(),
): Promise<Lock[]> {
  const dir = join(root, safeId(userId));
  const locks: Lock[] = [];
  for (const name of await names(dir, LOCK_PREFIX)) {
    const lock = await json<Lock>(join(dir, name));
    if (lock && now - lock.at < LOCK_STALE_MS) locks.push(lock);
  }
  return locks;
}

/** A restore of the shared folder holds every code run of the person; a restore of a browser profile holds that bot's runs. */
const blocks = (locks: Lock[], botId: string | undefined, code: boolean) =>
  locks.some((l) => (l.part === "files" ? code : l.botId === botId));

export class ComputerRestoringError extends Error {
  constructor() {
    super(
      "This bot's computer is being put back from a saved copy. Nothing ran; try again in a few minutes, when the restore is done.",
    );
  }
}

/**
 * Called before a bot's run starts. Waits while a restore of what it uses is in progress (up to `waitMs`, then throws
 * `ComputerRestoringError`), and returns the function that ends the run's count.
 */
export async function enterComputer(o: {
  userId: string | undefined;
  botId: string | undefined;
  code: boolean;
  signal?: AbortSignal | undefined;
  root?: string;
  waitMs?: number;
  pollMs?: number;
  beatMs?: number;
}): Promise<() => Promise<void>> {
  const { userId, botId } = o;
  if (!userId || (!botId && !o.code)) return async () => {};
  const root = o.root ?? copiesRoot();
  const dir = join(root, safeId(userId));
  const keys = [...(botId ? [botKey(userId, botId)] : []), ...(o.code ? [codeKey(userId)] : [])];
  const marker: Marker = { botId: botId ?? "", code: o.code ? "yes" : "no" };
  const held = async () => blocks(await restoreLocks(root, userId), botId, o.code);
  const deadline = Date.now() + (o.waitMs ?? 30 * 60_000);
  for (;;) {
    if (!(await held())) {
      for (const k of keys) bump(k, 1);
      const unmark = await markRun(dir, marker, o.beatMs ?? RUN_BEAT_MS);
      let left = false;
      const leave = async () => {
        if (left) return;
        left = true;
        for (const k of keys) bump(k, -1);
        await unmark();
      };
      if (!(await held())) return leave;
      await leave();
    }
    if (o.signal?.aborted || Date.now() >= deadline) throw new ComputerRestoringError();
    await new Promise((r) => setTimeout(r, o.pollMs ?? 1000));
  }
}

export class ComputerBusyError extends Error {
  constructor(public readonly reason: "restoring" | "running") {
    super(reason === "restoring" ? "RESTORING" : "RUNNING");
  }
}

/** Creates a lock file, unless a live one is there. A stale one is replaced. */
async function createLock(path: string, lock: Lock): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const fh = await open(path, "wx", 0o600).catch(() => undefined);
    if (fh) {
      await fh.writeFile(JSON.stringify(lock));
      await fh.close();
      return true;
    }
    const held = await json<Lock>(path);
    // One that cannot be read yet was made a moment ago.
    const old = held ? Date.now() - held.at : await age(path, Date.now());
    if (old < LOCK_STALE_MS) return false;
    await rm(path, { force: true });
  }
  return false;
}

/**
 * Takes the restore locks of the parts of one bot's computer, or throws `ComputerBusyError` when a restore already holds one or a run
 * that uses one is active. Returns the function that lets them go.
 */
export async function takeRestoreLock(
  root: string,
  userId: string,
  botId: string,
  parts: readonly PartName[],
): Promise<() => Promise<void>> {
  const dir = join(root, safeId(userId));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const taken: string[] = [];
  const release = async () => {
    for (const path of taken) await rm(path, { force: true });
  };
  for (const part of parts) {
    const path = join(dir, `${LOCK_PREFIX}${part === "files" ? "shared-files" : safeId(botId)}`);
    if (!(await createLock(path, { botId, part, at: Date.now() }))) {
      await release();
      throw new ComputerBusyError("restoring");
    }
    taken.push(path);
  }
  if (activeRuns(userId, botId, parts) > 0 || (await markedRuns(dir, botId, parts))) {
    await release();
    throw new ComputerBusyError("running");
  }
  return release;
}
