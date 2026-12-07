import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { main } from "./cli";
import { readLast } from "./local/state";
import { runServerUpdate, serverFiles, serverHost } from "./vps-host";

let state = "";
beforeEach(() => {
  state = mkdtempSync(join(tmpdir(), "zetta-updater-"));
});
afterEach(() => rmSync(state, { recursive: true, force: true }));

describe("the update on a server", () => {
  test("a machine that bootstrap did not prepare ends as a failed update that says so, and leaves no lock", async () => {
    const said: string[] = [];
    const files = serverFiles(state);
    const result = await runServerUpdate(
      (line) => said.push(line),
      {},
      files,
      join(state, "none.json"),
    );
    expect(result.outcome).toBe("failed");
    expect(result.logFile).toBe(files.log);
    expect(said.join("\n")).toContain("not a server that bootstrap prepared");
    expect(readLast(files.last)?.outcome).toBe("failed");
    expect(readFileSync(files.log, "utf8")).toContain("--- Update started");
    expect(existsSync(files.lock)).toBe(false);
  });

  test("a second update while another one runs is refused", async () => {
    const files = serverFiles(state);
    // A process that is alive and is not this one: the one that started the tests.
    writeFileSync(files.lock, `${process.ppid}\n`);
    const said: string[] = [];
    const result = await runServerUpdate(
      (line) => said.push(line),
      {},
      files,
      join(state, "none.json"),
    );
    expect(result.outcome).toBe("failed");
    expect(said).toContain("Another update is running.");
    // The lock of the other one is not taken away.
    expect(existsSync(files.lock)).toBe(true);
  });

  test("the supervisor of a server reports to the port Zetta listens on, here, with its own token", () => {
    const host = serverHost("t".repeat(64), () => {}, serverFiles(state));
    expect(host.apiUrl).toBe("http://127.0.0.1:3000");
    expect(host.token).toBe("t".repeat(64));
    expect(host.readLast()).toBeNull();
  });

  test("a command that names an environment goes to that server over SSH, even typed on a server", async () => {
    const said: string[] = [];
    const status = await main(
      ["update", "--check", "--env", "production", "--dry-run"],
      (line) => said.push(line),
      { onServer: () => true },
    );
    expect(status).toBe(0);
    expect(said.join("\n")).toContain("main of https://github.com/g4rcez/zetta.git");
  });
});
