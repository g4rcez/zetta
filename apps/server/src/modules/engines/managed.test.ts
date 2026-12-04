import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ENGINE_VERSIONS } from "@zetta/core/engine-install";

import {
  configureEngineInstall,
  enginePlatform,
  installEngine,
  installState,
  managedEnv,
  managedExe,
  manualCommand,
  resetEngineInstall,
  resolveEngineExe,
} from "./managed";

const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const PROGRAM = "#!/bin/sh\necho 2.1.0\n";

let binDir: string;
let asked: string[];
let ran: string[][];

/** Answers the vendor addresses from a table; anything else is a 404. */
const serve = (files: Record<string, string | Uint8Array>) => async (url: string) => {
  asked.push(url);
  const hit = Object.entries(files).find(([suffix]) => url.endsWith(suffix));
  return hit ? new Response(hit[1] as string) : new Response("no", { status: 404 });
};

const claudeFiles = (checksum = sha(PROGRAM), packed = true) => ({
  "manifest.json": JSON.stringify({ platforms: { "linux-x64": { checksum } } }),
  ...(packed ? { "linux-x64/claude.zst": zstdCompressSync(PROGRAM) } : {}),
  "linux-x64/claude": PROGRAM,
});

beforeEach(async () => {
  binDir = await mkdtemp(join(tmpdir(), "zetta-engines-"));
  asked = [];
  ran = [];
  configureEngineInstall({
    binDir: () => binDir,
    platform: "linux",
    arch: "x64",
    musl: () => false,
    which: () => null,
    exec: async (argv) => {
      ran.push(argv);
      if (argv[0] === "tar" && argv[2]!.includes("pi-")) {
        await writeFile(join(argv[4]!, "pi"), PROGRAM);
      } else if (argv[0] === "tar") {
        await mkdir(join(argv[4]!, "bin"), { recursive: true });
        await writeFile(join(argv[4]!, "bin", "codex"), PROGRAM);
      }
      return 0;
    },
  });
});

afterEach(async () => {
  resetEngineInstall();
  await rm(binDir, { recursive: true, force: true });
});

describe("the vendor build for this computer", () => {
  test("names Claude Code's builds, with musl on Alpine", () => {
    expect(enginePlatform("claude-code", "darwin", "arm64", false)).toBe("darwin-arm64");
    expect(enginePlatform("claude-code", "linux", "x64", false)).toBe("linux-x64");
    expect(enginePlatform("claude-code", "linux", "arm64", true)).toBe("linux-arm64-musl");
  });

  test("names Codex's builds, static on every Linux", () => {
    expect(enginePlatform("codex", "darwin", "x64", false)).toBe("x86_64-apple-darwin");
    expect(enginePlatform("codex", "linux", "arm64", false)).toBe("aarch64-unknown-linux-musl");
  });

  test("names Pi's builds, with none for Alpine", () => {
    expect(enginePlatform("pi", "linux", "arm64", false)).toBe("linux-arm64");
    expect(enginePlatform("pi", "darwin", "x64", false)).toBe("darwin-x64");
    expect(enginePlatform("pi", "linux", "x64", true)).toBeUndefined();
    expect(manualCommand("pi", "linux")).toContain(`pi-coding-agent@${ENGINE_VERSIONS.pi}`);
  });

  test("has none for Windows or an unknown processor", () => {
    expect(enginePlatform("codex", "win32", "x64", false)).toBeUndefined();
    expect(enginePlatform("claude-code", "linux", "ia32", false)).toBeUndefined();
    expect(manualCommand("claude-code", "win32")).toContain("install.ps1");
  });
});

