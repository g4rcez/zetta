import type { DeviceNotice } from "@zetta/core/device-owner";
import { describe, expect, test } from "bun:test";
import type { ActiveActor } from "../identity/access";
import type { RunSink } from "../devices/owner-channel";
import type { ServerRun } from "./server-runner";
import { createTerminal, TerminalError, type RunEvent, TERMINAL_LIMITS } from "./service";

const DEVICE = "0192f0a0-1111-7000-8000-000000000001";
const OTHER_DEVICE = "0192f0a0-2222-7000-8000-000000000002";
const me = { userId: "u1", isAdmin: false } as ActiveActor;
const you = { userId: "u2", isAdmin: false } as ActiveActor;

type View = { id: string; online: boolean; ownerAccess: boolean };

function setup(
  options: {
    views?: View[];
    where?: "container" | "host" | null;
    limits?: Parameters<typeof createTerminal>[0]["limits"];
  } = {},
) {
  let clock = 1_000_000;
  const sent: { deviceId: string; message: Record<string, unknown> }[] = [];
  const audits: Record<string, unknown>[] = [];
  let sink!: RunSink;
  let gone: (id: string) => void = () => {};
  let sendWorks = true;
  const serverRuns: {
    command: string;
    signal: AbortSignal;
    finish(r: ServerRun): void;
    fail(error: Error): void;
  }[] = [];
  const terminal = createTerminal({
    db: {
      insert: () => ({ values: async (v: Record<string, unknown>) => void audits.push(v) }),
    } as never,
    hub: {
      send: (deviceId, data) =>
        sendWorks ? (sent.push({ deviceId, message: JSON.parse(data) }), true) : false,
      onGone: (fn) => ((gone = fn), () => {}),
    },
    owner: { setRuns: (s) => (sink = s) },
    devices: {
      list: async () =>
        (options.views ?? [{ id: DEVICE, online: true, ownerAccess: true }]) as never,
    },
    server: {
      where: () => (options.where === undefined ? "container" : options.where),
      run: (command, signal) =>
        new Promise<ServerRun>((resolve, reject) => {
          signal.addEventListener("abort", () =>
            resolve({ status: "cancelled", exitCode: null, output: "", truncated: false }),
          );
          serverRuns.push({ command, signal, finish: resolve, fail: reject });
        }),
    },
    now: () => clock,
    ...(options.limits && { limits: options.limits }),
  });
  const collect = async (actor: ActiveActor, id: string) => {
    const events: RunEvent[] = [];
    for await (const e of terminal.follow(actor, id)) events.push(e);
    return events;
  };
  const end = (id: string, over: Partial<Extract<DeviceNotice, { type: "run_end" }>> = {}) =>
    sink.end(DEVICE, { type: "run_end", id, exitCode: 0, truncated: false, ...over });
  return {
    terminal,
    sent,
    audits,
    serverRuns,
    sink: () => sink,
    gone: (id: string) => gone(id),
    collect,
    end,
    breakSend: () => (sendWorks = false),
    tick: (ms: number) => (clock += ms),
  };
}
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: TerminalError) => `${e.code}${e.detail ? `:${e.detail}` : ""}`,
  );
const device = `device:${DEVICE}`;

