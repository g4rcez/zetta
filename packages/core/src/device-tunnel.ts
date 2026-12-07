import { Duplex } from "node:stream";

/**
 * The tunnel a paired computer carries for its server: the server asks the computer to open a connection to a public host, and bytes
 * flow both ways over the device's one WebSocket. Control messages are JSON text; data is a binary frame `[kind u8][stream u32 BE][bytes]`.
 *
 * Server -> computer: `open` (stream, host, port, bot, botId), `credit`, `end`, `close`.
 * Computer -> server: `hello` (tunnel offered), `opened`, `refused` (code), `credit`, `end`, `close`.
 *
 * `end` says "no more bytes from me" and leaves the other direction open: a client that has sent its request and half-closes still gets
 * the whole answer. `close` ends the connection in both directions at once (it was destroyed, or both sides have finished).
 *
 * Each direction has a window of WINDOW bytes: the sender stops when it is used up and goes on when the receiver, having handed the bytes
 * on, sends a `credit`. One big download therefore never fills memory on either side.
 */

/** Bytes a sender may have in flight on one stream before it must wait for credit. */
export const WINDOW = 256 * 1024;
/** The most a single data frame carries. */
export const MAX_FRAME = 16 * 1024;
/** The only ports a computer opens for the server: plain web traffic. */
export const TUNNEL_PORTS: readonly number[] = [80, 443];
export const FRAME_DATA = 1;

export type TunnelRefusal = "DENIED" | "BLOCKED" | "PORT" | "CAP" | "UNREACHABLE" | "BUSY";
const REFUSALS: readonly string[] = ["DENIED", "BLOCKED", "PORT", "CAP", "UNREACHABLE", "BUSY"];
export const refusalOf = (code: unknown): TunnelRefusal =>
  typeof code === "string" && REFUSALS.includes(code) ? (code as TunnelRefusal) : "DENIED";

export type TunnelOpen = {
  type: "open";
  stream: number;
  host: string;
  port: number;
  bot: string;
  botId: string;
};
export type TunnelControl =
  | TunnelOpen
  | { type: "hello"; tunnel: true }
  | { type: "opened"; stream: number }
  | { type: "refused"; stream: number; code: TunnelRefusal }
  | { type: "credit"; stream: number; bytes: number }
  | { type: "end"; stream: number }
  | { type: "close"; stream: number };

export function encodeData(stream: number, bytes: Uint8Array): Buffer {
  const frame = Buffer.allocUnsafe(5 + bytes.length);
  frame[0] = FRAME_DATA;
  frame.writeUInt32BE(stream >>> 0, 1);
  frame.set(bytes, 5);
  return frame;
}

/** A data frame's stream and payload, or null when the bytes are not one. */
export function decodeData(raw: Uint8Array): { stream: number; bytes: Buffer } | null {
  if (raw.length < 5 || raw[0] !== FRAME_DATA) return null;
  const buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  return { stream: buf.readUInt32BE(1), bytes: buf.subarray(5) };
}

