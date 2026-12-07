import { afterEach, describe, expect, test } from "bun:test";
import { connect, createServer, type Server } from "node:net";
import { carrier } from "../../test-support/device-carrier";
import { createDeviceHub } from "../devices/hub";
import { createEgressGateway, type EgressGateway, type LeaseInput } from "./gateway";

const servers: Server[] = [];
let gateway: EgressGateway | undefined;
afterEach(() => {
  gateway?.close();
  gateway = undefined;
  for (const s of servers.splice(0)) s.close();
});

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code,
  );

/** Talks to the lease's proxy like a client would: raw bytes in, everything that comes back out. */
function viaProxy(leaseUrl: string, head: string, later?: string, authHeader?: string) {
  const u = new URL(leaseUrl);
  const auth =
    authHeader ??
    `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64")}\r\n`;
  return new Promise<string>((resolve) => {
    const c = connect({ host: u.hostname, port: Number(u.port) });
    let out = "";
    c.on("data", (d) => {
      out += d.toString("latin1");
      if (later && out.includes("200 Connection Established")) {
        c.write(later);
        later = undefined;
      }
    });
    c.on("close", () => resolve(out));
    c.on("error", () => resolve(out));
    c.write(head.replace("\r\n\r\n", `\r\n${auth}\r\n`));
    setTimeout(() => c.destroy(), 400);
  });
}
const CONNECT = (target: string) => `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`;
const device = (extra: Partial<LeaseInput> = {}): LeaseInput => ({
  via: { kind: "device", deviceId: "d1" },
  bot: "ops",
  botId: "b1",
  ...extra,
});

function setup() {
  const hub = createDeviceHub({ openTimeoutMs: 500 });
  const c = carrier(hub, "d1");
  const g = createEgressGateway({ hub });
  gateway = g;
  return { hub, c, g };
}

