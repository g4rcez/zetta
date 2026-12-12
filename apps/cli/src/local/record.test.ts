import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UpdateProgress } from "@zetta/core/update-check";
import { UpdateRefused } from "@zetta/infra";

import { recordExternalChange, recordUpdate, recoverInterrupted, type UpdateFiles } from "./record";
import { readLast, writeLast } from "./state";

const FROM = "a".repeat(40);
const TO = "b".repeat(40);
const DEAD_PID = 2147483646;

let dir = "";
let files: UpdateFiles;
let clock = 0;
const start = Date.parse("2026-12-12T10:00:00.000Z");
const now = () => new Date(start + clock);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "zetta-record-"));
  files = {
    state: dir,
    lock: join(dir, "update.lock"),
    last: join(dir, "last.json"),
    log: join(dir, "update.log"),
  };
  clock = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("what an update records", () => {
  test("a success with two steps keeps each step with its time, and no reason", async () => {
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async (log, step) => {
      step({ name: "pull", state: "start" });
      clock += 1500;
      log("pulled");
      step({ name: "pull", state: "done" });
      step({ name: "installer", state: "start" });
      clock += 4000;
      step({ name: "installer", state: "done" });
      return { outcome: "done", to: TO };
    });
    expect(result).toEqual({
      outcome: "done",
      from: FROM.slice(0, 12),
      to: TO.slice(0, 12),
      at: "2026-12-12T10:00:05.500Z",
      finishedAt: "2026-12-12T10:00:05.500Z",
      startedAt: "2026-12-12T10:00:00.000Z",
      logFile: files.log,
      reason: null,
      steps: [
        { name: "pull", state: "done", ms: 1500 },
        { name: "installer", state: "done", ms: 4000 },
      ],
      logTail: [
        "--- Update started 2026-12-12T10:00:00.000Z ---",
        "pulled",
        "Updated (aaaaaaaaaaaa -> bbbbbbbbbbbb)",
      ],
    });
    expect(readLast(files.last)).toEqual(result);
  });

  test("a step that was skipped is kept as skipped with no time", async () => {
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async (_log, step) => {
      step({ name: "snapshot", state: "start" });
      step({ name: "snapshot", state: "skipped" });
      return { outcome: "done", to: TO };
    });
    expect(result.steps).toEqual([{ name: "snapshot", state: "skipped", ms: 0 }]);
  });

  test("a refusal with a code is recorded with that code and its words", async () => {
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async (_log, step) => {
      step({ name: "preflight", state: "start" });
      clock += 20;
      throw new UpdateRefused(
        "NEVER_BACK",
        "The server runs newer code, and an update never goes back.",
      );
    });
    expect(result.outcome).toBe("failed");
    expect(result.reason).toEqual({
      code: "NEVER_BACK",
      text: "The server runs newer code, and an update never goes back.",
    });
    // The step that was running when it threw is a failed step.
    expect(result.steps).toEqual([{ name: "preflight", state: "failed", ms: 20 }]);
    expect(result.to).toBe(FROM.slice(0, 12));
  });

  test("a plain throw is UNKNOWN with the message", async () => {
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async () => {
      throw new Error("disk exploded");
    });
    expect(result.reason).toEqual({ code: "UNKNOWN", text: "disk exploded" });
    expect(result.logTail).toContain("error: disk exploded");
  });

  test("a failed command with its output: one short redacted line as reason, every line in the tail", async () => {
    const secret = "sk-test-0000000000000000";
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async () => {
      throw new Error(
        `Failed: bun install --frozen-lockfile\nresolving\nlockfile had changes, but lockfile is frozen (${secret})`,
      );
    });
    expect(result.reason?.code).toBe("UNKNOWN");
    expect(result.reason?.text).toBe(
      "Failed: bun install --frozen-lockfile: lockfile had changes, but lockfile is frozen (sk-***)",
    );
    const tail = result.logTail.join("\n");
    expect(tail).toContain("resolving");
    expect(tail).toContain("lockfile had changes, but lockfile is frozen");
    expect(tail).not.toContain(secret);
    expect(JSON.stringify(result.reason)).not.toContain(secret);
  });

  test("an error with a code that is not one of ours (a system error) is UNKNOWN too", async () => {
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async () => {
      throw Object.assign(new Error("no such file"), { code: "ENOENT" });
    });
    expect(result.reason?.code).toBe("UNKNOWN");
  });

  test("a failed result from the work keeps the reason the work gave", async () => {
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async () => ({
      outcome: "failed",
      to: FROM,
      reason: { code: "PULL", text: "git could not fast-forward" },
    }));
    expect(result.reason).toEqual({ code: "PULL", text: "git could not fast-forward" });
  });

  test("a failed result with no reason says it has none", async () => {
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async () => ({
      outcome: "failed",
      to: FROM,
    }));
    expect(result.reason?.code).toBe("UNKNOWN");
  });

  test("nothing to install is unchanged, up to date", async () => {
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async () => ({
      outcome: "unchanged",
      to: FROM,
    }));
    expect(result.outcome).toBe("unchanged");
    expect(result.reason?.code).toBe("UP_TO_DATE");
    expect(result.logTail.at(-1)).toContain("Already up to date");
  });

  test("while another update runs it is refused as BUSY, and the lock of the other is kept", async () => {
    writeFileSync(files.lock, `${process.ppid}\n`);
    const result = await recordUpdate(files, FROM, { now, pid: process.pid }, async () => {
      throw new Error("must not run");
    });
    expect(result.outcome).toBe("failed");
    expect(result.reason?.code).toBe("BUSY");
    expect(readFileSync(files.lock, "utf8")).toBe(`${process.ppid}\n`);
  });
});

