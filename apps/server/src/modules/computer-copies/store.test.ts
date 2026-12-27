import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { uuidv7 } from "@zetta/core/uuid";
import { waitFor } from "@zetta/core/wait-for";
import {
  entrySegments,
  linkStaysInside,
  pack,
  unpack,
  UnsafeEntryError,
  writeRawArchive,
} from "./archive";
import {
  ComputerBusyError,
  ComputerRestoringError,
  activeRuns,
  enterComputer,
  RUN_STALE_MS,
  takeRestoreLock,
} from "./gate";
import {
  createCopyStore,
  profileExclude,
  SHARED_DIR,
  type ComputerTarget,
  type CopyEvent,
  type CopyStore,
  type Series,
} from "./store";

let base: string;
let target: ComputerTarget;
/** A second code bot of the same person: its own profile, the same working folder. */
let other: ComputerTarget;
let open: Set<string>;
let events: CopyEvent[];
let clock: number;
const BIG = 1024 ** 3;

const store = (keep?: number) =>
  createCopyStore({
    root: join(base, "copies"),
    keep,
    now: () => new Date((clock += 60_000)),
    browser: {
      isOpen: (u, p) => open.has(`${u}/${p}`),
      close: async (u, p) => open.delete(`${u}/${p}`),
    },
    onEvent: (e) => {
      events.push(e);
    },
  });

async function saved(s: CopyStore, series: Series, t = target, cap = BIG) {
  const r = await s.save(t, series, "daily", cap);
  if (!("saved" in r)) throw new Error("not saved");
  return r.saved;
}
const archive = (s: CopyStore, series: Series, id: string, t = target) =>
  join(s.dirOf(t, series), `${id}.tar.zst`);
const text = (path: string) => readFile(path, "utf8").catch(() => null);
const file = () => join(target.filesDir!, "repo", "src", "a.txt");
const cookies = (t = target) => join(t.profileDir, "Default", "Cookies");
const change = async () => {
  await writeFile(file(), "second");
  await writeFile(join(target.filesDir!, "new.txt"), "made later");
  await writeFile(cookies(), "cookie-v2");
};
/** One copy of each part of the first bot's computer. */
const both = async (s: CopyStore) => ({
  profile: (await saved(s, "bot")).id,
  files: (await saved(s, "shared")).id,
});
/** Nothing staged or set aside is left beside the live folders. */
const leftovers = async () =>
  [
    ...(await readdir(join(base, "code"))),
    ...(await readdir(join(base, "browser", "profiles", "user-1"))),
  ].filter((n) => n.startsWith("."));

