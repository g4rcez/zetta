/**
 * Saved copies of the computers of one person's bots, kept on disk. Two kinds of series, each a `manifest.json` that lists its copies and
 * one `<copy id>.tar.zst` per copy (see archive.ts):
 *
 * - `<root>/<person>/<bot>/` (`bot`): that bot's browser profile (`profile`), without its caches and its lock files.
 * - `<root>/<person>/shared-files/` (`shared`): the person's working folder (`files`), which all of their bots with code access share,
 *   saved once for all of them.
 *
 * No database table: the manifest is the list, written whole and renamed into place. Folders are 0700 and files 0600, owned by the
 * server's user, like the live profile. A browser that is open is never copied: a daily copy skips it and says so; a restore closes it
 * first. Copies made when a bot's series held both parts stay in that series and can still be restored, either part or both.
 */
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { uuidv7 } from "@zetta/core/uuid";
import { OverCapError, pack, unpack, type Part, type PartName } from "./archive";
import { ComputerBusyError, restoreLocks, safeId, takeRestoreLock } from "./gate";

export const KEEP = 7;
/** A daily copy is due when the last one (saved or skipped) is older than this. */
export const DAILY_EVERY_MS = 20 * 60 * 60_000;
const SKIPS_KEPT = 10;
export const SHARED_DIR = "shared-files";

/** Where a copy is kept: with one bot (its browser profile) or with the person (the shared working folder). */
export type Series = "bot" | "shared";

export type CopyKind = "daily" | "before_restore";
/** `saved`: in the copy. `absent`: there was no folder (a restore removes the current one). `off` / `browser_open` (older copies): not in
 * this copy, so a restore from it leaves the current folder as it is. */
export type PartState = "saved" | "absent" | "browser_open" | "off";
export type CopyEntry = {
  id: string;
  at: string;
  kind: CopyKind;
  /** Bytes of the compressed archive. */
  bytes: number;
  files: PartState;
  profile: PartState;
  /** Links that pointed out of the bot's folder and were left out. */
  skippedLinks: number;
};
export type SkipReason = "over_cap" | "restoring" | "browser_open" | "failed";
export type SkipEntry = { at: string; kind: CopyKind; reason: SkipReason };
/** The copy each restored part comes from. */
export type RestoreSource = { copyId: string; copyAt: string };
export type RestoreRecord = {
  at: string;
  profile?: RestoreSource;
  files?: RestoreSource;
  outcome: "restoring" | "done" | "failed";
  reason?: "safety_copy_skipped" | "unsafe_archive" | "failed";
};
/** The id of the copy to take each part from; a part left out is not touched. */
export type RestorePick = { profile?: string | undefined; files?: string | undefined };
export type Manifest = {
  version: 1;
  copies: CopyEntry[];
  skips: SkipEntry[];
  lastRestore?: RestoreRecord;
};

/** One bot's computer, as it is on disk. */
export type ComputerTarget = {
  ownerUserId: string;
  botId: string;
  /** The working folder; undefined when the bot has no code access. */
  filesDir: string | undefined;
  profileDir: string;
  profileName: string;
};

export type BrowserPort = {
  isOpen(userId: string, profile: string): boolean;
  close(userId: string, profile: string): Promise<unknown>;
};

export type CopyEvent =
  | { type: "saved"; series: Series; target: ComputerTarget; copy: CopyEntry }
  | { type: "skipped"; series: Series; target: ComputerTarget; skip: SkipEntry }
  | { type: "restored"; target: ComputerTarget; record: RestoreRecord }
  | { type: "restore_failed"; target: ComputerTarget; record: RestoreRecord };

export class CopyNotFoundError extends Error {
  constructor() {
    super("NOT_FOUND");
  }
}

/** Cache folders a browser rebuilds by itself, and the lock files of a running browser: never copied. */
const PROFILE_CACHES = new Set([
  "Cache",
  "Code Cache",
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "GraphiteDawnCache",
  "DawnCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
]);
const PROFILE_LOCKS = new Set(["SingletonLock", "SingletonSocket", "SingletonCookie"]);
export const profileExclude = (rel: string, kind: "dir" | "file") => {
  const name = rel.split("/").at(-1)!;
  return kind === "dir" ? PROFILE_CACHES.has(name) : PROFILE_LOCKS.has(rel);
};