describe("the end of the log that travels", () => {
  test("keeps the last 60 lines of this update only", async () => {
    writeFileSync(files.log, "a line of an earlier update\n");
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async (log) => {
      for (let i = 1; i <= 100; i++) log(`line ${i}`);
      return { outcome: "done", to: TO };
    });
    expect(result.logTail).toHaveLength(60);
    expect(result.logTail.at(-2)).toBe("line 100");
    expect(result.logTail.join("\n")).not.toContain("earlier update");
    expect(result.logTail.join("\n")).not.toContain("line 1\n");
  });

  test("a long line is cut at 300 characters and says so", async () => {
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async (log) => {
      log("x".repeat(1000));
      log("y".repeat(300));
      return { outcome: "done", to: TO };
    });
    const cut = result.logTail.find((line) => line.startsWith("xxx"))!;
    expect(cut).toHaveLength(300);
    expect(cut.endsWith(" [cut]")).toBe(true);
    // A line of exactly 300 is not cut.
    expect(result.logTail).toContain("y".repeat(300));
  });

  test("a line with a token has it taken out of the tail, and the log file keeps the original", async () => {
    const secret = "sk-test-0000000000000000";
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async (log) => {
      log(`calling with ${secret}`);
      log("ZETTA_LAUNCHER_TOKEN=fake-launcher-token-value");
      return { outcome: "done", to: TO };
    });
    const tail = result.logTail.join("\n");
    expect(tail).toContain("calling with sk-***");
    expect(tail).toContain("ZETTA_LAUNCHER_TOKEN=***");
    expect(tail).not.toContain(secret);
    expect(tail).not.toContain("fake-launcher-token-value");
    const file = readFileSync(files.log, "utf8");
    expect(file).toContain(secret);
    expect(file).toContain("fake-launcher-token-value");
  });

  test("a line with a break in it is several lines, and the empty ones go", async () => {
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async (log) => {
      log("\n== A step  [deploy@203.0.113.7]");
      return { outcome: "done", to: TO };
    });
    expect(result.logTail).toContain("== A step  [deploy@203.0.113.7]");
    expect(result.logTail.every((line) => line !== "")).toBe(true);
  });

  test("at most 20 steps are kept", async () => {
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async (_log, step) => {
      for (let i = 0; i < 30; i++) step({ name: `s${i}`, state: "skipped" });
      return { outcome: "done", to: TO };
    });
    expect(result.steps).toHaveLength(20);
  });
});

