import {
  decodeData,
  encodeData,
  parseControl,
  TunnelEnd,
  type TunnelRefusal,
} from "@zetta/core/device-tunnel";
import { ComputerError } from "../computer/service";

/** The side of a device's open connection the hub needs. */
export type DeviceSocket = { send(data: string | Uint8Array): void; close(): void };

/** A connection a device is carrying for the server, seen from the server. */
type Stream = {
  deviceId: string;
  end: TunnelEnd;
  /** Settles the request to open it. */
  opened: {
    resolve(end: TunnelEnd): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
  } | null;
};

/** What the server tells the device about who is asking, so the person there can decide. */
export type TunnelTarget = { host: string; port: number; bot: string; botId: string };

type Pending = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  deviceId: string;
};

/**
 * The open connections of devices, and requests to them. A device connects to the server (so it works behind a router) and answers one
 * request at a time by id. One connection per device: a new one replaces the old. A request fails when the device is not connected, when it
 * answers with an error, when it takes too long, or when its connection closes first.
 */
export function createDeviceHub(
  options: { timeoutMs?: number; newId?: () => string; openTimeoutMs?: number } = {},
) {
  const {
    timeoutMs = 300_000,
    newId = () => crypto.randomUUID(),
    // The person at the computer may be asked first (they have 120 s to answer).
    openTimeoutMs = 135_000,
  } = options;
  const sockets = new Map<string, DeviceSocket>();
  /** Told when a device's current connection ends for any reason (it dropped, or it was revoked). */
  const gone = new Set<(deviceId: string) => void>();
  const tellGone = (deviceId: string) => {
    for (const listener of Array.from(gone))
      try {
        listener(deviceId);
      } catch {
        /* a listener that fails must not keep a connection from ending */
      }
  };
  const pending = new Map<string, Pending>();
  const streams = new Map<number, Stream>();
  /** Devices that said they carry connections for the server. */
  const tunnelling = new Set<string>();
  let nextStream = 1;

  const endStreams = (deviceId: string, error: Error) => {
    for (const [id, s] of streams)
      if (s.deviceId === deviceId) {
        streams.delete(id);
        if (s.opened) {
          clearTimeout(s.opened.timer);
          s.opened.reject(error);
        } else s.end.destroy();
      }
  };

  const failAll = (deviceId: string, error: Error) => {
    endStreams(deviceId, error);
    for (const [id, call] of pending)
      if (call.deviceId === deviceId) {
        clearTimeout(call.timer);
        pending.delete(id);
        call.reject(error);
      }
  };

  return {
    online: (deviceId: string) => sockets.has(deviceId),
    /** Hears when a device's current connection ends. Returns the function that stops it. */
    onGone(listener: (deviceId: string) => void): () => void {
      gone.add(listener);
      return () => void gone.delete(listener);
    },
    /** Sends text to a connected device, for what is not a request (an answer for the person's computer). False when it is not connected. */
    send(deviceId: string, data: string): boolean {
      const socket = sockets.get(deviceId);
      if (!socket) return false;
      try {
        socket.send(data);
        return true;
      } catch {
        return false;
      }
    },
    /** The computer is connected and offers to carry connections for the server. */
    canTunnel: (deviceId: string) => sockets.has(deviceId) && tunnelling.has(deviceId),
    onlineIds: () => [...sockets.keys()],
    attach(deviceId: string, socket: DeviceSocket) {
      const old = sockets.get(deviceId);
      sockets.set(deviceId, socket);
      tunnelling.delete(deviceId);
      if (old && old !== socket) {
        failAll(deviceId, new ComputerError("UNREACHABLE"));
        try {
          old.close();
        } catch {}
      }
    },
    /**
     * Only the connection that is current counts: a replaced one closing late must not drop its successor. Says whether it was the current
     * one (so the caller knows the device really went away).
     */
    detach(deviceId: string, socket: DeviceSocket): boolean {
      if (sockets.get(deviceId) !== socket) return false;
      sockets.delete(deviceId);
      tunnelling.delete(deviceId);
      failAll(deviceId, new ComputerError("UNREACHABLE"));
      tellGone(deviceId);
      return true;
    },
    /** Closes a device's connection (it was revoked). */
    drop(deviceId: string) {
      const socket = sockets.get(deviceId);
      if (!socket) return;
      sockets.delete(deviceId);
      tunnelling.delete(deviceId);
      failAll(deviceId, new ComputerError("REVOKED"));
      try {
        socket.close();
      } catch {}
      tellGone(deviceId);
    },
    /**
     * A message from a device: the answer to a request, or something about a tunnelled connection (control text or a data frame).
     * Anything else is ignored.
     */
    receive(deviceId: string, raw: string | Uint8Array) {
      if (typeof raw !== "string") {
        const frame = decodeData(raw);
        const stream = frame ? streams.get(frame.stream) : undefined;
        if (frame && stream && stream.deviceId === deviceId && !stream.opened)
          stream.end.receive(frame.bytes);
        return;
      }
      const control = parseControl(raw);
      if (control) {
        if (control.type === "hello") tunnelling.add(deviceId);
        else if (control.type !== "open") {
          const stream = streams.get(control.stream);
          if (!stream || stream.deviceId !== deviceId) return;
          if (control.type === "opened" && stream.opened) {
            clearTimeout(stream.opened.timer);
            const { resolve } = stream.opened;
            stream.opened = null;
            resolve(stream.end);
          } else if (control.type === "refused" && stream.opened) {
            clearTimeout(stream.opened.timer);
            streams.delete(control.stream);
            stream.opened.reject(new ComputerError(refusalCode(control.code)));
          } else if (control.type === "credit") stream.end.grant(control.bytes);
          else if (control.type === "end") {
            if (!stream.opened) stream.end.remoteEnded();
          } else if (control.type === "close") {
            streams.delete(control.stream);
            if (stream.opened) {
              clearTimeout(stream.opened.timer);
              stream.opened.reject(new ComputerError("UNREACHABLE"));
            } else stream.end.remoteClosed();
          }
        }
        return;
      }
      let message: { id?: unknown; result?: unknown; error?: unknown };
      try {
        message = JSON.parse(raw);
      } catch {
        return;
      }
      if (typeof message.id !== "string") return;
      const call = pending.get(message.id);
      // An answer counts only from the device that was asked.
      if (!call || call.deviceId !== deviceId) return;
      clearTimeout(call.timer);
      pending.delete(message.id);
      if (message.error !== undefined) {
        const code = (message.error as { code?: unknown } | null)?.code;
        call.reject(
          new ComputerError(
            code === "DENIED" ? "DENIED" : code === "UNSUPPORTED" ? "UNSUPPORTED" : "UNAVAILABLE",
          ),
        );
      } else call.resolve(message.result);
    },
    /**
     * Asks a computer to open a connection to a public host and answers the byte stream, once the person there has allowed it. Fails with
     * DENIED (refused or not allowed), BLOCKED_URL (not a public address or an allowed port), SLOW (the data cap, or no answer) or
     * UNREACHABLE (the computer is gone or could not connect).
     */
    openStream(deviceId: string, target: TunnelTarget, opts: { signal?: AbortSignal } = {}) {
      const socket = sockets.get(deviceId);
      if (!socket || !tunnelling.has(deviceId))
        return Promise.reject(new ComputerError("UNREACHABLE"));
      return new Promise<TunnelEnd>((resolve, reject) => {
        const stream = nextStream++;
        const send = (message: object) => {
          try {
            socket.send(JSON.stringify(message));
          } catch {}
        };
        const end = new TunnelEnd({
          data: (chunk) => {
            try {
              socket.send(encodeData(stream, chunk));
            } catch {
              end.destroy();
            }
          },
          credit: (bytes) => send({ type: "credit", stream, bytes }),
          end: () => send({ type: "end", stream }),
          close: () => {
            streams.delete(stream);
            send({ type: "close", stream });
          },
        });
        const timer = setTimeout(() => {
          streams.delete(stream);
          reject(new ComputerError("SLOW"));
          end.destroy();
        }, openTimeoutMs);
        streams.set(stream, {
          deviceId,
          end,
          opened: { resolve, reject, timer },
        });
        opts.signal?.addEventListener("abort", () => {
          const s = streams.get(stream);
          if (!s) return;
          if (s.opened) {
            clearTimeout(s.opened.timer);
            s.opened.reject(new ComputerError("SLOW"));
          }
          streams.delete(stream);
          end.destroy();
        });
        send({ type: "open", stream, ...target });
      });
    },
    /** Connections a computer is carrying now. */
    streamCount: (deviceId: string) =>
      [...streams.values()].filter((s) => s.deviceId === deviceId).length,
    call(
      deviceId: string,
      method: string,
      params: Record<string, unknown>,
      opts: { signal?: AbortSignal; timeoutMs?: number } = {},
    ): Promise<unknown> {
      const socket = sockets.get(deviceId);
      if (!socket) return Promise.reject(new ComputerError("UNREACHABLE"));
      return new Promise((resolve, reject) => {
        const id = newId();
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new ComputerError("SLOW"));
        }, opts.timeoutMs ?? timeoutMs);
        pending.set(id, { resolve, reject, timer, deviceId });
        opts.signal?.addEventListener("abort", () => {
          if (!pending.delete(id)) return;
          clearTimeout(timer);
          reject(new ComputerError("SLOW"));
        });
        try {
          socket.send(JSON.stringify({ id, method, params }));
        } catch {
          clearTimeout(timer);
          pending.delete(id);
          reject(new ComputerError("UNREACHABLE"));
        }
      });
    },
  };
}

/** What a refusal from the computer is for the caller. */
function refusalCode(code: TunnelRefusal): ComputerError["code"] {
  if (code === "BLOCKED" || code === "PORT") return "BLOCKED_URL";
  if (code === "CAP" || code === "BUSY") return "SLOW";
  if (code === "UNREACHABLE") return "UNREACHABLE";
  return "DENIED";
}

export type DeviceHub = ReturnType<typeof createDeviceHub>;
