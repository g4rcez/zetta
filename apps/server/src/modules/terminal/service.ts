import { OWNER_LIMITS, orderText } from "@zetta/core/device-owner";
import { guardedWords } from "@zetta/core/guarded-words";
import { uuidv7 } from "@zetta/core/uuid";
import { tenant, type Database } from "@zetta/db";
import type { DeviceHub } from "../devices/hub";
import type { OwnerChannel } from "../devices/owner-channel";
import type { DeviceService } from "../devices/service";
import { audit, type AuditOutcome } from "../features/audit";
import type { ActiveActor } from "../identity/access";
import type { ServerRunner } from "./server-runner";

export class TerminalError extends Error {
  constructor(
    readonly code: "INVALID" | "NOT_FOUND" | "NEEDS_CONFIRM" | "BUSY" | "UNAVAILABLE",
    /** What the person needs to know: which words need the confirmation, or why the computer cannot be used. */
    readonly detail?: string,
  ) {
    super(code);
  }
}

/**
 * How a run ended. `done`: it ran to its own end (whatever its exit code). `cancelled`: the person stopped it. `stopped`: it was stopped
 * by something else (out of time). `refused`: the computer would not run it. `unreachable`: the computer went away. `failed`: it could not
 * be run at all.
 */
export type RunStatus = "done" | "cancelled" | "stopped" | "refused" | "unreachable" | "failed";
export type RunEvent =
  | { type: "chunk"; text: string }
  | {
      type: "end";
      status: RunStatus;
      exitCode: number | null;
      truncated: boolean;
      refused?: "off" | "needs_confirm" | "busy";
    };

export const TERMINAL_LIMITS = {
  /** Commands one person has running at once, over every computer and the server. */
  concurrent: 3,
  /** What the server keeps of one run's output, and for how long a finished run can still be read. */
  bufferChars: 1024 * 1024,
  keepMs: 10 * 60_000,
  keepRuns: 20,
  /** The computer stops a command after ten minutes itself; the server gives up a little after, in case it never says. */
  deviceMs: 10 * 60_000 + 30_000,
  serverMs: 130_000,
  /** After a Stop, how long the computer has to say the command ended before the server ends it. */
  cancelGraceMs: 5_000,
} as const;

type Target = { kind: "server" } | { kind: "device"; deviceId: string };
type Run = {
  id: string;
  userId: string;
  /** The person's workspace, when the request knows one: the audit row is written there even when a timer or a socket ends the run. */
  workspaceId: string | undefined;
  target: Target;
  chunks: string[];
  chars: number;
  truncated: boolean;
  end: Extract<RunEvent, { type: "end" }> | null;
  endedAt: number;
  stopRequested: boolean;
  abort: AbortController;
  timers: ReturnType<typeof setTimeout>[];
  waiters: Set<() => void>;
};

const TARGET = /^(server|device:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))$/i;
const OUTCOME: Record<RunStatus, AuditOutcome> = {
  done: "ok",
  cancelled: "cancelled",
  stopped: "timeout",
  refused: "denied",
  unreachable: "failed",
  failed: "failed",
};

/**
 * Commands the person starts themselves from any signed-in device, on one of their computers (it runs there, as them, in their home folder)
 * or in the server's sandbox. A computer only accepts them while its own switch for the other devices is on, and asks again for a guarded
 * command; this service checks the same things first so the person hears why at once. A run lives in this process: its output is kept for
 * a few minutes so a page that reconnects reads it from the start, and is never stored. The audit trail records where it ran and how it ended,
 * never the command (it may hold a secret).
 */
