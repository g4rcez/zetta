import { describe, expect, test } from "bun:test";
import { Elysia } from "elysia";
import {
  LAUNCHER_PRESENT_MS,
  type LauncherResult,
  type UpdatePreview,
  type UpdateProgress,
} from "@zetta/core/update-check";
import { createLauncher, LauncherError, type LauncherReport } from "./launcher";
import { createLauncherRoutes } from "./routes";

const HEAD = "a".repeat(40);
const REMOTE = "b".repeat(40);
const idle: LauncherReport = { phase: "idle", head: HEAD, remoteHead: REMOTE, lastResult: null };

/** A result as a host of this version reports it. */
const newResult = (over: Partial<LauncherResult> = {}): LauncherResult => ({
  outcome: "failed",
  from: "aaaaaaa",
  to: "aaaaaaa",
  at: "2026-12-06T10:05:00.000Z",
  logFile: "update.log",
  reason: { code: "MIGRATE", text: 'The step "migrate" failed with status 1.' },
  startedAt: "2026-12-06T10:00:00.000Z",
  finishedAt: "2026-12-06T10:05:00.000Z",
  steps: [
    { name: "build", state: "done", ms: 120_000 },
    { name: "migrate", state: "failed", ms: 3000 },
  ],
  logTail: ["== Database migrations, after a backup", "error: relation already exists"],
  ...over,
});
/** The five fields an updater of the version before reports. */
const oldResult = {
  outcome: "done" as const,
  from: "aaaaaaa",
  to: "bbbbbbb",
  at: "2026-12-06T10:00:00.000Z",
  logFile: "update.log",
};

function make() {
  let t = 1_000_000;
  let changes = 0;
  const launcher = createLauncher({ kind: "compose", now: () => t, onChange: () => changes++ });
  return {
    launcher,
    advance: (ms: number) => (t += ms),
    changes: () => changes,
  };
}

describe("the launcher state", () => {
  test("is absent until the program reports, and again when it stops", () => {
    const { launcher, advance } = make();
    expect(launcher.status()).toEqual({
      state: "absent",
      kind: "compose",
      head: null,
      remoteHead: null,
      lastResult: null,
      preview: null,
      progress: null,
    });
    launcher.heartbeat(idle);
    expect(launcher.status()).toMatchObject({ state: "ready", head: HEAD, remoteHead: REMOTE });
    advance(LAUNCHER_PRESENT_MS - 1);
    expect(launcher.present()).toBe(true);
    advance(2);
    expect(launcher.present()).toBe(false);
    expect(launcher.status()).toMatchObject({ state: "absent", head: null, remoteHead: null });
  });

  test("a request needs the program to be there", () => {
    const { launcher } = make();
    expect(() => launcher.request("check")).toThrow(LauncherError);
    expect(() => launcher.request("update")).toThrow(LauncherError);
  });

  test("a request is handed over once, on the next idle report", () => {
    const { launcher } = make();
    launcher.heartbeat(idle);
    launcher.request("check");
    expect(launcher.status().state).toBe("checking");
    expect(launcher.heartbeat(idle)).toEqual({ request: "check" });
    expect(launcher.heartbeat(idle)).toEqual({ request: "none" });
  });

  test("an update wins over a check that is waiting, and is refused twice", () => {
    const { launcher } = make();
    launcher.heartbeat(idle);
    launcher.request("check");
    launcher.request("update");
    // Once an update waits, nothing else is queued behind it.
    expect(() => launcher.request("check")).toThrow(LauncherError);
    expect(launcher.heartbeat(idle)).toEqual({ request: "update" });
    // Handed over but not yet reported as running: a second update is still refused.
    expect(launcher.status().state).toBe("updating");
    expect(() => launcher.request("update")).toThrow(LauncherError);
    launcher.heartbeat({ ...idle, phase: "updating" });
    expect(() => launcher.request("update")).toThrow(LauncherError);
    expect(launcher.heartbeat({ ...idle, phase: "updating" })).toEqual({ request: "none" });
  });

  test("nothing is handed to a program that is busy", () => {
    const { launcher } = make();
    launcher.heartbeat(idle);
    launcher.request("check");
    expect(launcher.heartbeat({ ...idle, phase: "checking" })).toEqual({ request: "none" });
  });

  test("the hand-over lapses when the program never says it is updating", () => {
    const { launcher, advance } = make();
    launcher.heartbeat(idle);
    launcher.request("update");
    launcher.heartbeat(idle);
    advance(31_000);
    launcher.heartbeat(idle);
    expect(launcher.status().state).toBe("ready");
  });

  test("the last result is kept while the program restarts", () => {
    const { launcher, advance } = make();
    const lastResult = newResult();
    launcher.heartbeat({ ...idle, lastResult });
    advance(LAUNCHER_PRESENT_MS + 1);
    expect(launcher.status()).toMatchObject({ state: "absent", lastResult });
  });

  test("open pages are told when the state changes and not when it repeats", () => {
    const { launcher, changes, advance } = make();
    launcher.heartbeat(idle);
    const first = changes();
    expect(first).toBeGreaterThan(0);
    launcher.heartbeat(idle);
    launcher.heartbeat(idle);
    expect(changes()).toBe(first);
    launcher.request("update");
    expect(changes()).toBe(first + 1);
    advance(LAUNCHER_PRESENT_MS + 1);
    launcher.sweep();
    expect(changes()).toBe(first + 2);
  });
});

