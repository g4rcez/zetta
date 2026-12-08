import { CANVAS_CLOSE, type CanvasServerMessage } from "@zetta/core/canvas";
import { describe, expect, test } from "bun:test";
import {
  backoff,
  BACKOFF_MS,
  createCanvasLive,
  type LiveStatus,
  type SocketLike,
} from "./canvas-live";

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  closedByUs = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closedByUs = true;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  say(message: unknown) {
    this.onmessage?.({ data: typeof message === "string" ? message : JSON.stringify(message) });
  }
  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

function setup() {
  const sockets: FakeSocket[] = [];
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const statuses: LiveStatus[] = [];
  const messages: CanvasServerMessage[] = [];
  const live = createCanvasLive({
    url: () => "ws://test/api/canvases/c/live",
    onMessage: (m) => void messages.push(m),
    onStatus: (s) => void statuses.push(s),
    deps: {
      socket: (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s;
      },
      setTimeout: (run, ms) => {
        const t = { run, ms, live: true };
        timers.push(t);
        return t;
      },
      clearTimeout: (h) =>
        void (
          (h as { live: boolean } | undefined)?.live === true &&
          ((h as { live: boolean }).live = false)
        ),
      random: () => 0.5,
    },
  });
  const fire = () => {
    const t = timers.find((x) => x.live)!;
    t.live = false;
    t.run();
  };
  return { live, sockets, timers, statuses, messages, fire };
}

describe("the socket of a board", () => {
  test("opens, delivers what the server says, and sends what the person does", () => {
    const { live, sockets, statuses, messages } = setup();
    expect(live.status()).toBe("connecting");
    // Nothing goes out before the socket is open.
    expect(live.send({ type: "cursor", x: 1, y: 2 })).toBe(false);
    sockets[0]!.open();
    // It starts as "connecting", which `status()` says; only a change is reported.
    expect(statuses).toEqual(["open"]);
    expect(live.send({ type: "cursor", x: 1, y: 2 })).toBe(true);
    expect(JSON.parse(sockets[0]!.sent[0]!)).toEqual({ type: "cursor", x: 1, y: 2 });
    sockets[0]!.say({ type: "reload" });
    expect(messages).toEqual([{ type: "reload" }]);
    // What is not one of the server's frames is ignored.
    sockets[0]!.say("not json");
    sockets[0]!.onmessage?.({ data: new ArrayBuffer(2) });
    expect(messages).toHaveLength(1);
  });

  test("after a drop it opens again, waiting longer each time, and starts over once it is open", () => {
    const { live, sockets, timers, fire } = setup();
    sockets[0]!.open();
    sockets[0]!.drop(1006);
    expect(live.status()).toBe("reconnecting");
    expect(timers[0]!.ms).toBe(backoff(0, 0.5));
    fire();
    sockets[1]!.drop(1006);
    expect(timers[1]!.ms).toBe(backoff(1, 0.5));
    expect(timers[1]!.ms).toBeGreaterThan(timers[0]!.ms);
    fire();
    sockets[2]!.open();
    expect(live.status()).toBe("open");
    sockets[2]!.drop(1006);
    expect(timers[2]!.ms).toBe(backoff(0, 0.5));
  });

  test("the wait has a ceiling and a little jitter", () => {
    expect(backoff(20, 0.5)).toBe(BACKOFF_MS.max);
    expect(backoff(0, 0)).toBeLessThan(backoff(0, 1));
    expect(backoff(0, 0.5)).toBe(BACKOFF_MS.first);
  });

  test("told to reopen (its access changed), it does so at once", () => {
    const { sockets, timers, fire } = setup();
    sockets[0]!.open();
    sockets[0]!.drop(CANVAS_CLOSE.reopen);
    expect(timers[0]!.ms).toBeLessThan(BACKOFF_MS.first);
    fire();
    expect(sockets).toHaveLength(2);
  });

  test("told it has no access, it stops for good", () => {
    const { live, sockets, timers } = setup();
    sockets[0]!.drop(CANVAS_CLOSE.noAccess);
    expect(live.status()).toBe("denied");
    expect(timers.filter((t) => t.live)).toHaveLength(0);
    expect(sockets).toHaveLength(1);
  });

  test("closing it by hand stops the retries and ignores a late close from the old socket", () => {
    const { live, sockets, timers, statuses } = setup();
    sockets[0]!.open();
    sockets[0]!.drop(1006);
    live.close();
    expect(timers.filter((t) => t.live)).toHaveLength(0);
    expect(statuses.at(-1)).toBe("closed");
    expect(sockets).toHaveLength(1);
    // A socket that closes after being replaced does not start a second connection.
    const second = setup();
    second.sockets[0]!.open();
    second.live.close();
    second.sockets[0]!.drop(1000);
    expect(second.timers.filter((t) => t.live)).toHaveLength(0);
  });
});
