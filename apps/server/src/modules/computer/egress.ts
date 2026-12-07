import { lookup as dnsLookup } from "node:dns/promises";
import { connect as netConnect, createServer, isIP, type Server, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { rm } from "node:fs/promises";
import { isLocalName } from "@zetta/core/ip-policy";

/** What a route is asked to open: a target and the request's `Proxy-Authorization` header (a lease's credentials). */
export type EgressRequest = { host: string; port: number; proxyAuth: string | undefined };
/**
 * A route opens the connection for a request in place of the direct one: `unauthorized` answers 407, undefined or a throw answers 403/502.
 * The caller is then responsible for what may be reached (the address check below is skipped).
 */
export type EgressRoute = (request: EgressRequest) => Promise<Duplex | "unauthorized" | undefined>;

export type EgressOptions = {
  /** True for any address that is not a plain public unicast address. */
  isBlockedIp: (ip: string) => boolean;
  /** How long a client has to finish its first request before it is dropped (default 10 seconds). */
  headTimeoutMs?: number;
  /** Opens connections some other way (through a paired computer, an upstream proxy). Without it the proxy connects directly. */
  route?: EgressRoute;
  /** Test seam: resolves a name to its addresses. */
  lookup?: (host: string) => Promise<string[]>;
  /** Test seam: opens the upstream connection to a checked address. */
  dial?: (ip: string, port: number) => Socket;
};

const MAX_HEAD = 16 * 1024;
/** A client that has not finished its first request this fast is not a proxy client: its socket is dropped. */
const HEAD_TIMEOUT_MS = 10_000;
/** Open connections one listener accepts, so idle sockets from other containers cannot use up the server's file descriptors. */
const MAX_CONNECTIONS = 2048;

/**
 * A forward proxy that browsers go through, so the address policy applies to every request, redirect and sub-resource and not only to
 * the first navigation. Each host is resolved once; the connection goes to the address that passed the check, so a name that changes
 * its answer between the check and the connection (DNS rebinding) cannot reach a private address. Anything it cannot parse is refused.
 */
export function createEgressProxy(o: EgressOptions) {
  const lookup =
    o.lookup ?? (async (h: string) => (await dnsLookup(h, { all: true })).map((a) => a.address));
  const dial = o.dial ?? ((ip: string, port: number) => netConnect({ host: ip, port }));

  /** The address to connect to, or undefined when the target is not allowed. */
  async function allowed(rawHost: string): Promise<string | undefined> {
    const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
    if (isLocalName(host)) return undefined;
    const ips = isIP(host) ? [host] : await lookup(host).catch(() => [] as string[]);
    if (ips.length === 0 || ips.some(o.isBlockedIp)) return undefined;
    return ips[0];
  }

  const refuse = (c: Socket, status: string) =>
    c.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);

  function pipe(client: Socket, up: Duplex) {
    const end = () => {
      client.destroy();
      up.destroy();
    };
    client.on("error", end);
    up.on("error", end);
    client.on("close", end);
    up.on("close", end);
    client.pipe(up);
    up.pipe(client);
  }

  /** Connects through the route, or answers the client why not. Returns the upstream when it is open. */
  async function viaRoute(
    client: Socket,
    host: string,
    port: number,
    lines: string[],
  ): Promise<Duplex | undefined> {
    const proxyAuth = lines
      .find((l) => /^proxy-authorization:/i.test(l))
      ?.replace(/^[^:]*:\s*/, "")
      .trim();
    let up: Duplex | "unauthorized" | undefined;
    try {
      up = await o.route!({ host: host.replace(/^\[|\]$/g, "").toLowerCase(), port, proxyAuth });
    } catch (e) {
      // A person or a policy said no (403); anything else is a connection that could not be made (502).
      const code = (e as { code?: unknown } | null)?.code;
      refuse(
        client,
        code === "DENIED" || code === "BLOCKED_URL" ? "403 Forbidden" : "502 Bad Gateway",
      );
      return undefined;
    }
    if (up === "unauthorized") {
      client.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="zetta"\r\nConnection: close\r\n\r\n',
      );
      return undefined;
    }
    if (!up) refuse(client, "403 Forbidden");
    return up;
  }

  async function handle(client: Socket, head: Buffer, rest: Buffer) {
    const [line = "", ...lines] = head.toString("latin1").split("\r\n");
    const m = /^([A-Z]+) (\S+) HTTP\/1\.[01]$/.exec(line);
    if (!m) return refuse(client, "400 Bad Request");
    const [, method, target] = m as unknown as [string, string, string];
    if (method === "CONNECT") {
      const t = /^(\[[0-9a-f:.]+\]|[^:\s[\]]+):(\d{1,5})$/i.exec(target);
      const port = t ? Number(t[2]) : 0;
      if (!t || port < 1 || port > 65535) return refuse(client, "400 Bad Request");
      if (o.route) {
        const routed = await viaRoute(client, t[1]!, port, lines);
        if (!routed) return;
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (rest.length) routed.write(rest);
        return pipe(client, routed);
      }
      const ip = await allowed(t[1]!);
      if (!ip) return refuse(client, "403 Forbidden");
      const up = dial(ip, port);
      up.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (rest.length) up.write(rest);
        pipe(client, up);
      });
      up.once("error", () => refuse(client, "502 Bad Gateway"));
      return;
    }
    // Plain http: the request target is an absolute URI. Forward it in origin form on one connection that closes after the reply.
    let u: URL;
    try {
      u = new URL(target);
    } catch {
      return refuse(client, "400 Bad Request");
    }
    if (u.protocol !== "http:") return refuse(client, "403 Forbidden");
    // One header per line, nothing a different parser would read as another line, and the request is for the host the target names.
    if (lines.some((l) => /[\0\n\r]/.test(l)) || /[\0\n\r]/.test(target))
      return refuse(client, "400 Bad Request");
    const kept = lines.filter(
      (l) => !/^(proxy-connection|connection|keep-alive|proxy-authorization|host):/i.test(l),
    );
    const out = `${method} ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\n${kept.join("\r\n")}\r\nConnection: close\r\n\r\n`;
    if (o.route) {
      const routed = await viaRoute(client, u.hostname, Number(u.port || 80), lines);
      if (!routed) return;
      routed.write(Buffer.concat([Buffer.from(out, "latin1"), rest]));
      return pipe(client, routed);
    }
    const ip = await allowed(u.hostname);
    if (!ip) return refuse(client, "403 Forbidden");
    const up = dial(ip, Number(u.port || 80));
    up.once("connect", () => {
      up.write(Buffer.concat([Buffer.from(out, "latin1"), rest]));
      pipe(client, up);
    });
    up.once("error", () => refuse(client, "502 Bad Gateway"));
  }

  /** Every client connection that is open, so closing the proxy ends them too (a closed lease or a closed browser carries nothing more). */
  const clients = new Set<Socket>();
  const onConnection = (client: Socket) => {
    clients.add(client);
    client.once("close", () => clients.delete(client));
    client.setTimeout(o.headTimeoutMs ?? HEAD_TIMEOUT_MS, () => client.destroy());
    let buf = Buffer.alloc(0);
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) {
        if (buf.length > MAX_HEAD) {
          client.off("data", onData);
          refuse(client, "431 Request Header Fields Too Large");
        }
        return;
      }
      client.off("data", onData);
      client.setTimeout(0);
      client.pause();
      void handle(client, buf.subarray(0, end), buf.subarray(end + 4))
        .catch(() => refuse(client, "502 Bad Gateway"))
        .finally(() => client.resume());
    };
    client.on("data", onData);
    client.on("error", () => client.destroy());
  };
  const servers: Server[] = [];

  const tcp = new Map<string, Promise<number>>();
  const unix = new Map<string, Promise<void>>();
  return {
    /** Loopback port for browsers that run on the host (or another address a caller needs, one listener per proxy). */
    listenTcp(host = "127.0.0.1"): Promise<number> {
      let p = tcp.get(host);
      if (!p) {
        p = new Promise<number>((resolve, reject) => {
          const server = createServer(onConnection);
          server.maxConnections = MAX_CONNECTIONS;
          servers.push(server);
          server.once("error", reject);
          server.listen(0, host, () => resolve((server.address() as { port: number }).port));
        });
        tcp.set(host, p);
      }
      return p;
    },
    /** Unix socket for browsers in containers without a network: it is mounted into the container. */
    listenUnix(path: string): Promise<void> {
      let p = unix.get(path);
      if (!p) {
        p = rm(path, { force: true }).then(
          () =>
            new Promise<void>((resolve, reject) => {
              const s = createServer(onConnection);
              s.maxConnections = MAX_CONNECTIONS;
              servers.push(s);
              s.once("error", reject);
              s.listen(path, () => resolve());
            }),
        );
        unix.set(path, p);
      }
      return p;
    },
    close() {
      for (const s of servers) s.close();
      for (const c of clients) c.destroy();
    },
  };
}
export type EgressProxy = ReturnType<typeof createEgressProxy>;