/** What an updater of this version reports about an update that would go back. */
const refusal: UpdatePreview = {
  action: "refuse",
  code: "NEVER_BACK",
  running: { commit: "a".repeat(12), date: "2026-12-12T10:00:00-03:00", source: "clone" },
  remote: { commit: "b".repeat(40), date: "2026-12-10T09:00:00Z" },
};

describe("the preview of an update", () => {
  test("is kept with the report, and is null for an updater that does not send it", () => {
    const { launcher } = make();
    launcher.heartbeat({ ...idle, preview: refusal });
    expect(launcher.status().preview).toEqual(refusal);
    launcher.heartbeat(idle);
    expect(launcher.status().preview).toBeNull();
    launcher.heartbeat({ ...idle, preview: null });
    expect(launcher.status().preview).toBeNull();
  });

  test("goes away with the program, as its commits do", () => {
    const { launcher, advance } = make();
    launcher.heartbeat({ ...idle, preview: refusal });
    advance(LAUNCHER_PRESENT_MS + 1);
    expect(launcher.status().preview).toBeNull();
  });

  test("open pages are told when it changes and not when it repeats", () => {
    const { launcher, changes } = make();
    launcher.heartbeat(idle);
    const before = changes();
    launcher.heartbeat({ ...idle, preview: refusal });
    expect(changes()).toBe(before + 1);
    launcher.heartbeat({ ...idle, preview: structuredClone(refusal) });
    expect(changes()).toBe(before + 1);
    launcher.heartbeat({ ...idle, preview: { ...refusal, action: "install", code: null } });
    expect(changes()).toBe(before + 2);
    launcher.heartbeat({
      ...idle,
      preview: {
        ...refusal,
        action: "install",
        code: null,
        remote: { ...refusal.remote, commit: "c".repeat(40) },
      },
    });
    expect(changes()).toBe(before + 3);
  });
});

const STARTED = "2026-12-12T10:00:00.000Z";
const working = (current: string | null, ...done: string[]): UpdateProgress => ({
  startedAt: STARTED,
  current,
  steps: done.map((name) => ({ name, state: "done" as const, ms: 10 })),
});
const updating = (progress?: UpdateProgress | null): LauncherReport => ({
  ...idle,
  phase: "updating",
  progress,
});