/** A copy as the old layout made it: both parts in one archive, listed in the bot's series. */
async function oldCopy(s: CopyStore, at = "2026-11-30T03:00:00.000Z") {
  const dir = s.dirOf(target);
  await mkdir(dir, { recursive: true });
  const id = uuidv7();
  const r = await pack(
    [
      { name: "files", dir: target.filesDir! },
      { name: "profile", dir: target.profileDir, exclude: profileExclude },
    ],
    join(dir, `${id}.tar.zst`),
    BIG,
  );
  await writeFile(
    join(dir, "manifest.json"),
    JSON.stringify({
      version: 1,
      copies: [
        {
          id,
          at,
          kind: "daily",
          bytes: r.bytes,
          files: "saved",
          profile: "saved",
          skippedLinks: 0,
        },
      ],
      skips: [],
    }),
  );
  return id;
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "zetta-copies-"));
  open = new Set();
  events = [];
  clock = Date.parse("2026-12-01T03:00:00Z");
  target = {
    ownerUserId: "user-1",
    botId: "0193b0a0-0000-7000-8000-000000000001",
    filesDir: join(base, "code", "user-1"),
    profileDir: join(base, "browser", "profiles", "user-1", "b-bot"),
    profileName: "b-bot",
  };
  other = {
    ...target,
    botId: "0193b0a0-0000-7000-8000-000000000002",
    profileDir: join(base, "browser", "profiles", "user-1", "b-other"),
    profileName: "b-other",
  };
  await mkdir(join(target.filesDir!, "repo", "src"), { recursive: true });
  await writeFile(file(), "first");
  await writeFile(join(target.filesDir!, "notes.md"), "n".repeat(300));
  await mkdir(join(target.profileDir, "Default", "Cache"), { recursive: true });
  await writeFile(cookies(), "cookie-v1");
  await writeFile(join(target.profileDir, "Default", "Cache", "blob"), "cache");
  await symlink("host-123", join(target.profileDir, "SingletonLock"));
  await mkdir(join(other.profileDir, "Default"), { recursive: true });
  await writeFile(cookies(other), "other-v1");
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("saving", () => {
  // Windows has no such modes: there the folder of the server's user is what keeps others out.
  test.skipIf(process.platform === "win32")("a copy is private to the server's user", async () => {
    const s = store();
    await s.saveDaily(target, "bot", BIG);
    await s.saveDaily(target, "shared", BIG);
    const [own] = (await s.list(target)).copies;
    expect((await stat(archive(s, "bot", own!.id))).mode & 0o777).toBe(0o600);
    expect((await stat(join(s.dirOf(target, "shared"), "manifest.json"))).mode & 0o777).toBe(0o600);
    expect((await stat(s.dirOf(target, "shared"))).mode & 0o777).toBe(0o700);
  });

  test("the folder is saved once for the person, a profile once per bot", async () => {
    const s = store();
    for (const t of [target, other])
      for (const series of ["bot", "shared"] as const) await s.saveDaily(t, series, BIG);
    const files = (await s.list(target, "shared")).copies;
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ files: "saved", profile: "off", kind: "daily" });
    expect((await s.list(other, "shared")).copies.map((c) => c.id)).toEqual([files[0]!.id]);
    expect(s.dirOf(target, "shared")).toBe(join(base, "copies", "user-1", SHARED_DIR));
    for (const t of [target, other]) {
      const copies = (await s.list(t)).copies;
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatchObject({ files: "off", profile: "saved" });
    }
    const [own] = (await s.list(target)).copies;
    // Caches and the lock of a running browser stay out, and each archive holds its own part only.
    const out = join(base, "out");
    expect([...(await unpack(archive(s, "bot", own!.id), { profile: out }))]).toEqual(["profile"]);
    expect(await text(join(out, "Default", "Cookies"))).toBe("cookie-v1");
    expect(await lstat(join(out, "Default", "Cache")).catch(() => null)).toBeNull();
    expect(await lstat(join(out, "SingletonLock")).catch(() => null)).toBeNull();
    expect([...(await unpack(archive(s, "shared", files[0]!.id), {}))]).toEqual(["files"]);
  });

  test("the eighth save of a series drops its oldest", async () => {
    const s = store();
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) ids.push((await saved(s, "shared")).id);
    const m = await s.list(target, "shared");
    expect(m.copies).toHaveLength(7);
    expect(m.copies.map((c) => c.id)).not.toContain(ids[0]);
    expect(m.copies[0]!.id).toBe(ids[7]!);
    expect(await readdir(s.dirOf(target, "shared"))).not.toContain(`${ids[0]}.tar.zst`);
  });

  test("a copy over the size cap is skipped and recorded, never truncated", async () => {
    await writeFile(
      join(target.filesDir!, "big.bin"),
      crypto.getRandomValues(new Uint8Array(60_000)),
    );
    const s = store();
    const r = await s.save(target, "shared", "daily", 10_000);
    expect("skipped" in r && r.skipped.reason).toBe("over_cap");
    const m = await s.list(target, "shared");
    expect(m.copies).toEqual([]);
    expect(m.skips[0]).toMatchObject({ kind: "daily", reason: "over_cap" });
    expect(
      (await readdir(s.dirOf(target, "shared"))).filter((n) => n.includes(".tar.zst")),
    ).toEqual([]);
    // The cap is each series' own: the profile is still saved.
    await saved(s, "bot", target, 10_000);
  });

  test("the total of a series stays under the cap: older copies go first", async () => {
    await writeFile(
      join(target.filesDir!, "big.bin"),
      crypto.getRandomValues(new Uint8Array(20_000)),
    );
    const s = store();
    for (let i = 0; i < 4; i++) await s.save(target, "shared", "daily", 50_000);
    const m = await s.list(target, "shared");
    expect(m.copies.length).toBeLessThan(4);
    expect(m.copies.reduce((n, c) => n + c.bytes, 0)).toBeLessThanOrEqual(50_000);
  });

  test("a browser that is open is not copied: the daily pass records why", async () => {
    open.add("user-1/b-bot");
    const s = store();
    const r = await s.save(target, "bot", "daily", BIG);
    expect("skipped" in r && r.skipped.reason).toBe("browser_open");
    expect((await s.list(target)).copies).toEqual([]);
    expect(await s.due(target)).toBe(false);
  });

  test("nothing to copy records nothing", async () => {
    const s = store();
    expect(await s.save({ ...target, filesDir: undefined }, "shared", "daily", BIG)).toEqual({
      nothing: "nothing",
    });
    const gone = { ...target, profileDir: join(base, "nowhere") };
    expect(await s.save(gone, "bot", "daily", BIG)).toEqual({ nothing: "nothing" });
    expect((await s.list(target)).copies).toEqual([]);
  });

  test("links that point out of the folder are never kept; links inside are", async () => {
    const outside = join(base, "secret.txt");
    await writeFile(outside, "host secret");
    await symlink(outside, join(target.filesDir!, "abs-link"));
    await symlink("../../secret.txt", join(target.filesDir!, "rel-out"));
    await symlink("repo/src/a.txt", join(target.filesDir!, "inside"));
    const s = store();
    const copy = await saved(s, "shared");
    expect(copy.skippedLinks).toBe(2);
    const out = join(base, "out");
    await unpack(archive(s, "shared", copy.id), { files: out });
    expect(normalize(await readlink(join(out, "inside")))).toBe(normalize("repo/src/a.txt"));
    expect(await lstat(join(out, "abs-link")).catch(() => null)).toBeNull();
    expect(await lstat(join(out, "rel-out")).catch(() => null)).toBeNull();
  });

  test("a folder that is itself a link is not followed", async () => {
    const real = join(base, "elsewhere");
    await mkdir(real);
    await writeFile(join(real, "x"), "x");
    await symlink(real, join(base, "linked"));
    const r = await store().save(
      { ...target, filesDir: join(base, "linked") },
      "shared",
      "daily",
      BIG,
    );
    expect(r).toEqual({ nothing: "nothing" });
  });
});

