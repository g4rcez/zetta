import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import {
  decodeData,
  encodeData,
  parseControl,
  TUNNEL_PORTS,
  TunnelEnd,
  type TunnelOpen,
  type TunnelRefusal,
} from "@zetta/core/device-tunnel";
import { isBlockedIp, isLocalName } from "@zetta/core/ip-policy";
import { dial as dialAddress } from "./dial";
import type { Approvals } from "./approvals";
import type { Decision } from "./policy";
import { siteOf, type SiteGrants, type Usage } from "./sites";

/** A DNS name the way it is written in an address: letters, digits and hyphens in labels. Nothing else reaches a question or a log. */
const HOST_NAME =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/;
const validHost = (host: string) =>
  host.length > 0 &&
  host.length <= 253 &&
  (isIP(host) !== 0 ||
    // A last label of digits only is another spelling of an IP address ("2130706433", "0177.0.0.1"), never a site.
    (HOST_NAME.test(host) && !/(?:^|\.)\d+\.?$/.test(host)));
/** A connection that carries nothing for this long is closed (a program that hung, a computer that lost its network). */
export const IDLE_MS = 5 * 60_000;
/** Questions one server may have open at once, and how long a refused site is not asked about again. */
export const MAX_QUESTIONS = 3;
export const COOL_OFF_MS = 2 * 60_000;

export type TunnelDeps = {
  grants: SiteGrants;
  usage: Usage;
  approvals: Approvals;
  serverName(serverId: string): string;
  /** A request needs the person: bring the window forward. */
  attention?: () => void;
  /** Test seams: resolve a name to addresses, and open the connection to a checked address. */
  lookup?: (host: string) => Promise<string[]>;
  dial?: (ip: string, port: number) => Duplex;
  maxStreams?: number;
  connectTimeoutMs?: number;
  idleMs?: number;
  now?: () => number;
};

/**
 * Carries connections for a server's bots, so a request that a site refuses from the server's address goes out from this computer's.
 * - What the server asks is not trusted: only ports 80 and 443, only public addresses (this computer's own resolver decides, and the
 *   connection goes to the address that was checked), and only sites the person allowed. A site nobody has been asked about asks first,
 *   once per site family; no answer is a refusal.
 * - Bytes are counted per server per day; at the cap new connections are refused and running ones are cut.
 */