describe("the progress of an update that runs", () => {
  const snapshots = () => {
    const seen: (UpdateProgress | null)[] = [];
    return { seen, onProgress: (p: UpdateProgress | null) => void seen.push(p) };
  };

  test("is told as it goes: empty at the start, one snapshot per step event, null at the end", async () => {
    const { seen, onProgress } = snapshots();
    await recordUpdate(files, FROM, { now, pid: 4242, onProgress }, async (_log, step) => {
      step({ name: "pull", state: "start" });
      clock += 1500;
      step({ name: "pull", state: "done" });
      step({ name: "installer", state: "start" });
      step({ name: "installer", state: "skipped" });
      return { outcome: "done", to: TO };
    });
    const startedAt = "2026-12-12T10:00:00.000Z";
    expect(seen).toEqual([
      { startedAt, current: null, steps: [] },
      { startedAt, current: "pull", steps: [] },
      { startedAt, current: null, steps: [{ name: "pull", state: "done", ms: 1500 }] },
      { startedAt, current: "installer", steps: [{ name: "pull", state: "done", ms: 1500 }] },
      {
        startedAt,
        current: null,
        steps: [
          { name: "pull", state: "done", ms: 1500 },
          { name: "installer", state: "skipped", ms: 0 },
        ],
      },
      null,
    ]);
  });

  test("each snapshot is a copy: changing one does not change the next", async () => {
    const { seen, onProgress } = snapshots();
    await recordUpdate(files, FROM, { now, pid: 4242, onProgress }, async (_log, step) => {
      step({ name: "pull", state: "start" });
      step({ name: "pull", state: "done" });
      seen[2]!.steps.push({ name: "tampered", state: "failed", ms: 1 });
      seen[2]!.current = "tampered";
      step({ name: "installer", state: "start" });
      step({ name: "installer", state: "done" });
      return { outcome: "done", to: TO };
    });
    expect(seen[3]).toMatchObject({ current: "installer", steps: [{ name: "pull" }] });
    expect(seen[3]!.steps).toHaveLength(1);
    expect(seen[4]!.steps.map((s) => s.name)).toEqual(["pull", "installer"]);
  });

  test("a failed update ends with null, after the step that failed", async () => {
    const { seen, onProgress } = snapshots();
    const result = await recordUpdate(
      files,
      FROM,
      { now, pid: 4242, onProgress },
      async (_log, step) => {
        step({ name: "build", state: "start" });
        throw new Error("boom");
      },
    );
    expect(result.outcome).toBe("failed");
    expect(seen.at(-1)).toBeNull();
    expect(seen.slice(0, -1).every((p) => p !== null)).toBe(true);
    expect(seen[1]).toMatchObject({ current: "build" });
  });

  test("when another update runs it is never called with a snapshot", async () => {
    writeFileSync(files.lock, `${process.ppid}\n`);
    const { seen, onProgress } = snapshots();
    const result = await recordUpdate(
      files,
      FROM,
      { now, pid: process.pid, onProgress },
      async () => {
        throw new Error("must not run");
      },
    );
    expect(result.reason?.code).toBe("BUSY");
    expect(seen.every((p) => p === null)).toBe(true);
  });

  test("a callback that throws does not break the update", async () => {
    const result = await recordUpdate(
      files,
      FROM,
      {
        now,
        pid: 4242,
        onProgress: () => {
          throw new Error("the page is gone");
        },
      },
      async (_log, step) => {
        step({ name: "pull", state: "start" });
        step({ name: "pull", state: "done" });
        return { outcome: "done", to: TO };
      },
    );
    expect(result.outcome).toBe("done");
    expect(result.steps).toHaveLength(1);
    expect(readLast(files.last)).toEqual(result);
  });
});