export function createTerminal(deps: {
  db: Pick<Database, "insert">;
  hub: Pick<DeviceHub, "send" | "onGone">;
  owner: Pick<OwnerChannel, "setRuns">;
  devices: Pick<DeviceService, "list">;
  server: Pick<ServerRunner, "where" | "run">;
  now?: () => number;
  limits?: Partial<{ -readonly [K in keyof typeof TERMINAL_LIMITS]: number }>;
}) {
  const { db, hub, owner, devices, server, now = Date.now } = deps;
  const limit = { ...TERMINAL_LIMITS, ...deps.limits };
  const runs = new Map<string, Run>();

  const running = (userId: string) =>
    [...runs.values()].filter((r) => r.userId === userId && !r.end).length;
  const wake = (run: Run) => {
    for (const waiter of Array.from(run.waiters)) waiter();
  };
  const push = (run: Run, text: string) => {
    if (run.end || !text) return;
    const room = limit.bufferChars - run.chars;
    if (room <= 0) return void (run.truncated = true);
    const piece = text.length > room ? text.slice(0, room) : text;
    if (piece.length < text.length) run.truncated = true;
    run.chars += piece.length;
    run.chunks.push(piece);
    wake(run);
  };
  function finish(
    run: Run,
    status: RunStatus,
    extra: {
      exitCode?: number | null;
      refused?: "off" | "needs_confirm" | "busy";
      truncated?: boolean;
    } = {},
  ) {
    if (run.end) return;
    for (const t of run.timers) clearTimeout(t);
    run.timers = [];
    run.endedAt = now();
    run.end = {
      type: "end",
      status,
      exitCode: extra.exitCode ?? null,
      truncated: run.truncated || extra.truncated === true,
      ...(extra.refused && { refused: extra.refused }),
    };
    wake(run);
    // The workspace is the run's own: this can be a timer or a socket, outside any request.
    const record = () =>
      audit(db, run.userId, {
        kind: "connection",
        outcome: OUTCOME[status],
        subjectId: run.target.kind === "device" ? run.target.deviceId : "server",
        detail: run.target.kind === "device" ? "run:device" : "run:server",
      });
    void (run.workspaceId ? tenant.run(run.workspaceId, record) : record()).catch(() => {});
  }
  /** Old finished runs go, so a person who runs many does not fill the memory of the server. */
  function prune() {
    const cutoff = now() - limit.keepMs;
    const finished = [...runs.values()].filter((r) => r.end).sort((a, b) => a.endedAt - b.endedAt);
    for (const r of finished) if (r.endedAt < cutoff) runs.delete(r.id);
    const perUser = new Map<string, Run[]>();
    for (const r of finished.filter((x) => runs.has(x.id)))
      perUser.set(r.userId, [...(perUser.get(r.userId) ?? []), r]);
    for (const list of perUser.values())
      for (const r of list.slice(0, Math.max(0, list.length - limit.keepRuns))) runs.delete(r.id);
  }

  // What a computer says about the commands it was told to run. It may speak only for its own.
  owner.setRuns({
    output(deviceId, id, chunk) {
      const run = runs.get(id);
      if (run && run.target.kind === "device" && run.target.deviceId === deviceId) push(run, chunk);
    },
    end(deviceId, notice) {
      const run = runs.get(notice.id);
      if (!run || run.target.kind !== "device" || run.target.deviceId !== deviceId) return;
      if (notice.refused) return finish(run, "refused", { refused: notice.refused });
      if (notice.exitCode === null)
        return finish(run, run.stopRequested ? "cancelled" : "stopped", {
          truncated: notice.truncated,
        });
      finish(run, "done", { exitCode: notice.exitCode, truncated: notice.truncated });
    },
  });
  hub.onGone((deviceId) => {
    for (const run of runs.values())
      if (!run.end && run.target.kind === "device" && run.target.deviceId === deviceId)
        finish(run, "unreachable");
  });

  const own = (actor: ActiveActor, id: string) => {
    const run = runs.get(id);
    if (!run || run.userId !== actor.userId) throw new TerminalError("NOT_FOUND");
    return run;
  };

  return {
    /** Where a command can run on the server's side right now: a container, the host (when allowed), or nowhere. */
    serverWhere: () => server.where(),

    async start(
      actor: ActiveActor,
      input: { target: string; command: string; confirm?: "guarded" | undefined },
    ): Promise<{ runId: string }> {
      const command = input.command;
      const match = TARGET.exec(input.target);
      if (
        !match ||
        !command.trim() ||
        command.length > OWNER_LIMITS.command ||
        command.includes("\0")
      )
        throw new TerminalError("INVALID");
      const guarded = guardedWords(command);
      if (guarded.length && input.confirm !== "guarded")
        throw new TerminalError("NEEDS_CONFIRM", guarded.join(", "));
      prune();
      if (running(actor.userId) >= limit.concurrent) throw new TerminalError("BUSY");

      // The person's own workspace, from who they are; the request's ambient one only when the actor does not say.
      const workspaceId = actor.workspaceId ?? tenant.current();
      const id = uuidv7();
      const target: Target = match[2]
        ? { kind: "device", deviceId: match[2].toLowerCase() }
        : { kind: "server" };
      const run: Run = {
        id,
        userId: actor.userId,
        workspaceId,
        target,
        chunks: [],
        chars: 0,
        truncated: false,
        end: null,
        endedAt: 0,
        stopRequested: false,
        abort: new AbortController(),
        timers: [],
        waiters: new Set(),
      };

      if (target.kind === "device") {
        const view = (await devices.list(actor.userId)).find((d) => d.id === target.deviceId);
        if (!view) throw new TerminalError("NOT_FOUND");
        if (!view.online) throw new TerminalError("UNAVAILABLE", "offline");
        if (!view.ownerAccess) throw new TerminalError("UNAVAILABLE", "off");
        runs.set(id, run);
        const sent = hub.send(
          target.deviceId,
          orderText({ type: "run_start", id, command, confirmed: input.confirm === "guarded" }),
        );
        if (!sent) {
          runs.delete(id);
          throw new TerminalError("UNAVAILABLE", "offline");
        }
        run.timers.push(setTimeout(() => finish(run, "stopped"), limit.deviceMs));
        return { runId: id };
      }

      if (!server.where()) throw new TerminalError("UNAVAILABLE", "server");
      runs.set(id, run);
      run.timers.push(
        setTimeout(() => {
          run.abort.abort();
          finish(run, "stopped");
        }, limit.serverMs),
      );
      void server.run(command, run.abort.signal).then(
        (r) => {
          push(run, r.output);
          if (r.status === "cancelled") finish(run, "cancelled", { truncated: r.truncated });
          else if (r.status === "timeout") finish(run, "stopped", { truncated: r.truncated });
          else finish(run, "done", { exitCode: r.exitCode, truncated: r.truncated });
        },
        () => finish(run, "failed"),
      );
      return { runId: id };
    },

    /**
     * What a run printed, from its start, and then as it prints, until it ends. Many readers are fine (a page that reconnects reads it all
     * again). Stops when `signal` aborts.
     */
    follow(actor: ActiveActor, id: string, signal?: AbortSignal): AsyncGenerator<RunEvent> {
      // Checked now, not on the first read: a run that is not this person's fails at once, before any stream is opened.
      const run = own(actor, id);
      return (async function* () {
        let next = 0;
        for (;;) {
          while (next < run.chunks.length)
            yield { type: "chunk" as const, text: run.chunks[next++]! };
          if (run.end) return void (yield run.end);
          if (signal?.aborted) return;
          await new Promise<void>((resolve) => {
            const done = () => {
              run.waiters.delete(done);
              signal?.removeEventListener("abort", done);
              resolve();
            };
            run.waiters.add(done);
            signal?.addEventListener("abort", done, { once: true });
          });
        }
      })();
    },

    /** Asks a run to stop. A computer that does not say it ended within a few seconds is taken to have gone. */
    cancel(actor: ActiveActor, id: string): void {
      const run = own(actor, id);
      if (run.end) return;
      run.stopRequested = true;
      if (run.target.kind === "server") {
        run.abort.abort();
        return;
      }
      hub.send(run.target.deviceId, orderText({ type: "run_cancel", id }));
      run.timers.push(setTimeout(() => finish(run, "cancelled"), limit.cancelGraceMs));
    },
  };
}
export type Terminal = ReturnType<typeof createTerminal>;