describe("starting a command", () => {
  test("a request that is not a command is refused", async () => {
    const s = setup();
    for (const bad of [
      { target: "elsewhere", command: "ls" },
      { target: "device:nope", command: "ls" },
      { target: "server", command: "  " },
      { target: "server", command: "x".repeat(2_001) },
      { target: "server", command: "a\0b" },
    ])
      expect(await code(s.terminal.start(me, bad))).toBe("INVALID");
  });

  test("a command that deletes, uses root or sends mail needs the confirmation, and names why", async () => {
    const s = setup();
    expect(await code(s.terminal.start(me, { target: device, command: "sudo rm x" }))).toBe(
      "NEEDS_CONFIRM:rm, sudo",
    );
    expect(s.sent).toEqual([]);
    expect(
      await code(s.terminal.start(me, { target: device, command: "rm x", confirm: "guarded" })),
    ).toBe("ok");
    expect(s.sent[0]!.message).toMatchObject({
      type: "run_start",
      command: "rm x",
      confirmed: true,
    });
  });

  test("an ordinary command is sent unconfirmed", async () => {
    const s = setup();
    await s.terminal.start(me, { target: device, command: "ls" });
    expect(s.sent[0]!.message).toMatchObject({
      type: "run_start",
      command: "ls",
      confirmed: false,
    });
    expect(s.sent[0]!.deviceId).toBe(DEVICE);
  });

  test("a computer that is not the person's, not connected, or not taking commands cannot be used", async () => {
    expect(
      await code(setup({ views: [] }).terminal.start(me, { target: device, command: "ls" })),
    ).toBe("NOT_FOUND");
    expect(
      await code(
        setup({ views: [{ id: DEVICE, online: false, ownerAccess: true }] }).terminal.start(me, {
          target: device,
          command: "ls",
        }),
      ),
    ).toBe("UNAVAILABLE:offline");
    expect(
      await code(
        setup({ views: [{ id: DEVICE, online: true, ownerAccess: false }] }).terminal.start(me, {
          target: device,
          command: "ls",
        }),
      ),
    ).toBe("UNAVAILABLE:off");
  });

  test("a computer whose connection cannot send is unavailable, and the failed start does not count as running", async () => {
    const s = setup({ limits: { concurrent: 1 } });
    s.breakSend();
    expect(await code(s.terminal.start(me, { target: device, command: "ls" }))).toBe(
      "UNAVAILABLE:offline",
    );
    expect(await code(s.terminal.start(me, { target: "server", command: "ls" }))).toBe("ok");
  });

  test("a person has only so many running, others' do not count, and an ended one makes room", async () => {
    const s = setup({ limits: { concurrent: 2 } });
    const a = await s.terminal.start(me, { target: device, command: "a" });
    await s.terminal.start(me, { target: device, command: "b" });
    expect(await code(s.terminal.start(me, { target: device, command: "c" }))).toBe("BUSY");
    expect(await code(s.terminal.start(you, { target: "server", command: "c" }))).toBe("ok");
    s.end(a.runId);
    expect(await code(s.terminal.start(me, { target: device, command: "c" }))).toBe("ok");
  });

  test("the server has nowhere to run when no runner may", async () => {
    const s = setup({ where: null });
    expect(await code(s.terminal.start(me, { target: "server", command: "ls" }))).toBe(
      "UNAVAILABLE:server",
    );
    expect(s.terminal.serverWhere()).toBeNull();
  });
});

describe("what a run keeps and tells", () => {
  test("output is kept from the start for whoever reads, then the end", async () => {
    const s = setup();
    const { runId } = await s.terminal.start(me, { target: device, command: "ls" });
    s.sink().output(DEVICE, runId, "one\n");
    s.sink().output(DEVICE, runId, "two\n");
    s.end(runId, { exitCode: 3 });
    const events = await s.collect(me, runId);
    expect(events).toEqual([
      { type: "chunk", text: "one\n" },
      { type: "chunk", text: "two\n" },
      { type: "end", status: "done", exitCode: 3, truncated: false },
    ]);
    expect(await s.collect(me, runId)).toEqual(events);
  });

  test("a reader already waiting gets what comes next", async () => {
    const s = setup();
    const { runId } = await s.terminal.start(me, { target: device, command: "ls" });
    const reading = s.collect(me, runId);
    await Bun.sleep(5);
    s.sink().output(DEVICE, runId, "late\n");
    await Bun.sleep(5);
    s.end(runId);
    expect((await reading).map((e) => e.type)).toEqual(["chunk", "end"]);
  });

  test("a reader that goes away stops without an end, and the run goes on", async () => {
    const s = setup();
    const { runId } = await s.terminal.start(me, { target: device, command: "ls" });
    const controller = new AbortController();
    const seen: RunEvent[] = [];
    const reading = (async () => {
      for await (const e of s.terminal.follow(me, runId, controller.signal)) seen.push(e);
    })();
    await Bun.sleep(5);
    controller.abort();
    await reading;
    expect(seen).toEqual([]);
    s.end(runId);
    expect((await s.collect(me, runId)).at(-1)).toMatchObject({ type: "end", status: "done" });
  });

  test("only the person who started a run can read or stop it", async () => {
    const s = setup();
    const { runId } = await s.terminal.start(me, { target: device, command: "ls" });
    expect(() => s.terminal.follow(you, runId)).toThrow(TerminalError);
    expect(() => s.terminal.cancel(you, runId)).toThrow(TerminalError);
    expect(() => s.terminal.follow(me, "no-such-run")).toThrow(TerminalError);
  });

  test("the server keeps only so much of what a run prints, and says it was cut", async () => {
    const s = setup({ limits: { bufferChars: 10 } });
    const { runId } = await s.terminal.start(me, { target: device, command: "yes" });
    s.sink().output(DEVICE, runId, "123456");
    s.sink().output(DEVICE, runId, "7890ABCDEF");
    s.sink().output(DEVICE, runId, "more");
    s.end(runId);
    const events = await s.collect(me, runId);
    expect(
      events
        .filter((e) => e.type === "chunk")
        .map((e) => (e as { text: string }).text)
        .join(""),
    ).toBe("1234567890");
    expect(events.at(-1)).toMatchObject({ type: "end", truncated: true });
  });

  test("a computer's own cut of the output is passed on", async () => {
    const s = setup();
    const { runId } = await s.terminal.start(me, { target: device, command: "yes" });
    s.end(runId, { truncated: true });
    expect((await s.collect(me, runId)).at(-1)).toMatchObject({ truncated: true });
  });
});

