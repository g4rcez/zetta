import { describe, expect, test } from "bun:test";
import { encodeData, TunnelEnd } from "@zetta/core/device-tunnel";
import { carrier } from "../../test-support/device-carrier";
import { createDeviceHub, type DeviceSocket } from "./hub";

function socket() {
  const sent: { id: string; method: string; params: Record<string, unknown> }[] = [];
  const s: DeviceSocket & { closed: number; sent: typeof sent } = {
    closed: 0,
    sent,
    send: (d) => void sent.push(JSON.parse(String(d))),
    close() {
      this.closed++;
    },
  };
  return s;
}
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code,
  );

describe("device hub", () => {
  test("a request goes to the device and its answer comes back by id", async () => {
    const hub = createDeviceHub({ newId: () => "r1" });
    const s = socket();
    hub.attach("d1", s);
    expect(hub.online("d1")).toBe(true);
    const call = hub.call("d1", "run", { command: "uname" });
    expect(s.sent).toEqual([{ id: "r1", method: "run", params: { command: "uname" } }]);
    hub.receive("d1", JSON.stringify({ id: "r1", result: { output: "Darwin", exitCode: 0 } }));
    expect(await call).toEqual({ output: "Darwin", exitCode: 0 });
  });

  test("a device that is not connected is unreachable", async () => {
    expect(await code(createDeviceHub().call("nobody", "run", {}))).toBe("UNREACHABLE");
  });

  test("an answer counts only from the device that was asked, and only once", async () => {
    const hub = createDeviceHub({ newId: () => "r1", timeoutMs: 40 });
    hub.attach("d1", socket());
    hub.attach("d2", socket());
    const call = hub.call("d1", "run", {});
    hub.receive("d2", JSON.stringify({ id: "r1", result: { output: "forged", exitCode: 0 } }));
    expect(await code(call)).toBe("SLOW");
    const again = hub.call("d1", "run", {});
    hub.receive("d1", "not json");
    hub.receive("d1", JSON.stringify({ result: "no id" }));
    expect(await code(again)).toBe("SLOW");
  });

  test("a refusal and an unsupported request keep their meaning", async () => {
    let n = 0;
    const hub = createDeviceHub({ newId: () => `r${++n}` });
    hub.attach("d1", socket());
    const denied = hub.call("d1", "run", {});
    hub.receive("d1", JSON.stringify({ id: "r1", error: { code: "DENIED" } }));
    expect(await code(denied)).toBe("DENIED");
    const unsupported = hub.call("d1", "put", {});
    hub.receive("d1", JSON.stringify({ id: "r2", error: { code: "UNSUPPORTED" } }));
    expect(await code(unsupported)).toBe("UNSUPPORTED");
    const other = hub.call("d1", "run", {});
    hub.receive("d1", JSON.stringify({ id: "r3", error: { code: "weird" } }));
    expect(await code(other)).toBe("UNAVAILABLE");
  });

  test("a request that takes too long fails, and so does one the caller cancels", async () => {
    const hub = createDeviceHub({ timeoutMs: 30 });
    hub.attach("d1", socket());
    expect(await code(hub.call("d1", "run", {}))).toBe("SLOW");
    const controller = new AbortController();
    const cancelled = hub.call("d1", "run", {}, { signal: controller.signal, timeoutMs: 5_000 });
    controller.abort();
    expect(await code(cancelled)).toBe("SLOW");
  });

  test("when the connection closes, what was waiting fails; a replaced connection closing late does not drop its successor", async () => {
    const hub = createDeviceHub({ timeoutMs: 5_000 });
    const first = socket();
    hub.attach("d1", first);
    const waiting = hub.call("d1", "run", {});
    const second = socket();
    hub.attach("d1", second);
    expect(first.closed).toBe(1);
    expect(await code(waiting)).toBe("UNREACHABLE");
    hub.detach("d1", first);
    expect(hub.online("d1")).toBe(true);
    const next = hub.call("d1", "run", {});
    hub.detach("d1", second);
    expect(hub.online("d1")).toBe(false);
    expect(await code(next)).toBe("UNREACHABLE");
  });

  test("dropping a device closes it and fails what was waiting as revoked", async () => {
    const hub = createDeviceHub({ timeoutMs: 5_000 });
    const s = socket();
    hub.attach("d1", s);
    const waiting = hub.call("d1", "run", {});
    hub.drop("d1");
    expect(s.closed).toBe(1);
    expect(hub.online("d1")).toBe(false);
    expect(await code(waiting)).toBe("REVOKED");
  });

  test("a socket that cannot send fails the request at once", async () => {
    const hub = createDeviceHub();
    hub.attach("d1", {
      send() {
        throw new Error("closed");
      },
      close() {},
    });
    expect(await code(hub.call("d1", "run", {}))).toBe("UNREACHABLE");
  });
});