describe("the progress of an update that runs", () => {
  test("is kept with the report while the program updates, and is null for one that does not send it", () => {
    const { launcher } = make();
    launcher.heartbeat(updating(working("build", "pull")));
    expect(launcher.status().state).toBe("updating");
    expect(launcher.status().progress).toEqual(working("build", "pull"));
    launcher.heartbeat(updating());
    expect(launcher.status().progress).toBeNull();
    launcher.heartbeat(updating(null));
    expect(launcher.status().progress).toBeNull();
  });

  test("ends with the update: an idle report has none, even if it carries one", () => {
    const { launcher } = make();
    launcher.heartbeat(updating(working("build")));
    launcher.heartbeat({ ...idle, progress: working("build") });
    expect(launcher.status().progress).toBeNull();
    launcher.heartbeat(idle);
    expect(launcher.status().progress).toBeNull();
  });

  test("ends when the program is reported absent (it stopped reporting)", () => {
    const { launcher, advance } = make();
    launcher.heartbeat(updating(working("build", "pull")));
    advance(LAUNCHER_PRESENT_MS + 1);
    expect(launcher.status().state).toBe("absent");
    expect(launcher.status().progress).toBeNull();
  });

  test("open pages are told at each step and not when the same report repeats", () => {
    const { launcher, changes } = make();
    launcher.heartbeat(updating(working(null)));
    const before = changes();
    launcher.heartbeat(updating(working("pull")));
    expect(changes()).toBe(before + 1);
    launcher.heartbeat(updating(structuredClone(working("pull"))));
    expect(changes()).toBe(before + 1);
    launcher.heartbeat(updating(working(null, "pull")));
    expect(changes()).toBe(before + 2);
    launcher.heartbeat(updating(working("build", "pull")));
    expect(changes()).toBe(before + 3);
    launcher.heartbeat(updating(working("build", "pull")));
    expect(changes()).toBe(before + 3);
  });
});

