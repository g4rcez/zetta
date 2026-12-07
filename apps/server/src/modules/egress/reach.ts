import type { Engine } from "../container-user";

/** How a bot's container reaches the proxy on this server: the address to listen on besides loopback, and the name the container uses. */
export type ContainerReach = { bind: string; name: string };

type Inspect = (bin: string, network: string) => Promise<unknown>;

const defaultInspect: Inspect = async (bin, network) => {
  const p = Bun.spawn([bin, "network", "inspect", network], {
    stdout: "pipe",
    stderr: "ignore",
    stdin: "ignore",
  });
  const text = await new Response(p.stdout).text();
  if ((await p.exited) !== 0) throw new Error("inspect failed");
  return JSON.parse(text);
};

/** A private IPv4 address of a bridge: never "all interfaces", loopback, or an address outside the private ranges. */
function isBridgeAddress(a: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (!m) return false;
  const [x, y, ...rest] = m.slice(1).map(Number) as [number, number, number, number];
  if ([x, y, ...rest].some((n) => n > 255)) return false;
  return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168);
}

/** The gateway address of a bridge network from `docker network inspect` (IPAM.Config) or `podman network inspect` (subnets). */
export function gatewayOf(inspected: unknown): string | undefined {
  const first = Array.isArray(inspected)
    ? (inspected[0] as Record<string, unknown> | undefined)
    : undefined;
  if (!first) return undefined;
  const ipam = (first.IPAM as { Config?: { Gateway?: unknown }[] } | undefined)?.Config ?? [];
  const subnets = (first.subnets as { gateway?: unknown }[] | undefined) ?? [];
  for (const g of [...ipam.map((c) => c.Gateway), ...subnets.map((c) => c.gateway)])
    if (typeof g === "string" && isBridgeAddress(g)) return g;
  return undefined;
}

/**
 * Where a container can reach a listener of this process, or undefined when it cannot (so a bot gets no home proxy there).
 * - A Mac or Windows engine runs in a VM that forwards its host name to the computer's loopback: loopback is enough.
 * - On Linux the host is the bridge's gateway address; the proxy listens on it too (the lease's secret keeps it from being an open proxy).
 * - `host` shares the host's network, `none` has no network.
 */
export async function containerReach(o: {
  platform: NodeJS.Platform;
  engine: Engine;
  bin: string;
  network: string;
  inspect?: Inspect;
}): Promise<ContainerReach | undefined> {
  if (o.network === "none") return undefined;
  if (o.network === "host") return { bind: "127.0.0.1", name: "127.0.0.1" };
  if (o.platform === "darwin" || o.platform === "win32")
    return {
      bind: "127.0.0.1",
      name: o.engine === "podman" ? "host.containers.internal" : "host.docker.internal",
    };
  const inspect = o.inspect ?? defaultInspect;
  // Docker names its default network "bridge"; Podman's is "podman" (a run with `--network bridge` uses it).
  for (const name of o.engine === "podman" && o.network === "bridge" ? ["podman"] : [o.network]) {
    const gateway = await inspect(o.bin, name).then(gatewayOf, () => undefined);
    if (gateway) return { bind: gateway, name: gateway };
  }
  return undefined;
}
