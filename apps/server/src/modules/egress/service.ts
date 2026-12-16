import type { Duplex } from "node:stream";
import type { EgressGateway, Lease, LeaseInput } from "./gateway";

export type EgressServiceDeps = {
  gateway: EgressGateway;
  devices: {
    pickForEgress(userId: string, botId: string): Promise<{ id: string; name: string } | undefined>;
  };
  /** The administrator's switch (`homeEgress`): off means nothing leaves through a computer or a proxy, and nobody is asked. Absent: on. */
  enabled?: () => Promise<boolean>;
  /** The upstream proxy an administrator set for the person's workspace, if any (a URL that may hold credentials). */
  adminProxy?: (userId: string) => Promise<string | undefined>;
  /**
   * Called when a lease is made, in the context of the run that asked (its workspace); returns what to call when the lease is first used.
   * A listener's connections have no such context of their own.
   */
  bindUse?: (use: { userId: string; botId: string; deviceId: string }) => () => void;
  /**
   * Called when a lease is made, in the context of the run that asked: returns a way to run later checks in that same workspace. A
   * connection to a lease's listener belongs to no request, so its checks (the share, the switch) would otherwise run with no workspace.
   */
  bindContext?: () => <T>(work: () => Promise<T>) => Promise<T>;
  /** The bot's name, for the question the person is asked. */
  botName?: (botId: string) => Promise<string | undefined>;
  /** The workspace rules for one connection (modules/workspace-rules): false refuses it. Run in the context of the lease's run. */
  hostAllowed?: (who: { userId: string; botId: string }, host: string) => Promise<boolean>;
  /** How long an answer to "is this route still allowed" is kept (default five seconds). */
  recheckMs?: number;
};

/** How long an answer to "is this route still allowed" is kept. */
const RECHECK_MS = 5_000;

/**
 * Chooses where a bot's or a plugin's blocked requests may leave from, for one person: one of their own computers shared with the bot
 * and connected now; failing that, the upstream proxy the workspace's administrator set. Nothing when neither exists.
 */
export function createEgressService(deps: EgressServiceDeps) {
  /** The route for one person and bot, or undefined when there is none. */
  async function inputFor(who: {
    userId: string;
    botId?: string | undefined;
  }): Promise<LeaseInput | undefined> {
    if (deps.enabled && !(await deps.enabled())) return undefined;
    const device = who.botId ? await deps.devices.pickForEgress(who.userId, who.botId) : undefined;
    const proxy = device ? undefined : await deps.adminProxy?.(who.userId);
    if (!device && !proxy) return undefined;
    const bot = (who.botId ? await deps.botName?.(who.botId) : undefined) ?? "a plugin";
    // Re-asked before each connection, but not more than every few seconds: a page opens dozens of them.
    const inContext = deps.bindContext?.() ?? (<T>(work: () => Promise<T>) => work());
    let checked = { at: 0, ok: true };
    const stillAllowed = () =>
      inContext(async () => {
        const now = Date.now();
        if (now - checked.at < (deps.recheckMs ?? RECHECK_MS)) return checked.ok;
        const ok =
          (!deps.enabled || (await deps.enabled())) &&
          (!device ||
            (await deps.devices.pickForEgress(who.userId, who.botId ?? ""))?.id === device.id);
        checked = { at: now, ok };
        return ok;
      });
    // A host's answer is kept as long as the route's own, for the same reason.
    const hosts = new Map<string, { at: number; ok: boolean }>();
    const hostAllowed = deps.hostAllowed
      ? (host: string) =>
          inContext(async () => {
            const now = Date.now();
            const hit = hosts.get(host);
            if (hit && now - hit.at < (deps.recheckMs ?? RECHECK_MS)) return hit.ok;
            const ok = await deps.hostAllowed!(
              { userId: who.userId, botId: who.botId ?? "" },
              host,
            ).catch(() => false);
            if (hosts.size > 500) hosts.clear();
            hosts.set(host, { at: now, ok });
            return ok;
          })
      : undefined;
    return {
      stillAllowed,
      ...(hostAllowed && { hostAllowed }),
      via: device ? { kind: "device", deviceId: device.id } : { kind: "proxy", url: proxy! },
      onUse: device
        ? deps.bindUse?.({ userId: who.userId, botId: who.botId ?? "", deviceId: device.id })
        : undefined,
      bot,
      botId: who.botId ?? "",
    };
  }
  return {
    /** A proxy URL for a process on this server or in a container. */
    async lease(who: {
      userId: string;
      botId?: string;
      reach?: "host" | "container";
      ttlMs?: number;
    }): Promise<Lease | undefined> {
      const input = await inputFor(who);
      return input
        ? deps.gateway.lease({ ...input, reach: who.reach, ttlMs: who.ttlMs })
        : undefined;
    },
    /** For a bot's browser: how to open a connection on the route, or undefined when there is none. */
    async opener(who: {
      userId: string;
      botId?: string;
    }): Promise<((host: string, port: number) => Promise<Duplex>) | undefined> {
      const input = await inputFor(who);
      return input ? deps.gateway.opener(input) : undefined;
    },
  };
}
export type EgressService = ReturnType<typeof createEgressService>;