describe("restoring", () => {
  test("both parts: the current state is saved first in each series, then they go back", async () => {
    const s = store();
    const ids = await both(s);
    await change();
    open.add("user-1/b-bot");
    const record = await (await s.restore(target, ids, BIG)).done;
    expect(record).toMatchObject({
      outcome: "done",
      profile: { copyId: ids.profile },
      files: { copyId: ids.files },
    });
    expect(open.has("user-1/b-bot")).toBe(false);
    expect(await text(file())).toBe("first");
    expect(await text(join(target.filesDir!, "new.txt"))).toBeNull();
    expect(await text(cookies())).toBe("cookie-v1");
    expect(await text(cookies(other))).toBe("other-v1");
    for (const series of ["bot", "shared"] as const)
      expect((await s.list(target, series)).copies.map((c) => c.kind)).toContain("before_restore");
    expect((await s.list(target)).lastRestore).toMatchObject({ outcome: "done" });
    expect(await leftovers()).toEqual([]);
    // The safety copy holds the state from before the restore.
    const safety = (await s.list(target, "shared")).copies.find((c) => c.kind !== "daily")!;
    const out = join(base, "out");
    await unpack(archive(s, "shared", safety.id), { files: out });
    expect(await text(join(out, "new.txt"))).toBe("made later");
  });

  test("the sign-ins only: the files are not touched", async () => {
    const s = store();
    const { profile } = await both(s);
    await change();
    expect((await (await s.restore(target, { profile }, BIG)).done).outcome).toBe("done");
    expect(await text(cookies())).toBe("cookie-v1");
    expect(await text(file())).toBe("second");
    expect(await text(join(target.filesDir!, "new.txt"))).toBe("made later");
    expect((await s.list(target, "shared")).copies).toHaveLength(1);
  });

  test("the files only: no profile is touched and an open browser stays open", async () => {
    const s = store();
    const { files } = await both(s);
    await change();
    open.add("user-1/b-bot");
    expect((await (await s.restore(target, { files }, BIG)).done).outcome).toBe("done");
    expect(open.has("user-1/b-bot")).toBe(true);
    expect(await text(file())).toBe("first");
    expect(await text(cookies())).toBe("cookie-v2");
    expect((await s.list(target)).copies).toHaveLength(1);
  });

  test("an older copy that holds both parts stays listed and restores either part or both", async () => {
    const s = store();
    const id = await oldCopy(s);
    expect((await s.list(target)).copies.map((c) => c.id)).toEqual([id]);
    await change();
    expect((await (await s.restore(target, { profile: id }, BIG)).done).outcome).toBe("done");
    expect([await text(cookies()), await text(file())]).toEqual(["cookie-v1", "second"]);
    await writeFile(cookies(), "cookie-v3");
    expect((await (await s.restore(target, { files: id }, BIG)).done).outcome).toBe("done");
    expect([await text(cookies()), await text(file())]).toEqual(["cookie-v3", "first"]);
    await change();
    expect((await (await s.restore(target, { profile: id, files: id }, BIG)).done).outcome).toBe(
      "done",
    );
    expect([await text(cookies()), await text(file())]).toEqual(["cookie-v1", "first"]);
    expect((await s.list(target)).copies.map((c) => c.id)).toContain(id);
  });

  test("the chosen oldest of seven is kept while the safety copy is saved", async () => {
    const s = store();
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push((await saved(s, "shared")).id);
    const { done } = await s.restore(target, { files: ids[0] }, BIG);
    expect((await done).outcome).toBe("done");
    expect((await s.list(target, "shared")).copies).toHaveLength(7);
  });

  test("when one of two parts cannot be unpacked, neither changes", async () => {
    const s = store();
    const ids = await both(s);
    await change();
    await truncate(archive(s, "shared", ids.files), 40);
    const { done } = await s.restore(target, ids, BIG);
    expect((await done).outcome).toBe("failed");
    expect(await text(file())).toBe("second");
    expect(await text(cookies())).toBe("cookie-v2");
    expect(await leftovers()).toEqual([]);
    expect(events.at(-1)?.type).toBe("restore_failed");
  });

  test("when the current state cannot be saved, nothing changes", async () => {
    const s = store();
    const ids = await both(s);
    await writeFile(file(), "second");
    await writeFile(
      join(target.filesDir!, "big.bin"),
      crypto.getRandomValues(new Uint8Array(60_000)),
    );
    const record = await (await s.restore(target, ids, 20_000)).done;
    expect(record).toMatchObject({ outcome: "failed", reason: "safety_copy_skipped" });
    expect(await text(file())).toBe("second");
  });

  test("an archive with `..` or an absolute path is refused and nothing changes", async () => {
    for (const hostile of [
      [{ name: "files/../../escape.txt", type: "0" as const, data: "x" }],
      [{ name: "/etc/zetta-escape", type: "0" as const, data: "x" }],
      [{ name: "files/evil", type: "2" as const, link: "../../.." }],
      [{ name: "files/abs", type: "2" as const, link: "/etc" }],
      [{ name: "other/x", type: "0" as const, data: "x" }],
    ]) {
      const s = store();
      const copy = await saved(s, "shared");
      await writeRawArchive(archive(s, "shared", copy.id), [
        { name: "files/", type: "5" },
        { name: "files/ok.txt", type: "0", data: "fine" },
        ...hostile,
      ]);
      const into = join(base, "probe");
      await expect(unpack(archive(s, "shared", copy.id), { files: into })).rejects.toBeInstanceOf(
        UnsafeEntryError,
      );
      await rm(into, { recursive: true, force: true });
      const { done } = await s.restore(target, { files: copy.id }, BIG);
      expect(await done).toMatchObject({ outcome: "failed", reason: "unsafe_archive" });
      expect(await text(file())).toBe("first");
      expect(await text(join(base, "escape.txt"))).toBeNull();
    }
  });

  test("two bots cannot restore the shared files at once; their sign-ins they can", async () => {
    const s = store();
    const ids = await both(s);
    const theirs = (await saved(s, "bot", other)).id;
    const running = await s.restore(target, { files: ids.files }, BIG);
    await expect(s.restore(other, { files: ids.files }, BIG)).rejects.toMatchObject({
      reason: "restoring",
    });
    const own = await s.restore(other, { profile: theirs }, BIG);
    expect((await running.done).outcome).toBe("done");
    expect((await own.done).outcome).toBe("done");
  });

  test("a copy is only used for a part it holds", async () => {
    const s = store();
    const ids = await both(s);
    for (const pick of [
      { profile: ids.files },
      { files: ids.profile },
      { profile: "0193b0a0-0000-7000-8000-00000000ffff" },
      {},
    ])
      await expect(s.restore(target, pick, BIG)).rejects.toThrow("NOT_FOUND");
    await expect(
      s.restore({ ...target, filesDir: undefined }, { files: ids.files }, BIG),
    ).rejects.toThrow("NOT_FOUND");
  });

  test("a code run of another bot refuses a files restore, not a restore of the sign-ins", async () => {
    const s = store();
    const ids = await both(s);
    const leave = await enterComputer({
      userId: "user-1",
      botId: other.botId,
      code: true,
      root: join(base, "copies"),
    });
    await expect(s.restore(target, ids, BIG)).rejects.toBeInstanceOf(ComputerBusyError);
    await expect(s.restore(target, { files: ids.files }, BIG)).rejects.toMatchObject({
      reason: "running",
    });
    expect((await (await s.restore(target, { profile: ids.profile }, BIG)).done).outcome).toBe(
      "done",
    );
    await leave();
    expect((await (await s.restore(target, ids, BIG)).done).outcome).toBe("done");
  });
});

