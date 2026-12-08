import { orderText, type EngineReason } from "@zetta/core/device-owner";
import { uuidv7 } from "@zetta/core/uuid";

import type { DeviceHub } from "./hub";
import type { OwnerChannel } from "./owner-channel";

/** How a bot's engine ended on a computer: its exit code, or why it never ran or was stopped. */
export type EngineEnd = { code: number | null; reason?: EngineReason };

/** A bot's engine running on a computer, shaped like the child process the server starts for a bot on its own host. */
export type DeviceProcess = {
  /** What the engine printed on stdout; it closes when the engine ends. */
  stdout: ReadableStream<Uint8Array>;
  /** What it said on stderr (bounded by the computer). */
  stderr: ReadableStream<Uint8Array>;
  /** How it ended. Never rejects. */
  exited: Promise<EngineEnd>;
  /** Asks the computer to stop it. */
  kill(): void;
};

/** Why a bot cannot run on its computer right now: the person's own words, for what they can do about it. */
export class EngineUnavailable extends Error {
  constructor(readonly why: "offline" | "off" | "not_installed" | "refused" | "busy" | "failed") {
    super(why);
  }
}

type Live = {
  deviceId: string;
  out: ReadableStreamDefaultController<Uint8Array>;
  err: ReadableStreamDefaultController<Uint8Array>;
  finish(end: EngineEnd): void;
  done: boolean;
};

/**
 * Starting a bot's engine on one of the person's computers and carrying what it prints back. The computer is the authority on whether it
 * runs (its switch, its own check of the arguments); this side only refuses what cannot work: a computer that is not connected, or that
 * has not said it runs bots. A computer can speak only for the runs it was given, and a run ends with its connection.
 */
export function createDeviceEngines(deps: {
  hub: Pick<DeviceHub, "online" | "send">;
  owner: Pick<OwnerChannel, "setEngines" | "botRuns">;
}) {
  const { hub, owner } = deps;
  const live = new Map<string, Live>();
  const encoder = new TextEncoder();

  owner.setEngines({
    out(deviceId, id, stream, data) {
      const run = live.get(id);
      // Only the computer the run was given to may speak for it.
      if (!run || run.deviceId !== deviceId || run.done) return;
      try {
        (stream === "out" ? run.out : run.err).enqueue(encoder.encode(data));
      } catch {
        /* the reader went away */
      }
    },
    end(deviceId, notice) {
      const run = live.get(notice.id);
      if (!run || run.deviceId !== deviceId) return;
      run.finish({ code: notice.code, ...(notice.reason && { reason: notice.reason }) });
    },
    gone(deviceId) {
      for (const run of Array.from(live.values()))
        if (run.deviceId === deviceId) run.finish({ code: null, reason: "failed" });
    },
  });

  return {
    /** Whether the computer is connected and says it runs the person's bots now. */
    available: (deviceId: string): boolean => hub.online(deviceId) && owner.botRuns(deviceId),
    /**
     * Starts Claude Code on the computer with these arguments (the computer vets them). Throws `EngineUnavailable` when it cannot even be
     * asked. `signal` stops the run: the computer is told, and the streams close.
     */
    start(input: {
      deviceId: string;
      botId: string;
      args: string[];
      signal?: AbortSignal;
    }): DeviceProcess {
      if (!hub.online(input.deviceId)) throw new EngineUnavailable("offline");
      if (!owner.botRuns(input.deviceId)) throw new EngineUnavailable("off");
      const id = uuidv7();
      let out!: ReadableStreamDefaultController<Uint8Array>;
      let err!: ReadableStreamDefaultController<Uint8Array>;
      const stdout = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
      const stderr = new ReadableStream<Uint8Array>({ start: (c) => void (err = c) });
      let finish!: (end: EngineEnd) => void;
      const exited = new Promise<EngineEnd>((resolve) => (finish = resolve));
      const run: Live = {
        deviceId: input.deviceId,
        out,
        err,
        done: false,
        finish(end) {
          if (run.done) return;
          run.done = true;
          live.delete(id);
          input.signal?.removeEventListener("abort", kill);
          try {
            out.close();
          } catch {}
          try {
            err.close();
          } catch {}
          finish(end);
        },
      };
      const kill = () => {
        if (run.done) return;
        hub.send(input.deviceId, orderText({ type: "engine_cancel", id }));
        // The computer answers with the end; if it cannot, the run still ends here.
        setTimeout(() => run.finish({ code: null, reason: "cancelled" }), 3_000).unref?.();
      };
      live.set(id, run);
      const sent = hub.send(
        input.deviceId,
        orderText({ type: "engine_start", id, botId: input.botId, args: input.args }),
      );
      if (!sent) {
        live.delete(id);
        throw new EngineUnavailable("offline");
      }
      if (input.signal?.aborted) kill();
      else input.signal?.addEventListener("abort", kill, { once: true });
      return { stdout, stderr, exited, kill };
    },
    /** How many engines run now (for the tests and the server page). */
    count: () => live.size,
  };
}
export type DeviceEngines = ReturnType<typeof createDeviceEngines>;
