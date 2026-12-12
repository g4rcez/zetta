import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { remoteCommit } from "../core/source";
import type { Running } from "./commands";
import { previewUpdate, removeStaleBuildFolders, updateServer } from "./server";

test("an update on a machine that bootstrap did not prepare fails with the reason in words, and runs no step", async () => {
  const said: string[] = [];
  const steps: string[] = [];
  const result = await updateServer({
    say: (line) => said.push(line),
    environmentFile: join(tmpdir(), "zetta-no-such-environment.json"),
    onStep: (event) => steps.push(event.name),
  });
  expect(result.outcome).toBe("failed");
  expect(result.reason?.code).toBe("UNKNOWN");
  expect(result.reason?.text).toContain("not a server that bootstrap prepared");
  expect(said.join("\n")).toContain("error:");
  expect(steps).toEqual([]);
});

describe("previewUpdate", () => {
  const OLD = "2026-01-01T00:00:00Z";
  const NEW = "2026-02-01T00:00:00Z";
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });
  const scratch = () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "zetta-preview-server-")));
    folders.push(folder);
    return folder;
  };

  /** A repository whose main has an old and a newer commit, with the dates a test needs. */
  function repository() {
    const folder = scratch();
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
    git(OLD, "commit", "--quiet", "-m", "one");
    const old = git("", "rev-parse", "HEAD");
    writeFileSync(join(folder, "file.txt"), "two\n");
    git(NEW, "commit", "--quiet", "-am", "two");
    return { url: `file://${folder}`, old, newest: git("", "rev-parse", "HEAD") };
  }
  const runs =
    (commit: string, date: string | undefined): (() => Promise<Running>) =>
    async () => ({
      id: `20260101T000000Z-${commit.slice(0, 12)}`,
      commit: commit.slice(0, 12),
      date,
      source: "clone",
      ref: "HEAD",
    });
  /** The commit reader the preview uses, counted, so a test can tell whether anything was fetched. */
  const counted = () => {
    const calls: string[] = [];
    const commit: typeof remoteCommit = (url, ref, options) => {
      calls.push(ref);
      return remoteCommit(url, ref, options);
    };
    return { calls, commit };
  };

  test("is nothing when the repository cannot be reached, and never throws", async () => {
    const { calls, commit } = counted();
    const root = scratch();
    const preview = await previewUpdate(
      { say: () => {}, workRoot: root },
      {
        url: `file://${join(root, "no-such-repository")}`,
        running: runs("a".repeat(40), NEW),
        commit,
      },
    );
    expect(preview).toBeNull();
    expect(calls).toEqual([]);
    // Not a server that bootstrap prepared and no release given: still nothing, not a throw.
    expect(
      await previewUpdate({ say: () => {}, environmentFile: join(root, "none.json") }),
    ).toBeNull();
    // The address is not one git is allowed to read.
    expect(
      await previewUpdate(
        { say: () => {}, workRoot: root },
        { url: "-oX", running: runs("a".repeat(40), NEW) },
      ),
    ).toBeNull();
  });

  test("says nothing to do when the newest commit is the running one, and fetches nothing to know it", async () => {
    const { url, newest } = repository();
    const { calls, commit } = counted();
    const root = scratch();
    const preview = await previewUpdate(
      { say: () => {}, workRoot: root },
      { url, running: runs(newest, NEW), commit },
    );
    expect(preview).toMatchObject({
      action: "none",
      code: "UP_TO_DATE",
      running: { commit: newest.slice(0, 12), date: NEW, source: "clone" },
      remote: { commit: newest },
    });
    expect(calls).toEqual([]);
    expect(readdirSync(root)).toEqual([]);
  });

  test("refuses when the newest commit is older than the running one, with both dates", async () => {
    const { url, newest } = repository();
    const { calls, commit } = counted();
    const root = scratch();
    const preview = await previewUpdate(
      { say: () => {}, workRoot: root },
      // A server deployed from a clone that is ahead of GitHub: its commit is newer than the head of main.
      { url, ref: "main", running: runs("f".repeat(40), "2026-03-01T00:00:00Z"), commit },
    );
    expect(preview).toMatchObject({
      action: "refuse",
      code: "NEVER_BACK",
      running: { date: "2026-03-01T00:00:00Z" },
      remote: { commit: newest, date: NEW },
    });
    expect(calls).toEqual(["main"]);
    expect(readdirSync(root)).toEqual([]);
  });

  test("says an update would install when the newest commit is newer, or nothing runs yet", async () => {
    const { url, old, newest } = repository();
    const root = scratch();
    const behind = await previewUpdate(
      { say: () => {}, workRoot: root },
      { url, running: runs(old, OLD) },
    );
    expect(behind).toMatchObject({
      action: "install",
      code: null,
      remote: { commit: newest, date: NEW },
    });
    const first = await previewUpdate(
      { say: () => {}, workRoot: root },
      { url, running: async () => undefined },
    );
    expect(first).toMatchObject({ action: "install", running: null });
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("build folders a killed update left", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });
  const scratch = () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "zetta-stale-")));
    folders.push(folder);
    return folder;
  };
  const NOW = Date.parse("2026-12-12T12:00:00Z");
  const folderAged = (root: string, name: string, minutes: number) => {
    const path = join(root, name);
    mkdirSync(path);
    writeFileSync(join(path, "file"), "x");
    const at = new Date(NOW - minutes * 60_000);
    utimesSync(path, at, at);
    return path;
  };

  test("old release and source folders go; young ones and other names stay", () => {
    const root = scratch();
    folderAged(root, "zetta-release-old", 30);
    folderAged(root, "zetta-source-old", 11);
    folderAged(root, "zetta-release-young", 2);
    folderAged(root, "zetta-source-young", 9);
    folderAged(root, "other-old", 90);
    expect(removeStaleBuildFolders(root, NOW)).toBe(2);
    expect(readdirSync(root).sort()).toEqual([
      "other-old",
      "zetta-release-young",
      "zetta-source-young",
    ]);
  });

  test("a link is removed as a link and its target outside the work folder is kept", () => {
    const root = scratch();
    const outside = scratch();
    writeFileSync(join(outside, "precious"), "keep");
    const link = join(root, "zetta-release-link");
    symlinkSync(outside, link);
    // utimes would follow the link; `touch -h` ages the link itself.
    Bun.spawnSync(["touch", "-h", "-t", "202001010000", link]);
    expect(removeStaleBuildFolders(root)).toBe(1);
    expect(existsSync(link)).toBe(false);
    expect(existsSync(join(outside, "precious"))).toBe(true);
  });

  test("a work folder that does not exist is fine", () => {
    expect(removeStaleBuildFolders(join(scratch(), "missing"), NOW)).toBe(0);
  });
});
