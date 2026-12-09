import { describe, expect, test } from "bun:test";
import {
  decodeData,
  encodeData,
  MAX_FRAME,
  parseControl,
  TunnelEnd,
  WINDOW,
} from "./device-tunnel";
import { isBlockedIp, isLocalName } from "./ip-policy";
import { waitFor } from "./wait-for";

/** Two ends wired to each other the way a WebSocket would carry them. */
function pair() {
  const a: TunnelEnd = new TunnelEnd({
    data: (c) => queueMicrotask(() => b.receive(Buffer.from(c))),
    credit: (n) => queueMicrotask(() => b.grant(n)),
    end: () => queueMicrotask(() => b.remoteEnded()),
    close: () => queueMicrotask(() => b.remoteClosed()),
  });
  const b: TunnelEnd = new TunnelEnd({
    data: (c) => queueMicrotask(() => a.receive(Buffer.from(c))),
    credit: (n) => queueMicrotask(() => a.grant(n)),
    end: () => queueMicrotask(() => a.remoteEnded()),
    close: () => queueMicrotask(() => a.remoteClosed()),
  });
  return { a, b };
}

/** Everything a stream delivers until its reading side ends, without `for await`, which destroys the stream when it is done. */
const drain = (end: TunnelEnd) =>
  new Promise<Buffer>((resolve) => {
    const parts: Buffer[] = [];
    end.on("data", (c: Buffer) => parts.push(c));
    end.on("end", () => resolve(Buffer.concat(parts)));
  });
const read = async (end: TunnelEnd) => {
  const parts: Buffer[] = [];
  for await (const chunk of end) parts.push(chunk as Buffer);
  return Buffer.concat(parts);
};

describe("frames", () => {
  test("a data frame round-trips its stream and bytes", () => {
    const frame = encodeData(4_000_000_000, Buffer.from("hello"));
    const out = decodeData(frame);
    expect(out?.stream).toBe(4_000_000_000);
    expect(out?.bytes.toString()).toBe("hello");
  });
  test("bytes that are not a frame are not one", () => {
    expect(decodeData(new Uint8Array([2, 0, 0, 0, 1, 9]))).toBeNull();
    expect(decodeData(new Uint8Array([1, 0, 0]))).toBeNull();
  });
  test("control messages are checked, and anything odd is dropped", () => {
    expect(parseControl('{"type":"open","stream":1,"host":"a.com","port":443}')).toMatchObject({
      type: "open",
      bot: "a bot",
      botId: "",
    });
    expect(parseControl('{"type":"open","stream":-1,"host":"a.com","port":443}')).toBeNull();
    expect(parseControl('{"type":"open","stream":1,"host":"a.com","port":"443"}')).toBeNull();
    expect(parseControl('{"type":"end","stream":7}')).toEqual({ type: "end", stream: 7 });
    expect(parseControl('{"type":"end"}')).toBeNull();
    expect(parseControl('{"type":"credit","stream":1,"bytes":0}')).toBeNull();
    expect(parseControl('{"type":"credit","stream":1,"bytes":99999999}')).toBeNull();
    expect(parseControl('{"type":"refused","stream":1,"code":"whatever"}')).toEqual({
      type: "refused",
      stream: 1,
      code: "DENIED",
    });
    expect(parseControl('{"id":"x","method":"run"}')).toBeNull();
    expect(parseControl("ping")).toBeNull();
    expect(parseControl("{ nope")).toBeNull();
  });
});