describe("egress gateway through a paired computer", () => {
  test("a client behind the lease's URL reaches a site through the computer, and the computer is told who asked", async () => {
    const { c, g } = setup();
    const lease = await g.lease(device());
    expect(lease.url).toMatch(/^http:\/\/lease:[\w-]+@127\.0\.0\.1:\d+$/);
    const out = await viaProxy(lease.url, CONNECT("www.youtube.com:443"), "hello");
    expect(out).toContain("200 Connection Established");
    expect(out).toContain("HELLO");
    expect(c.opens).toEqual([{ host: "www.youtube.com", port: 443, bot: "ops", botId: "b1" }]);
  });

  test("a client that has sent its request and half-closes still gets the whole answer", async () => {
    const { g } = setup();
    const lease = await g.lease(device());
    const u = new URL(lease.url);
    const auth = Buffer.from(`${u.username}:${u.password}`).toString("base64");
    // A client on Bun's own socket, which can half-close and still read (node:net in Bun cannot).
    const got = await new Promise<string>((resolve) => {
      let out = "";
      let sent = false;
      void Bun.connect({
        hostname: u.hostname,
        port: Number(u.port),
        socket: {
          open(s) {
            s.write(
              `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
            );
          },
          data(s, d) {
            out += Buffer.from(d).toString("latin1");
            if (!sent && out.includes("200 Connection Established")) {
              sent = true;
              // The request is complete: this side is finished, but the answer is still to come.
              s.write("a request that is complete");
              s.shutdown();
            }
          },
          close() {
            resolve(out);
          },
          error() {
            resolve(out);
          },
        },
      });
      setTimeout(() => resolve(out), 2_000);
    });
    expect(got).toContain("A REQUEST THAT IS COMPLETE");
  });

  test("plain http goes through too, in origin form", async () => {
    const { c, g } = setup();
    const lease = await g.lease(device());
    const out = await viaProxy(
      lease.url,
      "GET http://example.com/a?b=1 HTTP/1.1\r\nHost: example.com\r\n\r\n",
    );
    expect(out).toContain("GET /A?B=1 HTTP/1.1");
    expect(c.opens[0]).toMatchObject({ host: "example.com", port: 80 });
  });

  test("plain http: the request is for the host its target names, whatever Host the program wrote", async () => {
    const { c, g } = setup();
    const lease = await g.lease(device());
    const out = await viaProxy(
      lease.url,
      "GET http://example.com/ HTTP/1.1\r\nHost: other.invalid\r\n\r\n",
    );
    expect(out).toContain("HOST: EXAMPLE.COM");
    expect(out).not.toContain("OTHER.INVALID");
    expect(c.opens[0]).toMatchObject({ host: "example.com" });
  });

  test("plain http: a bare line feed or a NUL in a header, or in the target, is refused before anything is opened", async () => {
    const { c, g } = setup();
    const lease = await g.lease(device());
    for (const head of [
      "GET http://example.com/ HTTP/1.1\r\nX-A: 1\nX-Injected: yes\r\n\r\n",
      "GET http://example.com/ HTTP/1.1\r\nX-A: a\0b\r\n\r\n",
      "GET http://example.com/\0x HTTP/1.1\r\nHost: example.com\r\n\r\n",
    ])
      expect(await viaProxy(lease.url, head)).toContain("400");
    expect(c.opens).toEqual([]);
  });

  test("one lease cannot hold more connections open than its limit, and a closed one frees a place", async () => {
    const hub = createDeviceHub({ openTimeoutMs: 500 });
    const c = carrier(hub, "d1");
    gateway = createEgressGateway({ hub, maxConnectionsPerLease: 2 });
    const lease = await gateway.lease(device());
    const u = new URL(lease.url);
    const auth = Buffer.from(`${u.username}:${u.password}`).toString("base64");
    const open = () =>
      new Promise<{ status: string; socket: import("node:net").Socket }>((resolve) => {
        const socket = connect({ host: u.hostname, port: Number(u.port) });
        let out = "";
        socket.on("data", (d) => {
          out += d.toString("latin1");
          if (out.includes("\r\n\r\n")) resolve({ status: out.split("\r\n")[0]!, socket });
        });
        socket.on("error", () => {});
        socket.write(
          `CONNECT example.com:443 HTTP/1.1\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
        );
      });
    const a = await open();
    const b = await open();
    const over = await open();
    expect([a.status, b.status].every((s) => s.includes("200"))).toBe(true);
    expect(over.status).toContain("502");
    expect(c.opens.length).toBe(2);
    a.socket.destroy();
    // The closed connection's place comes back once the proxy has seen it end.
    await Bun.sleep(150);
    const again = await open();
    expect(again.status).toContain("200");
    b.socket.destroy();
    again.socket.destroy();
    over.socket.destroy();
  });

  test("a lease whose route is no longer allowed carries nothing more, and the computer is not asked", async () => {
    const { c, g } = setup();
    let allowed = true;
    const lease = await g.lease(device({ stillAllowed: async () => allowed }));
    expect(await viaProxy(lease.url, CONNECT("example.com:443"))).toContain("200");
    allowed = false;
    expect(await viaProxy(lease.url, CONNECT("example.com:443"))).toContain("403");
    expect(c.opens.length).toBe(1);
  });

  test("closing a lease ends the connections it still carries", async () => {
    const { g } = setup();
    const lease = await g.lease(device());
    const u = new URL(lease.url);
    const auth = Buffer.from(`${u.username}:${u.password}`).toString("base64");
    const state = await new Promise<{ established: boolean; closed: boolean }>((resolve) => {
      const socket = connect({ host: u.hostname, port: Number(u.port) });
      const out = { established: false, closed: false };
      socket.on("data", (d) => {
        if (d.toString().includes("200 Connection Established") && !out.established) {
          out.established = true;
          setTimeout(() => lease.close(), 30);
        }
      });
      socket.on("close", () => resolve({ ...out, closed: true }));
      socket.on("error", () => {});
      socket.write(
        `CONNECT example.com:443 HTTP/1.1\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
      );
      setTimeout(() => resolve(out), 1_500);
    });
    expect(state).toEqual({ established: true, closed: true });
  });

  test("without the lease's secret, or after it is closed, nothing is carried", async () => {
    const { c, g } = setup();
    const lease = await g.lease(device());
    const wrong = await viaProxy(
      lease.url,
      CONNECT("example.com:443"),
      undefined,
      "Proxy-Authorization: Basic bGVhc2U6d3Jvbmc=\r\n",
    );
    expect(wrong).toContain("407");
    expect(
      await viaProxy(lease.url, CONNECT("example.com:443"), undefined, "X-None: 1\r\n"),
    ).toContain("407");
    lease.close();
    expect(await viaProxy(lease.url, CONNECT("example.com:443"))).toContain("407");
    expect(c.opens).toEqual([]);
    expect(g.count()).toBe(0);
  });

  test("only ports 80 and 443 and only public hosts are even asked of the computer", async () => {
    const { c, g } = setup();
    const lease = await g.lease(device());
    for (const target of [
      "example.com:22",
      "example.com:8080",
      "localhost:443",
      "10.0.0.5:443",
      "169.254.169.254:80",
      "[::1]:443",
      "db.internal:443",
    ])
      expect(await viaProxy(lease.url, CONNECT(target))).toContain("403 Forbidden");
    expect(c.opens).toEqual([]);
  });

  test("what the computer refuses is a 403, and a computer that cannot connect is a 502", async () => {
    for (const [refusal, status] of [
      ["DENIED", "403"],
      ["BLOCKED", "403"],
      ["CAP", "502"],
      ["UNREACHABLE", "502"],
    ] as const) {
      const hub = createDeviceHub({ openTimeoutMs: 500 });
      carrier(hub, "d1", refusal);
      const g = createEgressGateway({ hub });
      const lease = await g.lease(device());
      expect(await viaProxy(lease.url, CONNECT("example.com:443"))).toContain(`HTTP/1.1 ${status}`);
      g.close();
    }
  });

  test("a lease needs a computer that is connected and offers connections", async () => {
    const g = createEgressGateway({ hub: createDeviceHub() });
    expect(await code(g.lease(device({ via: { kind: "device", deviceId: "nobody" } })))).toBe(
      "UNREACHABLE",
    );
    g.close();
  });

  test("a lease for a container is refused where containers cannot reach this server, and names the host where they can", async () => {
    const { hub, g } = setup();
    expect(await code(g.lease(device({ reach: "container" })))).toBe("UNAVAILABLE");
    g.close();
    const g2 = createEgressGateway({
      hub,
      container: { bind: "127.0.0.1", name: "host.containers.internal" },
    });
    gateway = g2;
    const lease = await g2.lease(device({ reach: "container" }));
    expect(lease.url).toMatch(/^http:\/\/lease:[\w-]+@host\.containers\.internal:\d+$/);
    // A container reaches the same proxy under the host's name; here the test dials loopback with that port.
    const u = new URL(lease.url);
    const out = await viaProxy(
      `http://lease:${u.password}@127.0.0.1:${u.port}`,
      CONNECT("example.com:443"),
      "x",
    );
    expect(out).toContain("X");
  });

  test("the first connection of a lease is recorded once, a refused one is not", async () => {
    const { g } = setup();
    let uses = 0;
    const lease = await g.lease(device({ onUse: () => void uses++ }));
    await viaProxy(lease.url, CONNECT("example.com:22"));
    expect(uses).toBe(0);
    await viaProxy(lease.url, CONNECT("example.com:443"));
    await viaProxy(lease.url, CONNECT("example.com:443"));
    expect(uses).toBe(1);
  });

  test("a lease ends by itself after its time", async () => {
    const { g } = setup();
    const lease = await g.lease(device({ ttlMs: 30 }));
    await Bun.sleep(80);
    expect(g.count()).toBe(0);
    expect(await viaProxy(lease.url, CONNECT("example.com:443"))).toContain("407");
  });

  test("closing the gateway ends every lease", async () => {
    const { g } = setup();
    await g.lease(device());
    await g.lease(device());
    expect(g.count()).toBe(2);
    g.close();
    expect(g.count()).toBe(0);
  });
});

describe("egress gateway through an upstream proxy", () => {
  /** An upstream proxy that records the request, answers, and then echoes. */
  async function upstream(answer = "200 Connection Established") {
    const seen: string[] = [];
    const s = createServer((c) => {
      let head = "";
      let tunnel = false;
      c.on("data", (d) => {
        if (tunnel) return void c.write(d);
        head += d.toString("latin1");
        if (!head.includes("\r\n\r\n")) return;
        seen.push(
          head.split("\r\n")[0]!,
          ...head.split("\r\n").filter((l) => /^proxy-authorization/i.test(l)),
        );
        c.write(`HTTP/1.1 ${answer}\r\n\r\n`);
        tunnel = answer.startsWith("200");
        if (!tunnel) c.end();
      });
      c.on("error", () => {});
    });
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    return { port: (s.address() as { port: number }).port, seen };
  }
  const proxyLease = (url: string): LeaseInput => ({
    via: { kind: "proxy", url },
    bot: "a",
    botId: "b",
  });

  const PUBLIC = "93.184.216.34";
  const withLookup = (lookup: (h: string) => Promise<string[]>) =>
    createEgressGateway({ hub: createDeviceHub(), lookup });

  test("connects through it with its credentials and carries bytes, to the address that was checked", async () => {
    const up = await upstream();
    const g = withLookup(async () => [PUBLIC]);
    gateway = g;
    const lease = await g.lease(proxyLease(`http://user:p%40ss@127.0.0.1:${up.port}`));
    const out = await viaProxy(lease.url, CONNECT("www.youtube.com:443"), "ping");
    expect(out).toContain("200 Connection Established");
    expect(out).toContain("ping");
    // The upstream is given the checked address, not a name it could resolve differently.
    expect(up.seen[0]).toBe(`CONNECT ${PUBLIC}:443 HTTP/1.1`);
    expect(up.seen[1]).toBe(
      `Proxy-Authorization: Basic ${Buffer.from("user:p@ss").toString("base64")}`,
    );
  });

  test("a name that resolves to a private address, or to one among public ones, never reaches the upstream", async () => {
    const up = await upstream();
    const g = withLookup(async (h) =>
      h === "mixed.example"
        ? [PUBLIC, "10.1.2.3"]
        : h === "meta.example"
          ? ["169.254.169.254"]
          : h === "loop.example"
            ? ["::1"]
            : [PUBLIC],
    );
    gateway = g;
    const lease = await g.lease(proxyLease(`http://u:p@127.0.0.1:${up.port}`));
    for (const host of [
      "mixed.example",
      "meta.example",
      "loop.example",
      "localhost.",
      "metadata.google.internal.",
      "2130706433",
    ])
      expect(await viaProxy(lease.url, CONNECT(`${host}:443`))).toContain("403 Forbidden");
    expect(up.seen).toEqual([]);
  });

  test("a name that does not resolve is a bad gateway, and a name with odd characters is refused unresolved", async () => {
    const up = await upstream();
    const looked: string[] = [];
    const g = withLookup(async (h) => (looked.push(h), []));
    gateway = g;
    const lease = await g.lease(proxyLease(`http://u:p@127.0.0.1:${up.port}`));
    expect(await viaProxy(lease.url, CONNECT("nope.example:443"))).toContain("502");
    expect(await viaProxy(lease.url, CONNECT("under_score.example:443"))).toContain("403");
    expect(looked).toEqual(["nope.example"]);
    expect(up.seen).toEqual([]);
  });

  test("an upstream that refuses is a 403, one that is down is a 502, a bad URL is a 502", async () => {
    const up = await upstream("407 Proxy Authentication Required");
    const g = withLookup(async () => [PUBLIC]);
    gateway = g;
    const denied = await g.lease(proxyLease(`http://u:p@127.0.0.1:${up.port}`));
    expect(await viaProxy(denied.url, CONNECT("example.com:443"))).toContain("403 Forbidden");
    const down = await g.lease(proxyLease("http://127.0.0.1:1"));
    expect(await viaProxy(down.url, CONNECT("example.com:443"))).toContain("502");
    const bad = await g.lease(proxyLease("socks5://127.0.0.1:1080"));
    expect(await viaProxy(bad.url, CONNECT("example.com:443"))).toContain("502");
  });

  test("the same address rules apply, so the upstream never sees a private target", async () => {
    const up = await upstream();
    const g = withLookup(async () => [PUBLIC]);
    gateway = g;
    const lease = await g.lease(proxyLease(`http://u:p@127.0.0.1:${up.port}`));
    for (const target of ["10.0.0.1:443", "localhost:443", "example.com:22"])
      expect(await viaProxy(lease.url, CONNECT(target))).toContain("403 Forbidden");
    expect(up.seen).toEqual([]);
  });
});
