import { describe, expect, test } from "bun:test";
import {
  readLauncherResult,
  UPDATE_REASON_CODES,
  upgradeLegacyResult,
  type LauncherResult,
} from "./update-check";

const old = {
  outcome: "failed" as const,
  from: "aaaaaaaaaaaa",
  to: "aaaaaaaaaaaa",
  at: "2026-12-12T10:00:00.000Z",
  logFile: "/srv/zetta/updater/updater.log",
};

describe("a result of the older shape", () => {
  test("a failed one says nothing was recorded, and the times are the end", () => {
    expect(upgradeLegacyResult(old)).toEqual({
      ...old,
      reason: { code: "UNKNOWN", text: "No reason was recorded for this update." },
      startedAt: old.at,
      finishedAt: old.at,
      steps: [],
      logTail: [],
    });
  });

  test("a done one has no reason", () => {
    expect(upgradeLegacyResult({ ...old, outcome: "done" }).reason).toBeNull();
  });
});

describe("readLauncherResult", () => {
  const full: LauncherResult = {
    outcome: "failed",
    from: "a",
    to: "b",
    at: "2026-12-12T10:05:00.000Z",
    logFile: "update.log",
    reason: { code: "MIGRATE", text: "A migration failed." },
    startedAt: "2026-12-12T10:00:00.000Z",
    finishedAt: "2026-12-12T10:05:00.000Z",
    steps: [{ name: "build", state: "done", ms: 1200 }],
    logTail: ["one", "two"],
  };

  test("the current shape round-trips", () => {
    expect(readLauncherResult(JSON.parse(JSON.stringify(full)))).toEqual(full);
  });

  test("an old five-field file gets the defaults", () => {
    expect(readLauncherResult(old)).toEqual(upgradeLegacyResult(old));
  });

  test("an unknown reason code reads as UNKNOWN and keeps its text", () => {
    const read = readLauncherResult({ ...full, reason: { code: "FROM_THE_FUTURE", text: "x" } });
    expect(read?.reason).toEqual({ code: "UNKNOWN", text: "x" });
    expect(UPDATE_REASON_CODES).toContain("UNKNOWN");
  });

  test("garbage is not a result", () => {
    for (const value of [null, 1, "x", [], {}, { ...old, outcome: "sleeping" }, { ...old, at: 3 }])
      expect(readLauncherResult(value)).toBeNull();
  });

  test("an unchanged one without a reason is up to date", () => {
    expect(readLauncherResult({ ...old, outcome: "unchanged" })?.reason?.code).toBe("UP_TO_DATE");
  });
});