/** A control message from the other end, or null when it is not one (or is malformed). */
export function parseControl(raw: unknown): TunnelControl | null {
  let m: unknown = raw;
  if (typeof raw === "string") {
    try {
      m = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!m || typeof m !== "object") return null;
  const c = m as Record<string, unknown>;
  const stream = c.stream;
  const isStream = typeof stream === "number" && Number.isInteger(stream) && stream >= 0;
  switch (c.type) {
    case "hello":
      return c.tunnel === true ? { type: "hello", tunnel: true } : null;
    case "open":
      return isStream &&
        typeof c.host === "string" &&
        typeof c.port === "number" &&
        Number.isInteger(c.port)
        ? {
            type: "open",
            stream,
            host: c.host.slice(0, 253),
            port: c.port,
            bot: typeof c.bot === "string" ? c.bot.slice(0, 80) : "a bot",
            botId: typeof c.botId === "string" ? c.botId.slice(0, 64) : "",
          }
        : null;
    case "opened":
    case "end":
    case "close":
      return isStream ? { type: c.type, stream } : null;
    case "refused":
      return isStream ? { type: "refused", stream, code: refusalOf(c.code) } : null;
    case "credit":
      return isStream && typeof c.bytes === "number" && c.bytes > 0 && c.bytes <= WINDOW * 4
        ? { type: "credit", stream, bytes: Math.floor(c.bytes) }
        : null;
    default:
      return null;
  }
}

export type TunnelIo = {
  data(chunk: Uint8Array): void;
  credit(bytes: number): void;
  /** This side will send no more bytes (the other direction stays open). */
  end(): void;
  close(): void;
};

/**
 * One end of a tunnelled connection as a normal Node stream: pipe a socket into it and out of it. Writes wait for the other end's credit;
 * what arrives is credited back once it has been read, so a slow reader slows the far sender instead of growing a buffer. Each direction
 * finishes on its own (`end`), the way a socket's does; when both have, or when one end is destroyed, the connection is closed.
 */
export class TunnelEnd extends Duplex {
  private window = WINDOW;
  private unblock: (() => void) | undefined;
  private owed = 0;
  private closeSent = false;
  private endSent = false;
  private gone = false;

  constructor(private readonly io: TunnelIo) {
    super({ allowHalfOpen: true, readableHighWaterMark: MAX_FRAME * 2 });
  }

  override _write(chunk: Buffer, _encoding: string, done: (error?: Error | null) => void) {
    let offset = 0;
    const pump = () => {
      while (offset < chunk.length) {
        if (this.destroyed || this.gone) return done();
        if (this.window <= 0) {
          this.unblock = pump;
          return;
        }
        const n = Math.min(MAX_FRAME, this.window, chunk.length - offset);
        this.window -= n;
        this.io.data(chunk.subarray(offset, offset + n));
        offset += n;
      }
      done();
    };
    pump();
  }

  override _read() {
    this.flushCredit();
  }

  /** Everything this side meant to send has been sent: the far end is told, and can still send its own answer. */
  override _final(done: (error?: Error | null) => void) {
    if (!this.closeSent && !this.endSent) {
      this.endSent = true;
      try {
        this.io.end();
      } catch {}
    }
    done();
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void) {
    this.sendClose();
    const unblock = this.unblock;
    this.unblock = undefined;
    unblock?.();
    done(error);
  }

  private sendClose() {
    if (this.closeSent) return;
    this.closeSent = true;
    try {
      this.io.close();
    } catch {}
  }

  private flushCredit() {
    if (this.owed <= 0 || this.destroyed) return;
    const bytes = this.owed;
    this.owed = 0;
    try {
      this.io.credit(bytes);
    } catch {}
  }

  /** Bytes from the far end. */
  receive(chunk: Buffer) {
    if (this.destroyed) return;
    this.owed += chunk.length;
    // An honest sender never has more than one window of bytes that were not credited back. One that does is not waiting for credit: the
    // connection ends here instead of growing a buffer without bound.
    if (this.owed > WINDOW + MAX_FRAME) return void this.destroy();
    if (this.push(chunk)) this.flushCredit();
  }

  /** Credit from the far end: more may be sent. */
  grant(bytes: number) {
    this.window = Math.min(this.window + bytes, WINDOW * 2);
    const unblock = this.unblock;
    this.unblock = undefined;
    unblock?.();
  }

  /** The far end will send no more: what it sent is read first, then reading ends. Writing is still possible. */
  remoteEnded() {
    this.push(null);
  }

  /** The far end closed the whole connection: what it sent is read first, then this end finishes. */
  remoteClosed() {
    this.closeSent = true;
    this.gone = true;
    this.push(null);
    // A far end that closed will not read what is still waiting to be written: let that write finish.
    const unblock = this.unblock;
    this.unblock = undefined;
    unblock?.();
    // Nothing more will be read from the far end, and it will not read what is written: this side is finished too.
    if (!this.writableEnded) this.end();
  }
}