const target = { host: "www.youtube.com", port: 443, bot: "ops", botId: "b1" };
const next = (end: TunnelEnd) => new Promise<string>((r) => end.once("data", (d) => r(String(d))));

describe("device hub: telling the person's computer something", () => {
  test("send reaches a connected device, and says false when there is none or the socket fails", () => {
    const hub = createDeviceHub();
    const a = socket();
    expect(hub.send("d1", "hello")).toBe(false);
    hub.attach("d1", a);
    expect(hub.send("d1", JSON.stringify({ type: "x" }))).toBe(true);
    expect(a.sent).toEqual([{ type: "x" } as never]);
    hub.attach("d2", {
      send() {
        throw new Error("closed");
      },
      close() {},
    });
    expect(hub.send("d2", "x")).toBe(false);
  });

  test("gone is heard when the current connection ends or the device is dropped, and not when a replaced one closes late", () => {
    const hub = createDeviceHub();
    const heard: string[] = [];
    const stop = hub.onGone((id) => void heard.push(id));
    const first = socket();
    const second = socket();
    hub.attach("d1", first);
    hub.attach("d1", second);
    // The first was replaced: its close arrives late and must not look like the device going away.
    expect(hub.detach("d1", first)).toBe(false);
    expect(heard).toEqual([]);
    expect(hub.detach("d1", second)).toBe(true);
    expect(heard).toEqual(["d1"]);
    // Nothing connected: detaching again, or dropping, says nothing.
    expect(hub.detach("d1", second)).toBe(false);
    hub.drop("d1");
    expect(heard).toEqual(["d1"]);
    hub.attach("d3", socket());
    hub.drop("d3");
    expect(heard).toEqual(["d1", "d3"]);
    stop();
    hub.attach("d4", socket());
    hub.drop("d4");
    expect(heard).toEqual(["d1", "d3"]);
  });

  test("a listener that throws does not keep the others from hearing, or the connection from ending", () => {
    const hub = createDeviceHub();
    const heard: string[] = [];
    hub.onGone(() => {
      throw new Error("bad listener");
    });
    hub.onGone((id) => void heard.push(id));
    const s = socket();
    hub.attach("d1", s);
    expect(hub.detach("d1", s)).toBe(true);
    expect(heard).toEqual(["d1"]);
    expect(hub.online("d1")).toBe(false);
  });
});

