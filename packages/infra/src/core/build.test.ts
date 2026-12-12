import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BUILD_STEP_TIMEOUT_MS,
  compileCommand,
  compileTarget,
  originRef,
  releaseEnv,
  runCommand,
  uncommittedFiles,
} from "./build";
import { UpdateRefused } from "./errors";

test("the program is built for the server's system, not for this computer's", () => {
  expect(compileTarget("x86_64\n")).toBe("bun-linux-x64");
  expect(compileTarget("aarch64")).toBe("bun-linux-arm64");
  expect(() => compileTarget("riscv64")).toThrow("x86_64 or aarch64");
});

describe("a build step that runs too long", () => {
  test("is stopped, and the refusal names the command and says it timed out", async () => {
    const started = Date.now();
    const error = await runCommand(["sleep", "30"], process.cwd(), undefined, 40).catch((e) => e);
    expect(error).toBeInstanceOf(UpdateRefused);
    expect((error as UpdateRefused).code).toBe("BUILD_TIMEOUT");
    expect((error as UpdateRefused).message).toContain("sleep 30");
    expect((error as UpdateRefused).message).toContain("was stopped");
    // It did not wait for the command.
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("a command that ends in time just ends", async () => {
    await runCommand(["true"], process.cwd(), undefined, 5000);
    const error = await runCommand(["false"], process.cwd(), undefined, 5000).catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(UpdateRefused);
    expect((error as Error).message).toBe("Failed: false");
  });

  test("a failure carries the last 15 lines the command printed, both streams", async () => {
    const script =
      'for i in $(seq 1 18); do echo "out $i"; done; echo "lockfile had changes, but lockfile is frozen" >&2; exit 1';
    const error = await runCommand(["sh", "-c", script], process.cwd(), undefined, 5000).catch(
      (e) => e,
    );
    const lines = (error as Error).message.split("\n");
    expect(lines[0]).toBe(`Failed: sh -c ${script}`);
    expect(lines.slice(1)).toHaveLength(15);
    expect(lines.at(-1)).toBe("lockfile had changes, but lockfile is frozen");
    expect(lines).not.toContain("out 1");
  });

  test("the limit is 45 minutes", () => {
    expect(BUILD_STEP_TIMEOUT_MS).toBe(45 * 60_000);
  });
});

test("a program is compiled by running its script with bun, never through `bun run`, whose PATH can hold a stale link to zetta", () => {
  expect(compileCommand("/opt/bun/bin/bun", ["--slim", "--outfile", "/b/zetta-server"])).toEqual([
    "/opt/bun/bin/bun",
    "scripts/compile.ts",
    "--slim",
    "--outfile",
    "/b/zetta-server",
  ]);
});

describe("release.env", () => {
  const commit = { id: "0123456789abcdef0123456789abcdef01234567", date: "2026-02-01T10:00:00Z" };

  test.each([
    [{ source: "github", ref: "main" }, "github", "main"],
    [{ source: "clone", ref: "HEAD" }, "clone", "HEAD"],
    [{ source: "other", ref: "release/v1.2-rc.1" }, "other", "release/v1.2-rc.1"],
  ] as const)("says where the code came from: %j", (origin, source, ref) => {
    expect(releaseEnv(commit, origin)).toBe(
      `ZETTA_BUILD_COMMIT=0123456\nZETTA_BUILD_DATE=2026-02-01T10:00:00Z\nZETTA_INSTALL_KIND=vps\nZETTA_BUILD_SOURCE=${source}\nZETTA_BUILD_REF=${ref}\n`,
    );
  });

  test("a ref with odd characters, or none, is written as unknown, so the file stays one value to a line", () => {
    for (const odd of ["", "a b", "x\nZETTA_INSTALL_KIND=compose", "$(reboot)", "a".repeat(101)])
      expect(originRef(odd)).toBe("unknown");
    expect(releaseEnv(commit, { source: "other", ref: "x\ny" }).split("\n")).toEqual([
      "ZETTA_BUILD_COMMIT=0123456",
      "ZETTA_BUILD_DATE=2026-02-01T10:00:00Z",
      "ZETTA_INSTALL_KIND=vps",
      "ZETTA_BUILD_SOURCE=other",
      "ZETTA_BUILD_REF=unknown",
      "",
    ]);
  });
});

describe("work that is not committed", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });
  function clone() {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "zetta-build-test-")));
    folders.push(folder);
    const git = (...args: string[]) => {
      const done = Bun.spawnSync(
        ["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args],
        { cwd: folder },
      );
      if (done.exitCode !== 0) throw new Error(done.stderr.toString());
    };
    git("init", "--quiet", "--initial-branch=main");
    writeFileSync(join(folder, "a.txt"), "one\n");
    writeFileSync(join(folder, "b.txt"), "one\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "one");
    return { folder, git };
  }

  test("a clean clone has none, and a file git does not know about does not count", async () => {
    const { folder } = clone();
    expect(await uncommittedFiles(folder)).toEqual([]);
    writeFileSync(join(folder, "new.txt"), "untracked\n");
    expect(await uncommittedFiles(folder)).toEqual([]);
  });

  test("a modified, a staged and a deleted tracked file are listed, the first one with its name whole", async () => {
    const { folder, git } = clone();
    writeFileSync(join(folder, "a.txt"), "two\n");
    writeFileSync(join(folder, "c.txt"), "new\n");
    git("add", "c.txt");
    rmSync(join(folder, "b.txt"));
    expect((await uncommittedFiles(folder)).toSorted()).toEqual(["a.txt", "b.txt", "c.txt"]);
  });
});
