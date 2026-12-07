import { connect as netConnect } from "node:net";
import { Duplex } from "node:stream";

/**
 * A connection to an address the app has already checked, as a Node stream.
 *
 * On Bun this uses Bun's own socket, not `node:net`: a `node:net` client in Bun cannot read after it has ended its own side, so a client
 * that sent its request and half-closed (the server passes that on as `end`) would lose the answer. Here `shutdown()` ends only the
 * writing side, and reading stops and resumes with the stream's own backpressure, so a large download is not held in memory.
 * It emits `connect` when it is open, and `error` when it cannot be.
 */
export function dialBun(ip: string, port: number): Duplex {
  let sock: Bun.Socket<undefined> | undefined;
  /** A write the socket took only part of: goes on when the socket drains. */
  let resumeWrite: (() => void) | undefined;
  let destroyed = false;

  const stream = new Duplex({
    allowHalfOpen: true,
    read() {
      sock?.resume();
    },
    write(chunk: Buffer, _encoding, done) {
      if (!sock) return done(new Error("not connected"));
      let rest: Uint8Array = chunk;
      const send = () => {
        if (destroyed || !sock) return done();
        const written = sock.write(rest);
        if (written >= rest.length) return done();
        rest = rest.subarray(Math.max(written, 0));
        resumeWrite = send;
      };
      send();
    },
    final(done) {
      // The writing side is finished; the answer can still arrive.
      try {
        sock?.shutdown();
      } catch {}
      done();
    },
    destroy(error, done) {
      destroyed = true;
      resumeWrite = undefined;
      try {
        sock?.terminate();
      } catch {}
      done(error);
    },
  });

  Bun.connect({
    hostname: ip,
    port,
    socket: {
      open(s) {
        sock = s;
        stream.emit("connect");
      },
      data(s, data) {
        if (!stream.push(Buffer.from(data))) s.pause();
      },
      drain() {
        const go = resumeWrite;
        resumeWrite = undefined;
        go?.();
      },
      close() {
        stream.push(null);
      },
      error(_s, e) {
        stream.destroy(e);
      },
      connectError(_s, e) {
        stream.destroy(e);
      },
    },
  }).catch((e: Error) => stream.destroy(e));
  return stream;
}

/** The way this program connects: Bun's own socket under Bun, Node's elsewhere. */
export const dial: (ip: string, port: number) => Duplex =
  typeof Bun === "undefined" ? (ip, port) => netConnect({ host: ip, port }) : dialBun;