describe("device hub: connections for the server", () => {
  test("opens a connection through the computer and bytes go both ways", async () => {
    const hub = createDeviceHub();
    const c = carrier(hub, "d1");
    expect(hub.canTunnel("d1")).toBe(true);
    const end = await hub.openStream("d1", target);
    expect(c.opens).toEqual([target]);
    const reply = next(end);
    end.write("hello");
    expect(await reply).toBe("HELLO");
    expect(hub.streamCount("d1")).toBe(1);
    end.destroy();
    await Bun.sleep(5);
    expect(hub.streamCount("d1")).toBe(0);
  });

  test("a computer finishing its side ends what the server reads, and the server can finish its own: half-close", async () => {
    const hub = createDeviceHub();
    carrier(hub, "d1");
    const end = await hub.openStream("d1", target);
    const got: string[] = [];
    const finished = new Promise<void>((resolve) => end.on("end", () => resolve()));
    end.on("data", (d: Buffer) => got.push(String(d)));
    // The request is complete: the server's side ends, the computer answers and then ends its own.
    end.end("a complete request");
    await finished;
    expect(got.join("")).toBe("A COMPLETE REQUEST");
    await Bun.sleep(5);
    expect(hub.streamCount("d1")).toBe(0);
  });

  test("a big transfer in one direction arrives whole", async () => {
    const hub = createDeviceHub();
    carrier(hub, "d1");
    const end = await hub.openStream("d1", target);
    const size = 700_000;
    let got = 0;
    const done = new Promise<void>((resolve) =>
      end.on("data", (d: Buffer) => {
        got += d.length;
        if (got >= size) resolve();
      }),
    );
    end.write(Buffer.alloc(size, "a"));
    await done;
    expect(got).toBe(size);
    end.destroy();
  });

  test("a computer that did not offer connections, or is not connected, is unreachable", async () => {
    const hub = createDeviceHub();
    hub.attach("d1", socket());
    expect(hub.canTunnel("d1")).toBe(false);
    expect(await code(hub.openStream("d1", target))).toBe("UNREACHABLE");
    expect(await code(hub.openStream("nobody", target))).toBe("UNREACHABLE");
  });

  test("a refusal reaches the caller as a reason it can act on", async () => {
    for (const [refusal, expected] of [
      ["DENIED", "DENIED"],
      ["BLOCKED", "BLOCKED_URL"],
      ["PORT", "BLOCKED_URL"],
      ["CAP", "SLOW"],
      ["UNREACHABLE", "UNREACHABLE"],
    ] as const) {
      const hub = createDeviceHub();
      carrier(hub, "d1", refusal);
      expect(await code(hub.openStream("d1", target))).toBe(expected);
      expect(hub.streamCount("d1")).toBe(0);
    }
  });

  test("no answer in time fails, and frees the stream", async () => {
    const hub = createDeviceHub({ openTimeoutMs: 30 });
    const s = socket();
    hub.attach("d1", s);
    hub.receive("d1", JSON.stringify({ type: "hello", tunnel: true }));
    expect(await code(hub.openStream("d1", target))).toBe("SLOW");
    expect(hub.streamCount("d1")).toBe(0);
  });

  test("the connection dropping ends what it carried", async () => {
    const hub = createDeviceHub();
    const c = carrier(hub, "d1");
    const end = await hub.openStream("d1", target);
    const closed = new Promise<void>((r) => end.once("close", () => r()));
    hub.detach("d1", c.socket);
    await closed;
    expect(hub.streamCount("d1")).toBe(0);
    expect(hub.canTunnel("d1")).toBe(false);
  });

  test("revoking a computer ends what it carried and a pending open fails", async () => {
    const hub = createDeviceHub({ openTimeoutMs: 5_000 });
    const s = socket();
    hub.attach("d1", s);
    hub.receive("d1", JSON.stringify({ type: "hello", tunnel: true }));
    const opening = code(hub.openStream("d1", target));
    hub.drop("d1");
    expect(await opening).toBe("REVOKED");
  });

  test("answers about a stream count only from the computer that was asked", async () => {
    const hub = createDeviceHub();
    const asked = carrier(hub, "d1");
    hub.attach("d2", socket());
    hub.receive("d2", JSON.stringify({ type: "hello", tunnel: true }));
    const end = await hub.openStream("d1", target);
    const seen: string[] = [];
    end.on("data", (d: Buffer) => seen.push(String(d)));
    // Another computer sends data and a close for d1's stream number.
    const stream = [...asked.ends.keys()][0]!;
    hub.receive("d2", encodeData(stream, Buffer.from("forged")));
    hub.receive("d2", JSON.stringify({ type: "close", stream }));
    await Bun.sleep(10);
    expect(seen).toEqual([]);
    expect(hub.streamCount("d1")).toBe(1);
    end.destroy();
  });

  test("a new connection from the same computer must offer connections again", async () => {
    const hub = createDeviceHub();
    carrier(hub, "d1");
    hub.attach("d1", socket());
    expect(hub.canTunnel("d1")).toBe(false);
  });

  test("garbage is ignored", () => {
    const hub = createDeviceHub();
    carrier(hub, "d1");
    hub.receive("d1", new Uint8Array([1, 2]));
    hub.receive("d1", new Uint8Array(0));
    hub.receive("d1", JSON.stringify({ type: "opened", stream: 99 }));
    hub.receive("d1", JSON.stringify({ type: "credit", stream: "x", bytes: 5 }));
    expect(hub.streamCount("d1")).toBe(0);
  });
});
