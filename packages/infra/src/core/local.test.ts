import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

import { createLocalRemote } from "./local";
import { step } from "./shell";

let folder = "";
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const make = () => (folder = mkdtempSync(join(tmpdir(), "zetta-local-")));

describe("the connection to the machine itself", () => {
  const remote = createLocalRemote(userInfo().username);

  test("a step runs here as the account, and its status comes back", async () => {
    make();
    const marker = join(folder, "ran");
    expect(await remote.run(step("ok", "Works", `echo yes >${marker}`))).toBe(0);
    expect(readFileSync(marker, "utf8")).toBe("yes\n");
    expect(await remote.run(step("bad", "Fails", `fail "no"`))).toBe(1);
  });

  test("a short command answers with its output, and a failure is an error", async () => {
    expect(await remote.capture("printf ' a b \\n'")).toBe("a b");
    await expect(remote.capture("exit 3")).rejects.toThrow(/status 3/);
  });

  test("root needs no sudo when the account is root", async () => {
    expect(await createLocalRemote("root").probe()).toBe(true);
  });

  test("a release is put in its folder, with the files and the modes it had", async () => {
    make();
    const from = join(folder, "built");
    const to = join(folder, "release.partial");
    mkdirSync(join(from, "web"), { recursive: true });
    mkdirSync(to);
    writeFileSync(join(from, "zetta-server"), "server", { mode: 0o755 });
    writeFileSync(join(from, "web", "index.html"), "<html>");
    await remote.upload(from, to, []);
    expect(readFileSync(join(to, "web", "index.html"), "utf8")).toBe("<html>");
    expect(statSync(join(to, "zetta-server")).mode & 0o111).not.toBe(0);
    expect(existsSync(join(from, "zetta-server"))).toBe(true);
  });

  test("there is no terminal to hand over, and nothing to download from itself", async () => {
    await expect(remote.interactive("ls")).rejects.toThrow(/on the server itself/);
    await expect(remote.download("ls", "/dev/null")).rejects.toThrow(/on the server itself/);
  });
});