describe("how a run ends", () => {
  test("a computer that refuses says why", async () => {
    const s = setup();
    const { runId } = await s.terminal.start(me, { target: device, command: "ls" });
    s.end(runId, { exitCode: null, refused: "off" });
    expect((await s.collect(me, runId)).at(-1)).toMatchObject({
      status: "refused",
      refused: "off",
    });
  });

  test("a command stopped by the person is cancelled, and one stopped by anything else is stopped", async () => {
    const s = setup();
    const a = await s.terminal.start(me, { target: device, command: "a" });
    const b = await s.terminal.start(me, { target: device, command: "b" });
    s.terminal.cancel(me, a.runId);
    expect(s.sent.at(-1)!.message).toEqual({ type: "run_cancel", id: a.runId });
    s.end(a.runId, { exitCode: null });
    s.end(b.runId, { exitCode: null });
    expect((await s.collect(me, a.runId)).at(-1)).toMatchObject({
      status: "cancelled",
      exitCode: null,
    });
    expect((await s.collect(me, b.runId)).at(-1)).toMatchObject({
      status: "stopped",
      exitCode: null,
    });
  });

  test("a computer that does not answer a Stop is taken to have stopped after a few seconds", async () => {
    const s = setup({ limits: { cancelGraceMs: 30 } });
    const { runId } = await s.terminal.start(me, { target: device, command: "a" });
    s.terminal.cancel(me, runId);
    const events = await s.collect(me, runId);
    expect(events.at(-1)).toMatchObject({ status: "cancelled" });
  });

  test("a command that never reports is given up on", async () => {
    const s = setup({ limits: { deviceMs: 30 } });
    const { runId } = await s.terminal.start(me, { target: device, command: "a" });
    expect((await s.collect(me, runId)).at(-1)).toMatchObject({ status: "stopped" });
  });

  test("a computer that goes away ends only its own commands, as unreachable", async () => {
    const s = setup({
      views: [
        { id: DEVICE, online: true, ownerAccess: true },
        { id: OTHER_DEVICE, online: true, ownerAccess: true },
      ],
    });
    const a = await s.terminal.start(me, { target: device, command: "a" });
    const b = await s.terminal.start(me, { target: `device:${OTHER_DEVICE}`, command: "b" });
    s.gone(DEVICE);
    expect((await s.collect(me, a.runId)).at(-1)).toMatchObject({ status: "unreachable" });
    s.sink().end(OTHER_DEVICE, { type: "run_end", id: b.runId, exitCode: 0, truncated: false });
    expect((await s.collect(me, b.runId)).at(-1)).toMatchObject({ status: "done" });
  });

  test("a computer cannot speak for another's run, nor end it", async () => {
    const s = setup();
    const { runId } = await s.terminal.start(me, { target: device, command: "a" });
    s.sink().output(OTHER_DEVICE, runId, "FORGED");
    s.sink().end(OTHER_DEVICE, { type: "run_end", id: runId, exitCode: 0, truncated: false });
    s.sink().output(DEVICE, "unknown-run", "x");
    s.end(runId);
    const events = await s.collect(me, runId);
    expect(JSON.stringify(events)).not.toContain("FORGED");
    expect(events).toHaveLength(1);
  });

  test("whatever arrives after the end is ignored", async () => {
    const s = setup();
    const { runId } = await s.terminal.start(me, { target: device, command: "a" });
    s.end(runId, { exitCode: 1 });
    s.sink().output(DEVICE, runId, "after");
    s.end(runId, { exitCode: 0 });
    expect(await s.collect(me, runId)).toEqual([
      { type: "end", status: "done", exitCode: 1, truncated: false },
    ]);
  });
});