describe("installing Claude Code", () => {
  test("puts the checked program in Zetta's folder, from the compressed copy", async () => {
    configureEngineInstall({ fetch: serve(claudeFiles()) });
    await installEngine("claude-code");
    const program = managedExe("claude")!;
    expect(program).toBe(
      join(binDir, "engines", "claude-code", ENGINE_VERSIONS["claude-code"], "claude"),
    );
    expect(await readFile(program, "utf8")).toBe(PROGRAM);
    expect(asked.some((u) => u.endsWith("/linux-x64/claude"))).toBe(false);
    expect(installState("claude-code")).toEqual({ phase: "idle", error: null });
  });

  test("takes the program as it is when there is no compressed copy", async () => {
    configureEngineInstall({ fetch: serve(claudeFiles(sha(PROGRAM), false)) });
    await installEngine("claude-code");
    expect(managedExe("claude")).not.toBeNull();
  });

  test("throws away a download that does not match the published checksum", async () => {
    configureEngineInstall({ fetch: serve(claudeFiles(sha("something else"))) });
    await expect(installEngine("claude-code")).rejects.toThrow("checksum");
    expect(managedExe("claude")).toBeNull();
    expect(await readdir(join(binDir, "engines", "claude-code"))).toEqual([]);
    expect(installState("claude-code").phase).toBe("failed");
  });

  test("refuses a manifest with no checksum for this computer", async () => {
    configureEngineInstall({ fetch: serve({ "manifest.json": "{}" }) });
    await expect(installEngine("claude-code")).rejects.toThrow("checksum");
    expect(asked).toHaveLength(1);
  });

  test("does not keep a program that does not start", async () => {
    configureEngineInstall({ fetch: serve(claudeFiles()), exec: async () => 1 });
    await expect(installEngine("claude-code")).rejects.toThrow("does not start");
    expect(managedExe("claude")).toBeNull();
  });

  test("runs once when asked twice, and can be tried again after a failure", async () => {
    let fail = true;
    const files = serve(claudeFiles());
    configureEngineInstall({
      fetch: async (url) => {
        if (fail) throw new Error("offline");
        return files(url);
      },
    });
    const first = installEngine("claude-code");
    expect(installEngine("claude-code")).toBe(first);
    expect(installState("claude-code").phase).toBe("installing");
    await expect(first).rejects.toThrow("downloads.claude.ai");
    fail = false;
    await installEngine("claude-code");
    expect(asked.filter((u) => u.endsWith("manifest.json"))).toHaveLength(1);
  });
});

describe("installing Codex", () => {
  const platform = "x86_64-unknown-linux-musl";
  const asset = `codex-package-${platform}.tar.gz`;
  const files = (checksum: string) => ({
    "codex-package_SHA256SUMS": `${checksum}  ${asset}\n`,
    [asset]: "archive",
  });

  test("unpacks the checked package", async () => {
    configureEngineInstall({ fetch: serve(files(sha("archive"))) });
    await installEngine("codex");
    expect(managedExe("codex")).toBe(
      join(binDir, "engines", "codex", ENGINE_VERSIONS.codex, "bin", "codex"),
    );
    expect(ran[0]![0]).toBe("tar");
  });

  test("never unpacks a package that does not match", async () => {
    configureEngineInstall({ fetch: serve(files(sha("other"))) });
    await expect(installEngine("codex")).rejects.toThrow("checksum");
    expect(ran).toEqual([]);
  });
});

describe("finding a program", () => {
  test("prefers the computer's own over the downloaded one", async () => {
    configureEngineInstall({ fetch: serve(claudeFiles()) });
    await installEngine("claude-code");
    configureEngineInstall({ which: (name) => `/usr/bin/${name}` });
    expect(resolveEngineExe("claude")).toBe("/usr/bin/claude");
  });

  test("keeps using an earlier download after the pinned version moves", async () => {
    const earlier = join(binDir, "engines", "claude-code", "1.0.9");
    const earliest = join(binDir, "engines", "claude-code", "1.0.10");
    for (const dir of [earlier, earliest]) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "claude"), PROGRAM);
    }
    expect(resolveEngineExe("claude")).toBe(join(earliest, "claude"));
  });

  test("removes earlier versions once the pinned one is in place", async () => {
    const earlier = join(binDir, "engines", "claude-code", "1.0.0");
    await mkdir(earlier, { recursive: true });
    configureEngineInstall({ fetch: serve(claudeFiles()) });
    await installEngine("claude-code");
    expect(existsSync(earlier)).toBe(false);
  });

  test("stops a downloaded Claude Code from updating itself, and only that one", async () => {
    configureEngineInstall({ fetch: serve(claudeFiles()) });
    await installEngine("claude-code");
    expect(managedEnv(managedExe("claude")!)).toEqual({ DISABLE_AUTOUPDATER: "1" });
    expect(managedEnv("/usr/bin/claude")).toEqual({});
  });

  test("knows nothing about programs it does not download", () => {
    expect(resolveEngineExe("opencode")).toBeNull();
  });
});

describe("installing Pi", () => {
  const files = (checksum: string) => ({
    "/SHA256SUMS": `${checksum}  pi-linux-x64.tar.gz\n`,
    "/pi-linux-x64.tar.gz": "an archive",
  });

  test("unpacks the checked archive without its wrapping folder", async () => {
    configureEngineInstall({ fetch: serve(files(sha("an archive"))) });
    await installEngine("pi");
    expect(managedExe("pi")).toBe(join(binDir, "engines", "pi", ENGINE_VERSIONS.pi, "pi"));
    expect(ran.find((argv) => argv[0] === "tar")).toContain("--strip-components=1");
    expect(asked.every((u) => u.includes(`/v${ENGINE_VERSIONS.pi}/`))).toBe(true);
  });

  test("throws away an archive that does not match the published checksum", async () => {
    configureEngineInstall({ fetch: serve(files(sha("another archive"))) });
    await expect(installEngine("pi")).rejects.toThrow("checksum");
    expect(managedExe("pi")).toBeNull();
    expect(ran).toEqual([]);
  });
});