describe("POST /api/launcher/heartbeat", () => {
  const token = "t".repeat(40);
  const body = { phase: "idle", head: HEAD, remoteHead: REMOTE, lastResult: null };
  function app(check: "on" | "off" = "on") {
    const { launcher } = make();
    const server = new Elysia().use(createLauncherRoutes(launcher, token, async () => check));
    const post = (headers: Record<string, string>, payload: unknown = body) =>
      server.handle(
        new Request("http://localhost/api/launcher/heartbeat", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(payload),
        }),
      );
    return { launcher, post, server };
  }

  test("answers 404 without the token, with a wrong one, and without the Bearer word", async () => {
    const { post, launcher } = app();
    expect((await post({})).status).toBe(404);
    expect((await post({ authorization: `Bearer ${"x".repeat(40)}` })).status).toBe(404);
    expect((await post({ authorization: token })).status).toBe(404);
    expect(launcher.present()).toBe(false);
  });

  test("a caller without the token cannot tell the route from a missing one, whatever it sends", async () => {
    const { post, launcher, server } = app();
    for (const payload of [{}, "not json at all", { phase: "idle" }, body])
      expect((await post({}, payload)).status).toBe(404);
    // A body that is not JSON at all gets the same answer as one that is.
    const raw = (headers: Record<string, string>) =>
      server.handle(
        new Request("http://localhost/api/launcher/heartbeat", {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: "{bad",
        }),
      );
    expect((await raw({})).status).toBe(404);
    expect((await raw({ authorization: `Bearer ${token}` })).status).toBe(422);
    expect(launcher.present()).toBe(false);
    expect((await post({ authorization: "Bearer nope" }, {})).status).toBe(404);
  });

  test("with the token it records the report and answers what to do and the check switch", async () => {
    const { post, launcher } = app("off");
    const res = await post({ authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ request: "none", check: "off" });
    expect(launcher.status()).toMatchObject({ state: "ready", head: HEAD });
    launcher.request("update");
    expect(await (await post({ authorization: `Bearer ${token}` })).json()).toEqual({
      request: "update",
      check: "off",
    });
  });

  test("a result of the current shape is accepted and kept whole, with its reason, steps and log tail", async () => {
    const { post, launcher } = app();
    const lastResult = newResult();
    const res = await post({ authorization: `Bearer ${token}` }, { ...body, lastResult });
    expect(res.status).toBe(200);
    expect(launcher.status().lastResult).toEqual(lastResult);
  });

  test("an unchanged result with its reason is accepted", async () => {
    const { post, launcher } = app();
    const lastResult = newResult({
      outcome: "unchanged",
      reason: { code: "UP_TO_DATE", text: "Already on the newest version." },
      steps: [],
    });
    expect((await post({ authorization: `Bearer ${token}` }, { ...body, lastResult })).status).toBe(
      200,
    );
    expect(launcher.status().lastResult?.outcome).toBe("unchanged");
  });

  test("a result of the older shape is accepted and read as the current one", async () => {
    const { post, launcher } = app();
    const res = await post(
      { authorization: `Bearer ${token}` },
      { ...body, lastResult: oldResult },
    );
    expect(res.status).toBe(200);
    expect(launcher.status().lastResult).toEqual({
      ...oldResult,
      reason: null,
      startedAt: oldResult.at,
      finishedAt: oldResult.at,
      steps: [],
      logTail: [],
    });
    const failed = app();
    await failed.post(
      { authorization: `Bearer ${token}` },
      { ...body, lastResult: { ...oldResult, outcome: "failed" } },
    );
    expect(failed.launcher.status().lastResult?.reason).toEqual({
      code: "UNKNOWN",
      text: "No reason was recorded for this update.",
    });
  });

  test("a result with an unknown reason code, a log tail of 61 lines, 21 steps or a long line is refused", async () => {
    const { post, launcher } = app();
    const auth = { authorization: `Bearer ${token}` };
    const refused = async (lastResult: unknown) =>
      (await post(auth, { ...body, lastResult })).status;
    expect(await refused(newResult({ reason: { code: "MADE_UP" as never, text: "x" } }))).toBe(422);
    expect(await refused(newResult({ logTail: Array.from({ length: 61 }, () => "line") }))).toBe(
      422,
    );
    expect(await refused(newResult({ logTail: ["x".repeat(321)] }))).toBe(422);
    expect(
      await refused(
        newResult({
          steps: Array.from({ length: 21 }, () => ({ name: "s", state: "done", ms: 1 })),
        }),
      ),
    ).toBe(422);
    expect(await refused(newResult({ reason: { code: "BUILD", text: "x".repeat(401) } }))).toBe(
      422,
    );
    expect(await refused({ ...newResult(), extra: 1 })).toBe(422);
    expect(await refused({ ...newResult(), outcome: "sleeping" })).toBe(422);
    // The limits themselves are fine.
    expect(
      await refused(
        newResult({
          logTail: Array.from({ length: 60 }, () => "x".repeat(320)),
          steps: Array.from({ length: 20 }, () => ({ name: "s", state: "done", ms: 86_400_000 })),
        }),
      ),
    ).toBe(200);
    expect(launcher.status().lastResult?.steps).toHaveLength(20);
  });

  test("a report with a preview is accepted and kept, one without it too, and a null one", async () => {
    const { post, launcher } = app();
    const auth = { authorization: `Bearer ${token}` };
    expect((await post(auth, { ...body, preview: refusal })).status).toBe(200);
    expect(launcher.status().preview).toEqual(refusal);
    expect((await post(auth, body)).status).toBe(200);
    expect(launcher.status().preview).toBeNull();
    expect((await post(auth, { ...body, preview: null })).status).toBe(200);
    // A date that is not known is null, and nothing is running before the first deploy.
    const first: UpdatePreview = {
      action: "install",
      code: null,
      running: null,
      remote: { commit: "d".repeat(40), date: null },
    };
    expect((await post(auth, { ...body, preview: first })).status).toBe(200);
    expect(launcher.status().preview).toEqual(first);
  });

  test("a preview with an action, a code, a source or a commit that is not one is refused", async () => {
    const { post, launcher } = app();
    const auth = { authorization: `Bearer ${token}` };
    const refused = async (preview: unknown) => (await post(auth, { ...body, preview })).status;
    expect(await refused({ ...refusal, action: "explode" })).toBe(422);
    expect(await refused({ ...refusal, code: "MADE_UP" })).toBe(422);
    expect(
      await refused({ ...refusal, running: { ...refusal.running, source: "somewhere" } }),
    ).toBe(422);
    expect(
      await refused({ ...refusal, remote: { ...refusal.remote, commit: "not a commit" } }),
    ).toBe(422);
    expect(
      await refused({ ...refusal, remote: { ...refusal.remote, commit: "B".repeat(40) } }),
    ).toBe(422);
    expect(await refused({ ...refusal, remote: { ...refusal.remote, date: "x".repeat(41) } })).toBe(
      422,
    );
    expect(await refused({ ...refusal, extra: 1 })).toBe(422);
    expect(await refused({ action: "none" })).toBe(422);
    expect(launcher.present()).toBe(false);
  });

  test("a report with progress is accepted and kept; one without it, and a null one, too", async () => {
    const { post, launcher } = app();
    const auth = { authorization: `Bearer ${token}` };
    const running = { ...body, phase: "updating" };
    expect((await post(auth, { ...running, progress: working("build", "pull") })).status).toBe(200);
    expect(launcher.status().progress).toEqual(working("build", "pull"));
    expect((await post(auth, running)).status).toBe(200);
    expect(launcher.status().progress).toBeNull();
    expect((await post(auth, { ...running, progress: null })).status).toBe(200);
    expect(launcher.status().progress).toBeNull();
    expect((await post(auth, { ...running, progress: working(null) })).status).toBe(200);
    expect(launcher.status().progress).toEqual(working(null));
  });

  test("progress with 21 steps, a long name, a bad state or an extra field is refused; the limits themselves are fine", async () => {
    const { post, launcher } = app();
    const auth = { authorization: `Bearer ${token}` };
    const running = { ...body, phase: "updating" };
    const refused = async (progress: unknown) =>
      (await post(auth, { ...running, progress })).status;
    const step = { name: "s", state: "done", ms: 1 };
    expect(await refused({ ...working("a"), steps: Array.from({ length: 21 }, () => step) })).toBe(
      422,
    );
    expect(await refused({ ...working("a"), steps: [{ ...step, name: "x".repeat(61) }] })).toBe(
      422,
    );
    expect(await refused({ ...working("x".repeat(61)) })).toBe(422);
    expect(await refused({ ...working("a"), steps: [{ ...step, state: "sleeping" }] })).toBe(422);
    expect(await refused({ ...working("a"), steps: [{ ...step, ms: -1 }] })).toBe(422);
    expect(await refused({ ...working("a"), startedAt: "x".repeat(41) })).toBe(422);
    expect(await refused({ ...working("a"), extra: 1 })).toBe(422);
    expect(await refused({ current: "a", steps: [] })).toBe(422);
    expect(launcher.present()).toBe(false);
    expect(
      await refused({
        startedAt: "x".repeat(40),
        current: "y".repeat(60),
        steps: Array.from({ length: 20 }, () => ({ ...step, name: "z".repeat(60) })),
      }),
    ).toBe(200);
    expect(launcher.status().progress?.steps).toHaveLength(20);
  });

  test("refuses a body that is not a report", async () => {
    const { post } = app();
    const auth = { authorization: `Bearer ${token}` };
    expect((await post(auth, { ...body, phase: "sleeping" })).status).toBe(422);
    expect((await post(auth, { ...body, head: "not a commit" })).status).toBe(422);
    expect((await post(auth, { phase: "idle" })).status).toBe(422);
    expect((await post(auth, { ...body, extra: 1 })).status).toBe(422);
  });
});