describe("on the server", () => {
  test("its output comes all at once, with the exit code", async () => {
    const s = setup();
    const { runId } = await s.terminal.start(me, { target: "server", command: "echo hi" });
    s.serverRuns[0]!.finish({
      status: "failed",
      exitCode: 2,
      output: "hi\nbad\n",
      truncated: false,
    });
    expect(await s.collect(me, runId)).toEqual([
      { type: "chunk", text: "hi\nbad\n" },
      { type: "end", status: "done", exitCode: 2, truncated: false },
    ]);
  });

  test("Stop aborts it, and a timeout from the runner is a stop", async () => {
    const s = setup();
    const a = await s.terminal.start(me, { target: "server", command: "sleep 9" });
    s.terminal.cancel(me, a.runId);
    expect(s.serverRuns[0]!.signal.aborted).toBe(true);
    expect((await s.collect(me, a.runId)).at(-1)).toMatchObject({ status: "cancelled" });
    const b = await s.terminal.start(me, { target: "server", command: "sleep 9" });
    s.serverRuns[1]!.finish({
      status: "timeout",
      exitCode: null,
      output: "partial",
      truncated: true,
    });
    expect((await s.collect(me, b.runId)).at(-1)).toMatchObject({
      status: "stopped",
      truncated: true,
    });
  });

  test("a runner that cannot start ends the run as failed, with nothing printed", async () => {
    const s = setup();
    const { runId } = await s.terminal.start(me, { target: "server", command: "ls" });
    s.serverRuns[0]!.fail(new Error("no container engine"));
    expect(await s.collect(me, runId)).toEqual([
      { type: "end", status: "failed", exitCode: null, truncated: false },
    ]);
    await Bun.sleep(10);
    expect(s.audits.map((r) => r.outcome)).toEqual(["failed"]);
  });

  test("a run that outlasts the server's own limit is stopped", async () => {
    const s = setup({ limits: { serverMs: 30 } });
    const { runId } = await s.terminal.start(me, { target: "server", command: "sleep 9" });
    expect((await s.collect(me, runId)).at(-1)).toMatchObject({ status: "stopped" });
    expect(s.serverRuns[0]!.signal.aborted).toBe(true);
  });
});

describe("keeping runs", () => {
  test("a finished run can be read for a while, then it is gone", async () => {
    const s = setup({ limits: { keepMs: 1_000 } });
    const a = await s.terminal.start(me, { target: device, command: "a" });
    s.end(a.runId);
    s.tick(500);
    await s.terminal.start(me, { target: device, command: "b" });
    expect(() => s.terminal.follow(me, a.runId)).not.toThrow();
    s.tick(2_000);
    await s.terminal.start(me, { target: device, command: "c" });
    expect(() => s.terminal.follow(me, a.runId)).toThrow(TerminalError);
  });

  test("only the newest few finished runs of a person are kept", async () => {
    const s = setup({ limits: { keepRuns: 2, concurrent: 10 } });
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const { runId } = await s.terminal.start(me, { target: device, command: `c${i}` });
      s.end(runId);
      s.tick(10);
      ids.push(runId);
    }
    await s.terminal.start(me, { target: device, command: "next" });
    expect(() => s.terminal.follow(me, ids[0]!)).toThrow(TerminalError);
    expect(() => s.terminal.follow(me, ids[1]!)).toThrow(TerminalError);
    expect(() => s.terminal.follow(me, ids[2]!)).not.toThrow();
    expect(() => s.terminal.follow(me, ids[3]!)).not.toThrow();
  });
});

describe("the record", () => {
  test("says where each ran and how it ended, never what was said", async () => {
    const s = setup();
    const a = await s.terminal.start(me, { target: device, command: "echo SECRET-TOKEN" });
    s.end(a.runId);
    const b = await s.terminal.start(me, { target: "server", command: "echo SECRET-TOKEN" });
    s.serverRuns[0]!.finish({
      status: "ok",
      exitCode: 0,
      output: "SECRET-TOKEN",
      truncated: false,
    });
    await s.collect(me, b.runId);
    await Bun.sleep(10);
    expect(s.audits.map((r) => [r.outcome, r.detail, r.subjectId])).toEqual([
      ["ok", "run:device", DEVICE],
      ["ok", "run:server", "server"],
    ]);
    expect(JSON.stringify(s.audits)).not.toContain("SECRET-TOKEN");
  });
});

test("the limits are the documented ones", () => {
  expect(TERMINAL_LIMITS.concurrent).toBe(3);
  expect(TERMINAL_LIMITS.deviceMs).toBeGreaterThan(10 * 60_000);
});
