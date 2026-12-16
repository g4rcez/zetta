import { lookup as dnsLookup } from "node:dns/promises";
import { connect as netConnect, isIP, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Duplex } from "node:stream";
import { TUNNEL_PORTS } from "@zetta/core/device-tunnel";
import { isBlockedIp, isLocalName } from "@zetta/core/ip-policy";
import { ComputerError } from "../computer/service";
import { createEgressProxy, type EgressRoute } from "../computer/egress";
import type { DeviceHub } from "../devices/hub";

/** Where a lease's connections leave from: a paired computer, or the upstream proxy an admin set for the workspace. */
export type EgressVia =
  | { kind: "device"; deviceId: string }
  | { kind: "proxy"; /** `http(s)://[user:password@]host:port`. */ url: string };

export type LeaseInput = {
  via: EgressVia;
  /** Called once, when the lease's first connection is asked for: the record that this route was really used. */
  onUse?: () => void;
  /** Who asks, shown to the person at the computer. */
  bot: string;
  botId: string;
  /**
   * Asked before each connection: false when the person, the bot or the administrator's switch no longer allow this route (a lease
   * outlives a change made in the meantime otherwise).
   */
  stillAllowed?: () => Promise<boolean>;
  /** Asked before each connection with its host: false when a workspace rule does not let this bot reach it (modules/workspace-rules). */
  hostAllowed?: (host: string) => Promise<boolean>;
  /** Closed after this long even if nobody closes it. */
  ttlMs?: number;
  /** Where the holder runs: on this host, or in a container (which reaches the host by another name). */
  reach?: "host" | "container";
};
export type Lease = {
  /** `http://lease:<secret>@host:port`: for `--proxy`, `HTTPS_PROXY` and friends. */
  url: string;
  close(): void;
};

export type GatewayOptions = {
  hub: Pick<DeviceHub, "openStream" | "canTunnel">;
  /**
   * How a container reaches this process, when it can: the address to listen on besides loopback and the name the container uses. Without
   * it, a lease for a container is refused. On a Mac the engine runs in a VM that forwards `host.containers.internal` to loopback.
   */
  container?: { bind: string; name: string };
  /** Test seams. */
  dialUpstream?: (host: string, port: number, tls: boolean) => Socket;
  secret?: () => string;
  /** Resolves a name for the administrator's proxy route (which would otherwise resolve it where nobody checks). */
  lookup?: (host: string) => Promise<string[]>;
  maxLeases?: number;
  /** Connections one lease (or one browser route) may have open at once: a runaway program cannot exhaust a person's computer. */
  maxConnectionsPerLease?: number;
};

const DEFAULT_TTL = 30 * 60_000;
/**
 * A DNS name as written in an address: letters, digits and hyphens in dot-separated labels, and a last label that is not all digits (a
 * top-level domain never is; "2130706433" and "0177.0.0.1" are other spellings of an IP address that a resolver would accept).
 */