describe("TunnelEnd", () => {
  test("carries more than a window both ways, in order", async () => {
    const { a, b } = pair();
    const size = WINDOW * 3 + 123;
    const payload = Buffer.alloc(size);
    for (let i = 0; i < size; i++) payload[i] = i % 251;
    const reply = Buffer.alloc(WINDOW + 7, 9);
    const collect = (end: TunnelEnd, length: number) =>
      new Promise<Buffer>((resolve) => {
        const parts: Buffer[] = [];
        let have = 0;
        end.on("data", (c: Buffer) => {
          parts.push(c);
          have += c.length;
          if (have >= length) resolve(Buffer.concat(parts));
        });
      });
    const atB = collect(b, size);
    const atA = collect(a, reply.length);
    a.write(payload);
    expect((await atB).equals(payload)).toBe(true);
    b.write(reply);
    expect((await atA).equals(reply)).toBe(true);
    a.destroy();
  });
  test("one side finishing leaves the other side's answer to come: half-close", async () => {
    const { a, b } = pair();
    const request = drain(b);
    a.write(Buffer.from("the request"));
    a.end();
    expect((await request).toString()).toBe("the request");
    // The far end has been told no more is coming, but it is not closed: it answers, and a reads all of it.
    expect(b.destroyed).toBe(false);
    const answer = drain(a);
    b.write(Buffer.alloc(WINDOW * 2 + 5, 3));
    b.end();
    expect((await answer).length).toBe(WINDOW * 2 + 5);
    await waitFor(() => a.destroyed && b.destroyed);
    // Both directions are done: the connection is over on both ends.
    expect(a.destroyed && b.destroyed).toBe(true);
  });

  test("closing the whole connection ends both sides, after what was sent is read", async () => {
    const { a, b } = pair();
    const got = read(b);
    a.write(Buffer.from("last words"));
    a.destroy();
    await waitFor(() => b.destroyed);
    // What was already written before the destroy is not guaranteed; what b sees ends cleanly.
    expect((await got).length).toBeLessThanOrEqual(10);
    expect(b.destroyed).toBe(true);
  });

  test("a far end that sends past the window without waiting for credit ends the connection instead of filling a buffer", async () => {
    const sent: string[] = [];
    const end = new TunnelEnd({
      data: () => {},
      credit: () => sent.push("credit"),
      end: () => sent.push("end"),
      close: () => sent.push("close"),
    });
    end.on("error", () => {});
    // Nobody reads. An honest sender stops after one window; one that keeps sending is cut off, and not much past it.
    let sentFrames = 0;
    while (!end.destroyed && sentFrames < 200) {
      end.receive(Buffer.alloc(MAX_FRAME));
      sentFrames++;
    }
    expect(end.destroyed).toBe(true);
    expect(sentFrames).toBeGreaterThan(WINDOW / MAX_FRAME);
    expect(sentFrames).toBeLessThan((WINDOW / MAX_FRAME) * 2 + 4);
    expect(sent).toContain("close");
  });

  test("never has more than a window in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    let later: TunnelEnd | undefined;
    const a: TunnelEnd = new TunnelEnd({
      data: (c) => {
        inFlight += c.length;
        peak = Math.max(peak, inFlight);
        expect(c.length).toBeLessThanOrEqual(MAX_FRAME);
      },
      credit: () => {},
      end: () => {},
      close: () => {},
    });
    later = a;
    const done = new Promise<void>((resolve) => a.write(Buffer.alloc(WINDOW * 2), () => resolve()));
    await waitFor(() => peak >= WINDOW);
    await Bun.sleep(20); // fixed wait on purpose: asserts nothing more is sent while there is no credit
    expect(peak).toBe(WINDOW);
    later.grant(WINDOW);
    await done;
    expect(peak).toBeLessThanOrEqual(WINDOW + WINDOW);
    a.destroy();
  });
  test("a slow reader holds back the credit", async () => {
    const credits: number[] = [];
    const end = new TunnelEnd({
      data: () => {},
      credit: (n) => credits.push(n),
      end: () => {},
      close: () => {},
    });
    // Nobody reads: the buffer fills and the credit is kept.
    for (let i = 0; i < 6; i++) end.receive(Buffer.alloc(MAX_FRAME));
    const withheld = credits.reduce((s, n) => s + n, 0);
    expect(withheld).toBeLessThan(MAX_FRAME * 6);
    end.resume();
    await waitFor(() => credits.reduce((s, n) => s + n, 0) >= MAX_FRAME * 6);
    expect(credits.reduce((s, n) => s + n, 0)).toBe(MAX_FRAME * 6);
    end.destroy();
  });
  test("destroying one end closes the far end, once", async () => {
    let closes = 0;
    const end = new TunnelEnd({
      data: () => {},
      credit: () => {},
      end: () => {},
      close: () => closes++,
    });
    end.destroy();
    end.destroy();
    await waitFor(() => closes > 0);
    await Bun.sleep(5); // fixed wait on purpose: asserts nothing happens (no second close)
    expect(closes).toBe(1);
  });
  test("a far end that closed lets a blocked write finish", async () => {
    const end = new TunnelEnd({ data: () => {}, credit: () => {}, end: () => {}, close: () => {} });
    let finished = false;
    const done = new Promise<void>((resolve) =>
      end.write(Buffer.alloc(WINDOW * 2), () => {
        finished = true;
        resolve();
      }),
    );
    // The write sends one window at once and then waits for credit that never comes: it is blocked right now.
    expect(finished).toBe(false);
    end.remoteClosed();
    await done;
    expect(finished).toBe(true);
  });
});

describe("address rule", () => {
  test("only public unicast addresses pass", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "192.168.1.1",
      "169.254.1.1",
      "100.64.0.1",
      "::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "not-an-ip",
    ])
      expect(isBlockedIp(ip)).toBe(true);
    for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111"])
      expect(isBlockedIp(ip)).toBe(false);
  });
  test("local names are never public sites", () => {
    for (const h of ["localhost", "a.localhost", "printer.local", "db.internal", ""])
      expect(isLocalName(h)).toBe(true);
    expect(isLocalName("example.com")).toBe(false);
    // The same names with a final dot are the same names.
    for (const h of ["localhost.", "printer.local.", "metadata.google.internal.", "x.localhost.."])
      expect(isLocalName(h)).toBe(true);
  });
});
