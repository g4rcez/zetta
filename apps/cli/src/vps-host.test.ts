import { afterEach, beforeEach, describe, expect, expectTypeOf, test } from "bun:test";
import {
  UPDATE_REASON_CODES,
  type UpdatePreview as CorePreview,
  type UpdateReasonCode,
} from "@zetta/core/update-check";
import type { RefusalCode, UpdatePreview as InfraPreview } from "@zetta/infra";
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

  test("an update that finds nothing newer is recorded as unchanged, up to date, and asks nothing of the updater", async () => {
    const files = serverFiles(state);
    const result = await runServerUpdate(
      () => {},
      {},
      files,
      join(state, "none.json"),
      async (options) => {
        options.onStep?.({ name: "preflight", state: "start" });
        options.onStep?.({ name: "preflight", state: "done" });
        options.say("Up to date: 20261212T100000Z-aaaaaaaaaaaa is main of the repository.");
        return { outcome: "unchanged", from: "a".repeat(12), to: "a".repeat(12) };
      },
    );
    expect(result.outcome).toBe("unchanged");
    expect(result.reason?.code).toBe("UP_TO_DATE");
    expect(result.steps.map((s) => [s.name, s.state])).toEqual([["preflight", "done"]]);
    expect(result.logTail.join("\n")).toContain("Up to date: 20261212T100000Z-aaaaaaaaaaaa");
    expect(readLast(files.last)).toEqual(result);
  });

  test("a refusal the update named is recorded with its code and its words", async () => {
    const files = serverFiles(state);
    const result = await runServerUpdate(
      () => {},
      {},
      files,
      join(state, "none.json"),
      async () => ({
        outcome: "failed",
        from: "a".repeat(12),
        to: "a".repeat(12),
        reason: { code: "NEVER_BACK", text: "An update never goes back." },
      }),
    );
    expect(result).toMatchObject({
      outcome: "failed",
      reason: { code: "NEVER_BACK", text: "An update never goes back." },
    });
  });

  test("the progress of the update reaches whoever asked: each step, then null", async () => {
    const files = serverFiles(state);
    const seen: Array<{ current: string | null; steps: string[] } | null> = [];
    await runServerUpdate(
      () => {},
      {
        onProgress: (p) =>
          void seen.push(p && { current: p.current, steps: p.steps.map((s) => s.name) }),
      },
      files,
      join(state, "none.json"),
      async (options) => {
        options.onStep?.({ name: "build", state: "start" });
        options.onStep?.({ name: "build", state: "done" });
        return { outcome: "unchanged", from: "a".repeat(12), to: "a".repeat(12) };
      },
    );
    expect(seen).toEqual([
      { current: null, steps: [] },
      { current: "build", steps: [] },
      { current: null, steps: ["build"] },
      null,
    ]);
  });

  test("the supervisor's host passes the progress callback on to the update", async () => {
    const seen: unknown[] = [];
    // An environment file that does not exist: the update fails at once and can never touch the machine the test runs on.
    const host = serverHost(
      "t".repeat(64),
      () => {},
      serverFiles(state),
      join(state, "no-such-environment.json"),
    );
    const result = await host.update((p) => void seen.push(p));
    expect(result.outcome).toBe("failed");
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen[0]).toMatchObject({ current: null, steps: [] });
    expect(seen.at(-1)).toBeNull();
  });

  test("the codes the commands refuse with are all codes a result can carry", () => {
    expectTypeOf<RefusalCode>().toExtend<UpdateReasonCode>();
    expect(UPDATE_REASON_CODES).toEqual(expect.arrayContaining(["NEVER_BACK", "BUILD_TIMEOUT"]));
  });

  test("the preview the updater makes and the one the server accepts are the same type, both ways", () => {
    expectTypeOf<InfraPreview>().toExtend<CorePreview>();
    expectTypeOf<CorePreview>().toExtend<InfraPreview>();
  });

  test("the supervisor of a server asks for the preview, which is nothing on a machine bootstrap did not prepare", async () => {
    const host = serverHost("t".repeat(64), () => {}, serverFiles(state));
    expect(typeof host.preview).toBe("function");
    expect(await host.preview!()).toBeNull();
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
