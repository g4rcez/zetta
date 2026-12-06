import { describe, expect, test } from "bun:test";
import { Elysia } from "elysia";
import { LAUNCHER_PRESENT_MS } from "@zetta/core/update-check";
import { createLauncher, LauncherError, type LauncherReport } from "./launcher";
import { createLauncherRoutes } from "./routes";

const HEAD = "a".repeat(40);
const REMOTE = "b".repeat(40);
const idle: LauncherReport = { phase: "idle", head: HEAD, remoteHead: REMOTE, lastResult: null };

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
    const lastResult = {
      outcome: "done" as const,
      from: "aaaaaaa",
      to: "bbbbbbb",
      at: "2026-12-06T10:00:00.000Z",
      logFile: "update.log",
    };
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

  test("refuses a body that is not a report", async () => {
    const { post } = app();
    const auth = { authorization: `Bearer ${token}` };
    expect((await post(auth, { ...body, phase: "sleeping" })).status).toBe(422);
    expect((await post(auth, { ...body, head: "not a commit" })).status).toBe(422);
    expect((await post(auth, { phase: "idle" })).status).toBe(422);
    expect((await post(auth, { ...body, extra: 1 })).status).toBe(422);
  });
});