describe("a release made from a computer", () => {
  const lastEndingOn = (to: string) =>
    writeLast(files.last, {
      outcome: "done",
      from: "c".repeat(12),
      to,
      at: new Date(start - 1000).toISOString(),
      logFile: files.log,
      reason: null,
      startedAt: new Date(start - 30_000).toISOString(),
      finishedAt: new Date(start - 1000).toISOString(),
      steps: [],
      logTail: [],
    });

  test("is recorded once when the running commit is not the one the last result ended on", () => {
    lastEndingOn(FROM.slice(0, 12));
    const result = recordExternalChange(files, TO.slice(0, 12), now);
    expect(result).toEqual({
      outcome: "done",
      from: FROM.slice(0, 12),
      to: TO.slice(0, 12),
      at: "2026-12-12T10:00:00.000Z",
      finishedAt: "2026-12-12T10:00:00.000Z",
      startedAt: "2026-12-12T10:00:00.000Z",
      logFile: files.log,
      reason: null,
      steps: [{ name: "deployed from a computer", state: "done", ms: 0 }],
      logTail: [],
    });
    expect(readLast(files.last)).toEqual(result!);
    // Saying it twice says it once.
    expect(recordExternalChange(files, TO.slice(0, 12), now)).toBeNull();
  });

  test("a full commit id and a short one are the same commit", () => {
    lastEndingOn(TO.slice(0, 12));
    expect(recordExternalChange(files, TO, now)).toBeNull();
  });

  test("nothing is recorded with no earlier result (a first deploy is not an update), or when the commit is not known", () => {
    expect(recordExternalChange(files, TO.slice(0, 12), now)).toBeNull();
    expect(readLast(files.last)).toBeNull();
    lastEndingOn(FROM.slice(0, 12));
    expect(recordExternalChange(files, "", now)).toBeNull();
    expect(readLast(files.last)?.to).toBe(FROM.slice(0, 12));
  });

  test("nothing is recorded while an update runs, and it is recorded when the lock is left by a process that is gone", () => {
    lastEndingOn(FROM.slice(0, 12));
    writeFileSync(files.lock, `${process.ppid}\n`);
    expect(recordExternalChange(files, TO.slice(0, 12), now)).toBeNull();
    writeFileSync(files.lock, `${DEAD_PID}\n`);
    expect(recordExternalChange(files, TO.slice(0, 12), now)).not.toBeNull();
  });
});

describe("an update that was killed", () => {
  const lockedBy = (pid: number, at: Date) => {
    writeFileSync(files.lock, `${pid}\n`);
    utimesSync(files.lock, at, at);
  };

  test("a lock whose owner is gone, with no newer result, is recorded as INTERRUPTED", () => {
    lockedBy(DEAD_PID, new Date(start - 60_000));
    const result = recoverInterrupted(files, FROM, now);
    expect(result).toMatchObject({
      outcome: "failed",
      from: FROM.slice(0, 12),
      to: FROM.slice(0, 12),
      reason: {
        code: "INTERRUPTED",
        text: "The previous update stopped before it finished (the process was killed or the server restarted).",
      },
      startedAt: "2026-12-12T09:59:00.000Z",
      finishedAt: "2026-12-12T10:00:00.000Z",
    });
    expect(readLast(files.last)).toEqual(result!);
  });

  test("the tail of the log it left is kept, with secrets out", () => {
    writeFileSync(files.log, "Pulling\nBearer fake-bearer-value\nBuilding\n");
    lockedBy(DEAD_PID, new Date(start - 60_000));
    const result = recoverInterrupted(files, FROM, now);
    expect(result?.logTail).toEqual(["Pulling", "Bearer ***", "Building"]);
  });

  test("nothing is recorded when the owner still runs, when there is no lock, or when the result is newer than the lock", () => {
    expect(recoverInterrupted(files, FROM, now)).toBeNull();
    lockedBy(process.ppid, new Date(start - 60_000));
    expect(recoverInterrupted(files, FROM, now)).toBeNull();
    lockedBy(DEAD_PID, new Date(start - 60_000));
    writeLast(files.last, {
      outcome: "done",
      from: "a",
      to: "b",
      at: new Date(start - 1000).toISOString(),
      logFile: files.log,
      reason: null,
      startedAt: new Date(start - 30_000).toISOString(),
      finishedAt: new Date(start - 1000).toISOString(),
      steps: [],
      logTail: [],
    });
    expect(recoverInterrupted(files, FROM, now)).toBeNull();
    // Saying it twice does not say it twice.
    rmSync(files.last);
    expect(recoverInterrupted(files, FROM, now)).not.toBeNull();
    expect(recoverInterrupted(files, FROM, now)).toBeNull();
  });

  test("a new update records the abandoned one first and then goes on", async () => {
    lockedBy(DEAD_PID, new Date(start - 60_000));
    let seen: string | undefined;
    const result = await recordUpdate(files, FROM, { now, pid: 4242 }, async () => {
      // While the new one runs, the page already knows how the earlier one ended.
      seen = readLast(files.last)?.reason?.code;
      return { outcome: "done", to: TO };
    });
    expect(seen).toBe("INTERRUPTED");
    expect(result.outcome).toBe("done");
  });
});