const validHostName = (host: string) =>
  host.length <= 253 &&
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/.test(
    host,
  ) &&
  !/(?:^|\.)\d+\.?$/.test(host);
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Lets a process on this server (yt-dlp, a bot's shell) send web requests out through a paired computer or an upstream proxy, as an
 * ordinary HTTP proxy it is told about with a URL. Each lease has its own secret, so the listener is not an open proxy; a lease ends on
 * `close()` or after its time. Only ports 80 and 443 and only public addresses are asked for; the computer checks again, and asks its
 * person before it carries a site it has not been told to.
 */
export function createEgressGateway(o: GatewayOptions) {
  const leases = new Map<
    string,
    {
      input: LeaseInput;
      timer: ReturnType<typeof setTimeout>;
      used: boolean;
      open: { n: number; streams: Set<Duplex> };
    }
  >();
  const newSecret = o.secret ?? (() => randomBytes(24).toString("base64url"));
  const dialUpstream =
    o.dialUpstream ??
    ((host, port, useTls) =>
      useTls
        ? (tlsConnect({ host, port, servername: host }) as unknown as Socket)
        : netConnect({ host, port }));
  const lookup =
    o.lookup ?? (async (h: string) => (await dnsLookup(h, { all: true })).map((a) => a.address));
  const maxLeases = o.maxLeases ?? 500;
  const maxConnections = o.maxConnectionsPerLease ?? 64;

  const leaseOf = (proxyAuth: string | undefined) => {
    const m = /^Basic +(\S+)$/i.exec(proxyAuth ?? "");
    if (!m) return undefined;
    const [user, ...rest] = Buffer.from(m[1]!, "base64").toString().split(":");
    if (user !== "lease") return undefined;
    const secret = rest.join(":");
    for (const [key, lease] of leases) if (same(key, secret)) return lease;
    return undefined;
  };

  /** The checks every route shares, then the connection through the lease's route. */
  async function openFor(
    input: LeaseInput,
    host: string,
    port: number,
    firstUse: () => boolean,
    open: { n: number; streams: Set<Duplex> },
  ): Promise<Duplex> {
    // The same rules whatever the route; a computer checks again for itself.
    if (!TUNNEL_PORTS.includes(port)) throw new ComputerError("BLOCKED_URL");
    if (isLocalName(host) || (isIP(host) && isBlockedIp(host)))
      throw new ComputerError("BLOCKED_URL");
    if (input.stillAllowed && !(await input.stillAllowed().catch(() => false)))
      throw new ComputerError("DENIED");
    if (input.hostAllowed && !(await input.hostAllowed(host).catch(() => false)))
      throw new ComputerError("DENIED");
    if (open.n >= maxConnections) throw new ComputerError("LIMIT");
    open.n++;
    let counted = true;
    const release = () => {
      if (counted) open.n--;
      counted = false;
    };
    try {
      const stream = await openThrough(input, host, port, firstUse);
      open.streams.add(stream);
      stream.once("close", () => (open.streams.delete(stream), release()));
      // A stream that was already over by the time it is returned.
      if (stream.destroyed) release();
      return stream;
    } catch (e) {
      release();
      throw e;
    }
  }

  async function openThrough(
    input: LeaseInput,
    host: string,
    port: number,
    firstUse: () => boolean,
  ): Promise<Duplex> {
    // Recorded once per lease, and only for a connection that is really asked of the route.
    if (firstUse()) {
      try {
        input.onUse?.();
      } catch {}
    }
    const { via, bot, botId } = input;
    if (via.kind === "device") return o.hub.openStream(via.deviceId, { host, port, bot, botId });
    return openViaProxy(via.url, await publicAddress(host), port);
  }

  /**
   * The address the administrator's proxy is asked to connect to. A computer resolves names itself and checks what they resolve to; an
   * upstream proxy would resolve them where nothing is checked (a name that points at its own loopback or its cloud's metadata service),
   * so the name is resolved here, every address must be public, and the proxy is given the address that was checked.
   */
  async function publicAddress(host: string): Promise<string> {
    if (isIP(host)) return host;
    if (!validHostName(host)) throw new ComputerError("BLOCKED_URL");
    const ips = await lookup(host).catch(() => [] as string[]);
    if (ips.length === 0) throw new ComputerError("UNREACHABLE");
    if (ips.some(isBlockedIp)) throw new ComputerError("BLOCKED_URL");
    return ips[0]!;
  }

  const route: EgressRoute = async ({ host, port, proxyAuth }) => {
    const lease = leaseOf(proxyAuth);
    if (!lease) return "unauthorized";
    return openFor(lease.input, host, port, () => !lease.used && (lease.used = true), lease.open);
  };

  /** CONNECT through an upstream HTTP proxy; resolves with the tunnel once the proxy says 200. */
  function openViaProxy(proxyUrl: string, host: string, port: number): Promise<Duplex> {
    let u: URL;
    try {
      u = new URL(proxyUrl);
    } catch {
      return Promise.reject(new ComputerError("UNAVAILABLE"));
    }
    const useTls = u.protocol === "https:";
    if (!useTls && u.protocol !== "http:") return Promise.reject(new ComputerError("UNAVAILABLE"));
    return new Promise((resolve, reject) => {
      const socket = dialUpstream(u.hostname, Number(u.port || (useTls ? 443 : 80)), useTls);
      const fail = (code: ComputerError["code"]) => {
        socket.destroy();
        reject(new ComputerError(code));
      };
      const timer = setTimeout(() => fail("SLOW"), 20_000);
      let head = Buffer.alloc(0);
      const onData = (d: Buffer) => {
        head = Buffer.concat([head, d]);
        const end = head.indexOf("\r\n\r\n");
        if (end < 0) return void (head.length > 16_384 && fail("UNAVAILABLE"));
        socket.off("data", onData);
        clearTimeout(timer);
        const status = /^HTTP\/1\.[01] (\d{3})/.exec(head.toString("latin1"))?.[1];
        if (status !== "200")
          return fail(status === "403" || status === "407" ? "DENIED" : "UNREACHABLE");
        const rest = head.subarray(end + 4);
        if (rest.length) socket.unshift(rest);
        resolve(socket);
      };
      socket.on("data", onData);
      socket.once("error", () => (clearTimeout(timer), fail("UNREACHABLE")));
      socket.once(useTls ? "secureConnect" : "connect", () => {
        const auth = u.username
          ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64")}\r\n`
          : "";
        const target = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
        socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}\r\n`);
      });
    });
  }

  const proxy = createEgressProxy({ isBlockedIp, route });

  return {
    /** Open a lease. Throws UNAVAILABLE when a container is asked for and this install cannot be reached from one. */
    async lease(input: LeaseInput): Promise<Lease> {
      if (leases.size >= maxLeases) throw new ComputerError("LIMIT");
      const inContainer = input.reach === "container";
      if (inContainer && !o.container) throw new ComputerError("UNAVAILABLE");
      if (input.via.kind === "device" && !o.hub.canTunnel(input.via.deviceId))
        throw new ComputerError("UNREACHABLE");
      const port = await proxy.listenTcp("127.0.0.1");
      const containerPort = inContainer ? await proxy.listenTcp(o.container!.bind) : 0;
      const secret = newSecret();
      const close = () => {
        const lease = leases.get(secret);
        if (!lease) return;
        clearTimeout(lease.timer);
        leases.delete(secret);
        // What this lease still carries ends with it.
        for (const stream of lease.open.streams) stream.destroy();
      };
      const timer = setTimeout(close, input.ttlMs ?? DEFAULT_TTL);
      (timer as { unref?: () => void }).unref?.();
      leases.set(secret, { input, timer, used: false, open: { n: 0, streams: new Set() } });
      const host = inContainer ? o.container!.name : "127.0.0.1";
      return { url: `http://lease:${secret}@${host}:${inContainer ? containerPort : port}`, close };
    },
    /**
     * For a listener that is private by other means (a browser's unix socket in its own folder): the way to open a connection on a route,
     * with the same rules and no secret. The first connection is recorded like a lease's.
     */
    opener(input: LeaseInput): (host: string, port: number) => Promise<Duplex> {
      let used = false;
      const open = { n: 0, streams: new Set<Duplex>() };
      return (host, port) =>
        openFor(
          input,
          host.replace(/^\[|\]$/g, "").toLowerCase(),
          port,
          () => !used && (used = true),
          open,
        );
    },
    /** Leases open now. */
    count: () => leases.size,
    close() {
      for (const l of leases.values()) clearTimeout(l.timer);
      leases.clear();
      proxy.close();
    },
  };
}
export type EgressGateway = ReturnType<typeof createEgressGateway>;