export function createTunnels(deps: TunnelDeps) {
  const { grants, usage, approvals } = deps;
  const lookup =
    deps.lookup ?? (async (h: string) => (await dnsLookup(h, { all: true })).map((a) => a.address));
  const dial = deps.dial ?? dialAddress;
  const maxStreams = deps.maxStreams ?? 64;
  const connectTimeoutMs = deps.connectTimeoutMs ?? 15_000;
  const idleMs = deps.idleMs ?? IDLE_MS;
  /** One question per server and site at a time: a page that opens ten connections asks once. */
  const asking = new Map<string, Promise<Decision>>();
  /** Questions open now, per server: a server that opens connections to many sites cannot bury the person in cards. */
  const openQuestions = new Map<string, number>();
  /** Sites the person refused (or did not answer for) a moment ago: asking again at once is pressure, not a question. */
  const coolingOff = new Map<string, number>();
  const now = deps.now ?? Date.now;

  /** The person's answer, or "busy" when there are too many questions open or this site was refused a moment ago. */
  function ask(serverId: string, site: string, bot: string): Promise<Decision | "busy"> {
    const key = `${serverId}\n${site}`;
    const until = coolingOff.get(key);
    if (until !== undefined) {
      if (until > now()) return Promise.resolve("busy");
      coolingOff.delete(key);
    }
    let pending = asking.get(key);
    if (!pending) {
      const open = openQuestions.get(serverId) ?? 0;
      if (open >= MAX_QUESTIONS) return Promise.resolve("busy");
      openQuestions.set(serverId, open + 1);
      deps.attention?.();
      pending = approvals
        .ask({
          serverId,
          serverName: deps.serverName(serverId),
          bot,
          method: "connect",
          detail: site,
          guarded: [],
        })
        .then((decision) => {
          if (decision === "deny") coolingOff.set(key, now() + COOL_OFF_MS);
          return decision;
        })
        .finally(() => {
          asking.delete(key);
          const left = (openQuestions.get(serverId) ?? 1) - 1;
          if (left <= 0) openQuestions.delete(serverId);
          else openQuestions.set(serverId, left);
        });
      asking.set(key, pending);
    }
    return pending;
  }

  return {
    /** The open connection to one server. `allowed` is false while sharing is paused or off. */
    attach(serverId: string, send: (data: string | Uint8Array) => void, allowed: () => boolean) {
      const streams = new Map<number, { end: TunnelEnd; socket: Duplex; touch(): void }>();
      const opening = new Set<number>();
      let closed = false;
      const control = (message: object) => {
        try {
          send(JSON.stringify(message));
        } catch {}
      };
      const refuse = (stream: number, code: TunnelRefusal) =>
        control({ type: "refused", stream, code });

      async function open(m: TunnelOpen) {
        if (streams.has(m.stream) || opening.has(m.stream)) return;
        if (!allowed()) return refuse(m.stream, "DENIED");
        if (streams.size + opening.size >= maxStreams) return refuse(m.stream, "BUSY");
        if (!TUNNEL_PORTS.includes(m.port)) return refuse(m.stream, "PORT");
        const host = m.host.replace(/^\[|\]$/g, "").toLowerCase();
        if (!validHost(host)) return refuse(m.stream, "BLOCKED");
        if (isLocalName(host) || (isIP(host) && isBlockedIp(host)))
          return refuse(m.stream, "BLOCKED");
        opening.add(m.stream);
        try {
          if (usage.remaining(serverId) <= 0) return refuse(m.stream, "CAP");
          // The person is asked first, about the name as written, before this computer looks anything up: a refusal or a question says
          // nothing about whether a name exists on this network.
          const site = siteOf(host);
          if (!grants.allows(serverId, site)) {
            const decision = await ask(serverId, site, m.bot);
            if (decision === "busy") return refuse(m.stream, "BUSY");
            if (decision === "deny" || closed || !allowed()) return refuse(m.stream, "DENIED");
            grants.allow(serverId, site, decision);
          }
          const ips = isIP(host) ? [host] : await lookup(host).catch(() => [] as string[]);
          if (closed) return;
          if (ips.length === 0) return refuse(m.stream, "UNREACHABLE");
          // Every address the name has must be public, and the connection goes to one that was checked.
          if (ips.some(isBlockedIp)) return refuse(m.stream, "BLOCKED");
          const socket = dial(ips[0]!, m.port);
          const connected = await new Promise<boolean>((resolve) => {
            const timer = setTimeout(() => resolve(false), connectTimeoutMs);
            socket.once("connect", () => (clearTimeout(timer), resolve(true)));
            socket.once("error", () => (clearTimeout(timer), resolve(false)));
          });
          if (!connected || closed) {
            socket.destroy();
            return refuse(m.stream, closed ? "DENIED" : "UNREACHABLE");
          }
          let idle: ReturnType<typeof setTimeout> | undefined;
          const touch = () => {
            clearTimeout(idle);
            idle = setTimeout(() => end.destroy(), idleMs);
            (idle as { unref?: () => void }).unref?.();
          };
          const end: TunnelEnd = new TunnelEnd({
            // What the site sent, on its way to the server.
            data: (chunk) => {
              touch();
              usage.add(serverId, chunk.length);
              try {
                send(encodeData(m.stream, chunk));
              } catch {
                end.destroy();
              }
              if (usage.remaining(serverId) <= 0) end.destroy();
            },
            credit: (bytes) => control({ type: "credit", stream: m.stream, bytes }),
            end: () => control({ type: "end", stream: m.stream }),
            close: () => {
              clearTimeout(idle);
              streams.delete(m.stream);
              control({ type: "close", stream: m.stream });
              socket.destroy();
              usage.flush();
            },
          });
          streams.set(m.stream, { end, socket, touch });
          touch();
          socket.on("error", () => end.destroy());
          socket.on("close", () => end.destroy());
          end.on("error", () => socket.destroy());
          control({ type: "opened", stream: m.stream });
          end.pipe(socket);
          socket.pipe(end);
        } catch {
          refuse(m.stream, "UNREACHABLE");
        } finally {
          opening.delete(m.stream);
        }
      }

      return {
        /** True when the message was about tunnelled connections (and has been handled). */
        message(raw: unknown): boolean {
          if (typeof raw !== "string") {
            const bytes =
              raw instanceof ArrayBuffer
                ? new Uint8Array(raw)
                : raw instanceof Uint8Array
                  ? raw
                  : null;
            const frame = bytes ? decodeData(bytes) : null;
            if (!frame) return false;
            const s = streams.get(frame.stream);
            if (s) {
              s.touch();
              usage.add(serverId, frame.bytes.length);
              if (usage.remaining(serverId) <= 0) s.end.destroy();
              else s.end.receive(frame.bytes);
            }
            return true;
          }
          const c = parseControl(raw);
          if (!c) return false;
          if (c.type === "open") void open(c);
          else if (c.type === "credit") streams.get(c.stream)?.end.grant(c.bytes);
          else if (c.type === "end") streams.get(c.stream)?.end.remoteEnded();
          else if (c.type === "close") {
            const s = streams.get(c.stream);
            if (s) {
              streams.delete(c.stream);
              s.end.remoteClosed();
            }
          }
          return true;
        },
        count: () => streams.size,
        /** The connection to the server ended, or sharing stopped: everything carried stops with it. */
        closeAll() {
          closed = true;
          for (const { end, socket } of streams.values()) {
            end.destroy();
            socket.destroy();
          }
          streams.clear();
          usage.flush();
        },
      };
    },
  };
}
export type Tunnels = ReturnType<typeof createTunnels>;
export type TunnelConnection = ReturnType<Tunnels["attach"]>;
