import { afterEach, beforeEach, describe, expect, expectTypeOf, test } from "bun:test";
import {
  UPDATE_REASON_CODES,
  type UpdatePreview as CorePreview,
  type UpdateReasonCode,
} from "@zetta/core/update-check";
import {
  describeUpdatePreview,
  type RefusalCode,
  type UpdatePreview as InfraPreview,
  type updateServer,
} from "@zetta/infra";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { main } from "./cli";
import { readLast } from "./local/state";
import { runServerUpdate, serverFiles, serverHost, updateOnServer } from "./vps-host";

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

  test("a supervisor that starts on a machine it cannot read the running commit of records nothing", async () => {
    const host = serverHost(
      "t".repeat(64),
      () => {},
      serverFiles(state),
      join(state, "no-such-environment.json"),
    );
    expect(await host.recover!()).toBeNull();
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

describe("zetta update typed on the server", () => {
  const OLD = "2026-12-08T10:00:00Z";
  const NEW = "2026-12-10T10:00:00Z";
  const preview = (
    action: InfraPreview["action"],
    source: "github" | "clone" = "github",
  ): InfraPreview => ({
    action,
    code: action === "install" ? null : action === "none" ? "UP_TO_DATE" : "NEVER_BACK",
    running: { commit: "def5678abcde", date: action === "refuse" ? NEW : OLD, source },
    // The updater knows only the commit of the newest code when it is the one that runs.
    remote: {
      commit: "abc1234fedcba",
      date: action === "none" ? null : action === "refuse" ? OLD : NEW,
    },
  });

  /** Seams that keep the update away from the machine the test runs on: no environment file, a fake update, a fake restart. */
  function seams(shown: InfraPreview | null, run?: typeof updateServer) {
    const calls = { update: 0, restart: 0 };
    return {
      calls,
      deps: {
        preview: async () => shown,
        files: serverFiles(state),
        environmentFile: join(state, "no-such-environment.json"),
        restart: async () => void calls.restart++,
        run: async (options: Parameters<typeof updateServer>[0]) => {
          calls.update++;
          return run
            ? run(options)
            : { outcome: "unchanged" as const, from: "a".repeat(12), to: "a".repeat(12) };
        },
      },
    };
  }

  test("--check prints the sentence of the preview for each case; a refusal is information, not an error", async () => {
    for (const action of ["install", "none", "refuse"] as const) {
      const said: string[] = [];
      const { deps, calls } = seams(preview(action));
      expect(await updateOnServer((line) => said.push(line), true, deps)).toBe(0);
      expect(said[0]).toBe(describeUpdatePreview(preview(action), "zetta infra"));
      expect(calls.update).toBe(0);
    }
    const said: string[] = [];
    await updateOnServer((line) => said.push(line), true, seams(preview("install")).deps);
    expect(said).toContain("Run: zetta update");
  });

  test("the deploy hint of a refusal names the environment unless it is production", async () => {
    const environmentFile = (name: string) => {
      const file = join(state, `${name}.json`);
      writeFileSync(
        file,
        JSON.stringify({
          name,
          host: "203.0.113.7",
          domain: "zetta.example.invalid",
          ssh: { user: "admin", port: 22 },
          agents: ["claude-code"],
          sandbox: "host",
          swapGiB: 2,
          postgres: {
            sharedBuffers: "512MB",
            effectiveCacheSize: "1GB",
            workMem: "8MB",
            maintenanceWorkMem: "128MB",
            maxConnections: 100,
            appPool: 20,
          },
          service: { memoryHigh: "2G", memoryMax: "3G" },
          keep: { releases: 5, backups: 7 },
        }),
      );
      return file;
    };
    const refusal = async (name: string) => {
      const said: string[] = [];
      const { deps } = seams(preview("refuse"));
      await updateOnServer((line) => said.push(line), true, {
        ...deps,
        environmentFile: environmentFile(name),
      });
      return said[0];
    };
    expect(await refusal("staging")).toContain("zetta infra deploy --env staging --ref <git ref>");
    const production = await refusal("production");
    expect(production).toContain("zetta infra deploy --ref <git ref>");
    expect(production).not.toContain("--env");
  });

  test("--check says GitHub cannot be reached when the preview is nothing", async () => {
    await expect(updateOnServer(() => {}, true, seams(null).deps)).rejects.toThrow(
      "Could not compare with GitHub. Are you online?",
    );
  });

  test("an update that would go back in time is refused with the sentence, exit 1, and nothing is built", async () => {
    const said: string[] = [];
    const { deps, calls } = seams(preview("refuse", "clone"));
    expect(await updateOnServer((line) => said.push(line), false, deps)).toBe(1);
    expect(said).toEqual([describeUpdatePreview(preview("refuse", "clone"), "zetta infra")]);
    expect(said[0]).toContain("deploy your clone again: zetta infra deploy");
    expect(calls).toEqual({ update: 0, restart: 0 });
    expect(existsSync(serverFiles(state).last)).toBe(false);
  });

  test("when the server already runs the newest commit it says so, exit 0, and nothing is built", async () => {
    const said: string[] = [];
    const { deps, calls } = seams(preview("none"));
    expect(await updateOnServer((line) => said.push(line), false, deps)).toBe(0);
    expect(said).toEqual([
      "Up to date: this server runs the newest commit of GitHub main (abc1234).",
    ]);
    expect(calls).toEqual({ update: 0, restart: 0 });
  });

  test("an update that installs prints each step as it ends and a summary with the times, then restarts the updater", async () => {
    const said: string[] = [];
    let clock = Date.parse("2026-12-10T10:00:00Z");
    const { deps, calls } = seams(preview("install"), async (options) => {
      options.onStep?.({ name: "build", state: "start" });
      clock += 65_000;
      options.onStep?.({ name: "build", state: "done" });
      options.onStep?.({ name: "migrate", state: "start" });
      clock += 15_000;
      options.onStep?.({ name: "migrate", state: "done" });
      return { outcome: "done", from: "a".repeat(12), to: "b".repeat(12) };
    });
    const status = await updateOnServer((line) => said.push(line), false, {
      ...deps,
      record: { now: () => new Date(clock) },
    });
    expect(status).toBe(0);
    expect(said).toContain("  build: done (1m 05s)");
    expect(said).toContain("  migrate: done (15s)");
    // The commit that ran before is read from the server, which the test has none of: it is shown as unknown.
    expect(said.at(-1)).toBe(`Zetta is updated: ? -> ${"b".repeat(12)} (1m 20s).`);
    expect(calls).toEqual({ update: 1, restart: 1 });
    expect(readLast(serverFiles(state).last)?.outcome).toBe("done");
  });

  test("an update that finds nothing to do prints the reason and does not restart anything", async () => {
    const said: string[] = [];
    const { deps, calls } = seams(preview("install"));
    expect(await updateOnServer((line) => said.push(line), false, deps)).toBe(0);
    expect(said.at(-1)).toBe("Already on the newest version.");
    expect(calls).toEqual({ update: 1, restart: 0 });
  });

  test("a failed update prints the reason, its code, the log file and at most ten lines of its end", async () => {
    const said: string[] = [];
    const files = serverFiles(state);
    const { deps, calls } = seams(preview("install"), async (options) => {
      for (let i = 1; i <= 25; i++) options.say(`line ${i}`);
      return {
        outcome: "failed",
        from: "a".repeat(12),
        to: "a".repeat(12),
        reason: { code: "DISK", text: "The disk is nearly full." },
      };
    });
    expect(await updateOnServer((line) => said.push(line), false, deps)).toBe(1);
    const message = said.find((line) => line.startsWith("The update did not finish"));
    expect(message).toBe(
      `The update did not finish: The disk is nearly full. (DISK). The whole output is in ${files.log}`,
    );
    const tail = said.slice(said.indexOf(message!) + 1);
    expect(tail).toHaveLength(10);
    expect(tail.at(-1)).toBe("  The update failed (? -> aaaaaaaaaaaa)");
    expect(tail[0]).toBe("  line 17");
    expect(calls).toEqual({ update: 1, restart: 0 });
  });

  test("without a preview (GitHub cannot be read) the update still runs, and records why it could not", async () => {
    const said: string[] = [];
    const { deps, calls } = seams(null);
    expect(await updateOnServer((line) => said.push(line), false, deps)).toBe(0);
    expect(calls.update).toBe(1);
  });
});