/** Whether a restore of `part` can use this copy. */
export const holds = (c: CopyEntry, part: PartName) => c[part] === "saved" || c[part] === "absent";
const seriesOf = (part: PartName): Series => (part === "files" ? "shared" : "bot");

const empty = (): Manifest => ({ version: 1, copies: [], skips: [] });
const exists = (p: string) =>
  lstat(p).then(
    (s) => s.isDirectory(),
    () => false,
  );

export function createCopyStore(o: {
  root: string;
  browser: BrowserPort;
  keep?: number;
  now?: () => Date;
  onEvent?: (e: CopyEvent) => Promise<unknown> | unknown;
}) {
  const keep = o.keep ?? KEEP;
  const now = o.now ?? (() => new Date());
  type Owner = { ownerUserId: string; botId: string };
  const dirOf = (t: Owner, series: Series = "bot") =>
    join(o.root, safeId(t.ownerUserId), series === "shared" ? SHARED_DIR : safeId(t.botId));
  const archiveOf = (t: Owner, series: Series, id: string) =>
    join(dirOf(t, series), `${safeId(id)}.tar.zst`);
  const emit = async (e: CopyEvent) => {
    try {
      await o.onEvent?.(e);
    } catch {
      /* the trail must not break the copy */
    }
  };

  /** One at a time per key in this process: a save or restore of a series, or a write of its manifest. */
  const chains = new Map<string, Promise<unknown>>();
  const serial = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const next = (chains.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
    chains.set(key, next);
    void next
      .finally(() => {
        if (chains.get(key) === next) chains.delete(key);
      })
      .catch(() => {});
    return next;
  };

  async function read(t: Owner, series: Series = "bot"): Promise<Manifest> {
    const text = await readFile(join(dirOf(t, series), "manifest.json"), "utf8").catch(
      () => undefined,
    );
    if (!text) return empty();
    try {
      const m = JSON.parse(text) as Manifest;
      return m?.version === 1 && Array.isArray(m.copies) ? { ...empty(), ...m } : empty();
    } catch {
      return empty();
    }
  }
  /** Reads, changes and writes one manifest with nothing else writing it in between. */
  const update = (t: Owner, series: Series, change: (m: Manifest) => unknown) =>
    serial(`manifest:${dirOf(t, series)}`, async () => {
      const m = await read(t, series);
      await change(m);
      const dir = dirOf(t, series);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = join(dir, `manifest.json.${uuidv7().slice(-8)}`);
      await writeFile(tmp, JSON.stringify(m, null, 2), { mode: 0o600 });
      await rename(tmp, join(dir, "manifest.json"));
    });
  /** The newest first after a change; the oldest go when there are more than `keep` or they pass `cap` (the newest always stays). */
  async function prune(
    t: Owner,
    series: Series,
    m: Manifest,
    cap: number,
    protect: ReadonlySet<string>,
  ) {
    m.copies.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
    const total = () => m.copies.reduce((n, c) => n + c.bytes, 0);
    while (m.copies.length > keep || (m.copies.length > 1 && total() > cap)) {
      // The oldest that is neither the newest nor a copy a restore is about to put back.
      const at = m.copies.findLastIndex((c, i) => i > 0 && !protect.has(c.id));
      if (at < 0) break;
      const [gone] = m.copies.splice(at, 1);
      await rm(archiveOf(t, series, gone!.id), { force: true });
    }
  }
  async function skip(t: ComputerTarget, series: Series, kind: CopyKind, reason: SkipReason) {
    const s: SkipEntry = { at: now().toISOString(), kind, reason };
    await update(t, series, (m) => {
      m.skips = [s, ...m.skips].slice(0, SKIPS_KEPT);
    });
    await emit({ type: "skipped", series, target: t, skip: s });
    return s;
  }

  /** `nothing`: there is nothing to copy (no code access, or a daily pass that found no folder), so nothing is recorded. */
  type Saved = { saved: CopyEntry } | { skipped: SkipEntry } | { nothing: "nothing" };
  async function saveNow(
    t: ComputerTarget,
    series: Series,
    kind: CopyKind,
    cap: number,
    protect: ReadonlySet<string> = new Set(),
  ): Promise<Saved> {
    const part: PartName = series === "shared" ? "files" : "profile";
    const live = part === "files" ? t.filesDir : t.profileDir;
    if (!live) return { nothing: "nothing" };
    if (
      kind === "daily" &&
      (await restoreLocks(o.root, t.ownerUserId)).some(
        (l) => l.part === part && (part === "files" || l.botId === t.botId),
      )
    )
      return { skipped: await skip(t, series, kind, "restoring") };
    if (part === "profile" && o.browser.isOpen(t.ownerUserId, t.profileName))
      return { skipped: await skip(t, series, kind, "browser_open") };
    const state: PartState = (await exists(live)) ? "saved" : "absent";
    // Before a restore, "there was no folder" is a state worth keeping: restoring it undoes the restore.
    if (state === "absent" && kind === "daily") return { nothing: "nothing" };
    const parts: Part[] =
      state === "saved"
        ? [{ name: part, dir: live, ...(part === "profile" ? { exclude: profileExclude } : {}) }]
        : [];
    await mkdir(dirOf(t, series), { recursive: true, mode: 0o700 });
    const id = uuidv7();
    const partial = `${archiveOf(t, series, id)}.partial`;
    let result;
    try {
      result = await pack(parts, partial, cap);
    } catch (e) {
      const reason = e instanceof OverCapError ? "over_cap" : "failed";
      return { skipped: await skip(t, series, kind, reason) };
    }
    await rename(partial, archiveOf(t, series, id));
    const copy: CopyEntry = {
      id,
      at: now().toISOString(),
      kind,
      bytes: result.bytes,
      files: part === "files" ? state : "off",
      profile: part === "profile" ? state : "off",
      skippedLinks: result.skippedLinks,
    };
    await update(t, series, async (m) => {
      m.copies.push(copy);
      await prune(t, series, m, cap, protect);
    });
    await emit({ type: "saved", series, target: t, copy });
    return { saved: copy };
  }

  /** Nothing saved or skipped by the daily pass for `DAILY_EVERY_MS`. */
  async function due(t: Owner, series: Series = "bot") {
    const m = await read(t, series);
    const at = [
      ...m.copies.filter((c) => c.kind === "daily").map((c) => c.at),
      ...m.skips.filter((s) => s.kind === "daily").map((s) => s.at),
    ]
      .toSorted()
      .at(-1);
    return !at || +now() - Date.parse(at) >= DAILY_EVERY_MS;
  }

  /** One part to put back, and the series its copy is kept in (an older copy of the shared folder is in a bot's series). */
  type Source = { part: PartName; copy: CopyEntry; kept: Series };

  /** Puts the folders of the chosen copies in place of the live ones; on any failure the live ones are back as they were. */
  async function swapIn(t: ComputerTarget, sources: Source[]) {
    const tag = uuidv7().slice(-12);
    const plan: (Source & { live: string; staged: string; old: string })[] = [];
    for (const source of sources) {
      const live = source.part === "files" ? t.filesDir! : t.profileDir;
      const parent = dirname(live);
      plan.push({
        ...source,
        live,
        staged: join(parent, `.${basename(live)}.restore-${tag}`),
        old: join(parent, `.${basename(live)}.old-${tag}`),
      });
    }
    const swapped: typeof plan = [];
    try {
      for (const p of plan) {
        await mkdir(dirname(p.live), { recursive: true, mode: 0o700 });
        await unpack(archiveOf(t, p.kept, p.copy.id), { [p.part]: p.staged });
      }
      for (const p of plan) {
        if (await exists(p.live)) await rename(p.live, p.old);
        swapped.push(p);
        if (await exists(p.staged)) await rename(p.staged, p.live);
      }
    } catch (e) {
      for (const p of swapped.toReversed()) {
        await rm(p.live, { recursive: true, force: true }).catch(() => {});
        if (await exists(p.old)) await rename(p.old, p.live).catch(() => {});
      }
      throw e;
    } finally {
      for (const p of plan) await rm(p.staged, { recursive: true, force: true }).catch(() => {});
    }
    for (const p of plan) await rm(p.old, { recursive: true, force: true }).catch(() => {});
  }

  /** The chosen copies, when each is there and holds the part it was chosen for. */
  async function sourcesOf(t: ComputerTarget, pick: RestorePick): Promise<Source[]> {
    const own = await read(t, "bot");
    const shared = await read(t, "shared");
    const sources: Source[] = [];
    for (const part of ["profile", "files"] as const) {
      const id = pick[part];
      if (!id) continue;
      if (part === "files" && !t.filesDir) throw new CopyNotFoundError();
      const find = (m: Manifest) => m.copies.find((c) => c.id === id && holds(c, part));
      const inShared = part === "files" ? find(shared) : undefined;
      const copy = inShared ?? find(own);
      if (!copy) throw new CopyNotFoundError();
      sources.push({ part, copy, kept: inShared ? "shared" : "bot" });
    }
    if (!sources.length) throw new CopyNotFoundError();
    return sources;
  }

  return {
    dirOf,
    list: read,
    due,
    save: (t: ComputerTarget, series: Series, kind: CopyKind, cap: number) =>
      serial(dirOf(t, series), () => saveNow(t, series, kind, cap)),
    /** The daily copy of a series, when it is due. Asked inside the chain, so two passes never both save. */
    saveDaily: (t: ComputerTarget, series: Series, cap: number) =>
      serial(dirOf(t, series), async () =>
        (await due(t, series)) ? saveNow(t, series, "daily", cap) : undefined,
      ),
    /**
     * Starts putting the picked parts back. Checks and takes the locks now (throws `CopyNotFoundError` or `ComputerBusyError`), then
     * works in the background: closes the browser (for the profile), saves the current state of each part, unpacks to a folder beside
     * each live one and swaps them in. Either every picked part is put back or none is.
     */
    async restore(t: ComputerTarget, pick: RestorePick, cap: number) {
      const sources = await sourcesOf(t, pick);
      const parts = sources.map((s) => s.part);
      const release = await takeRestoreLock(o.root, t.ownerUserId, t.botId, parts);
      const record: RestoreRecord = { at: now().toISOString(), outcome: "restoring" };
      for (const s of sources) record[s.part] = { copyId: s.copy.id, copyAt: s.copy.at };
      const note = (r: RestoreRecord) =>
        update(t, "bot", (m) => {
          m.lastRestore = r;
        });
      try {
        await note(record);
      } catch (e) {
        await release();
        throw e;
      }
      const work = async (): Promise<RestoreRecord> => {
        let final: RestoreRecord;
        try {
          if (parts.includes("profile") && o.browser.isOpen(t.ownerUserId, t.profileName))
            await o.browser.close(t.ownerUserId, t.profileName);
          const chosen = new Set(sources.map((s) => s.copy.id));
          let safe = true;
          for (const part of parts) {
            const r = await saveNow(t, seriesOf(part), "before_restore", cap, chosen);
            if (!("saved" in r)) {
              safe = false;
              break;
            }
          }
          if (!safe) final = { ...record, outcome: "failed", reason: "safety_copy_skipped" };
          else {
            try {
              // A chosen copy is kept while the safety copies are saved; unpacking only fails if it went some other way.
              await swapIn(t, sources);
              final = { ...record, outcome: "done" };
            } catch (e) {
              const unsafe = (e as Error).message === "UNSAFE_ENTRY";
              final = {
                ...record,
                outcome: "failed",
                reason: unsafe ? "unsafe_archive" : "failed",
              };
            }
          }
        } catch {
          final = { ...record, outcome: "failed", reason: "failed" };
        }
        await note(final).catch(() => {});
        await release();
        await emit({
          type: final.outcome === "done" ? "restored" : "restore_failed",
          target: t,
          record: final,
        });
        return final;
      };
      // Holds the chains of the series it reads and writes, always the bot's first.
      const done = serial(dirOf(t), () =>
        parts.includes("files") ? serial(dirOf(t, "shared"), work) : work(),
      );
      return { sources, done };
    },
  };
}
export type CopyStore = ReturnType<typeof createCopyStore>;
export { ComputerBusyError };