describe("runs wait for a restore", () => {
  const root = () => join(base, "copies");
  const enter = (botId: string, code: boolean, userId = "user-1") =>
    enterComputer({ userId, botId, code, root: root(), waitMs: 40, pollMs: 10 });

  test("a run of the bot waits until the lock goes, then counts as active", async () => {
    const release = await takeRestoreLock(root(), "user-1", target.botId, ["profile"]);
    let entered = false;
    const run = enterComputer({
      userId: "user-1",
      botId: target.botId,
      code: false,
      root: root(),
      pollMs: 10,
    }).then((leave) => {
      entered = true;
      return leave;
    });
    await Bun.sleep(50); // fixed wait on purpose: it must not have entered
    expect(entered).toBe(false);
    await release();
    const leave = await run;
    expect(activeRuns("user-1", target.botId, ["profile"])).toBe(1);
    await leave();
    expect(activeRuns("user-1", target.botId, ["profile"])).toBe(0);
  });

  test("a files restore holds every code run of the person, and nothing else", async () => {
    const release = await takeRestoreLock(root(), "user-1", target.botId, ["files"]);
    for (const botId of [target.botId, other.botId])
      await expect(enter(botId, true)).rejects.toBeInstanceOf(ComputerRestoringError);
    await (
      await enter(other.botId, false)
    )();
    // Another person's runs never wait.
    await (
      await enter(target.botId, true, "user-2")
    )();
    await release();
    await (
      await enter(other.botId, true)
    )();
  });

  /** A run in another server process on the same disk: it enters, says so, and leaves when its input ends. */
  function elsewhere(botId: string, code: boolean) {
    const script = `
      const { enterComputer } = await import(${JSON.stringify(join(import.meta.dir, "gate.ts"))});
      const leave = await enterComputer(${JSON.stringify({ userId: "user-1", botId, code, root: root(), pollMs: 20 })});
      console.log("in");
      await Bun.stdin.text();
      await leave();
    `;
    const child = Bun.spawn([process.execPath, "-e", script], {
      cwd: base,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    });
    const entered = child.stdout
      .getReader()
      .read()
      .then((r) => new TextDecoder().decode(r.value));
    return { child, entered };
  }
  const markers = async () =>
    (await readdir(join(root(), "user-1"))).filter((n) => n.startsWith(".run-"));

  test("a run in another process refuses the restore until it ends", async () => {
    const s = store();
    const ids = await both(s);
    const run = elsewhere(other.botId, true);
    expect(await run.entered).toContain("in");
    expect(activeRuns("user-1", other.botId, ["files", "profile"])).toBe(0);
    await expect(s.restore(target, { files: ids.files }, BIG)).rejects.toMatchObject({
      reason: "running",
    });
    run.child.stdin.end();
    await run.child.exited;
    expect(await markers()).toEqual([]);
    expect((await (await s.restore(target, { files: ids.files }, BIG)).done).outcome).toBe("done");
  }, 20_000);
  test("a run in another process waits for a restore taken here", async () => {
    const release = await takeRestoreLock(root(), "user-1", target.botId, ["files"]);
    const run = elsewhere(other.botId, true);
    const first = await Promise.race([run.entered, Bun.sleep(600).then(() => "waiting")]); // fixed wait on purpose
    expect(first).toBe("waiting");
    await release();
    expect(await run.entered).toContain("in");
    run.child.stdin.end();
    await run.child.exited;
  }, 20_000);

  test("the marker of a process that died stops counting", async () => {
    const s = store();
    const ids = await both(s);
    const run = elsewhere(target.botId, false);
    await run.entered;
    run.child.kill(9);
    await run.child.exited;
    await expect(s.restore(target, { profile: ids.profile }, BIG)).rejects.toMatchObject({
      reason: "running",
    });
    const [left] = await markers();
    const old = new Date(Date.now() - RUN_STALE_MS - 1000);
    await utimes(join(root(), "user-1", left!), old, old);
    expect((await (await s.restore(target, { profile: ids.profile }, BIG)).done).outcome).toBe(
      "done",
    );
    expect(await markers()).toEqual([]);
  }, 20_000);

  test("a run writes nothing while the person has no copies, and marks itself once they do", async () => {
    const leave = await enterComputer({
      userId: "user-1",
      botId: target.botId,
      code: true,
      root: root(),
      beatMs: 20,
    });
    expect(await lstat(root()).catch(() => null)).toBeNull();
    await mkdir(join(root(), "user-1"), { recursive: true });
    await waitFor(async () => (await markers()).length === 1); // the heartbeat (20 ms) writes it
    expect(await markers()).toHaveLength(1);
    await leave();
    expect(await markers()).toEqual([]);
  });
});

describe("entry rules", () => {
  test("paths and links", () => {
    expect(entrySegments("files/a/b.txt")).toEqual(["files", "a", "b.txt"]);
    expect(entrySegments("profile/")).toEqual(["profile"]);
    for (const bad of [
      "../x",
      "files/../x",
      "/files/x",
      "C:/x",
      "files//x",
      "files/./x",
      "home/x",
      "",
    ])
      expect(entrySegments(bad)).toBeUndefined();
    expect(linkStaysInside("a/b", "../c")).toBe(true);
    expect(linkStaysInside("a/b", "../../c")).toBe(false);
    expect(linkStaysInside("a", "/etc/passwd")).toBe(false);
    // As Windows writes a link.
    expect(linkStaysInside("a/b", "..\\c")).toBe(true);
    expect(linkStaysInside("a/b", "..\\..\\c")).toBe(false);
    expect(linkStaysInside("a", "\\etc\\passwd")).toBe(false);
  });
});
