/**
 * How a bot run calls back to this server: the workspace rules hook (workspace-rules/engine-hook.ts) and the computer tools
 * (computer/run-tools.ts). The run gets a port of its own, on loopback only, that answers those two paths and nothing else; the rest of
 * the API stays out of reach. What differs per setup is how a container gets to that port (`serverReach`). `ZETTA_INTERNAL_URL` names
 * the address by hand and wins over all of it.
 */
import { containerRun, type Engine } from "./container-user";

/** Why a run cannot call back here: its containers have no network, or one that does not lead to this computer's loopback. */
export type ReachProblem = "no_network" | "isolated_network";

export type ServerReach = {
  /** The origin the run calls. */
  origin: string;
  /** The `--network` of a container that calls back, when it is not the configured one. */
  network?: string;
  problem?: ReachProblem;
};

export function serverReach(o: {
  internalUrl?: string | undefined;
  /** Unset when runs are processes of this computer. */
  container?: { network: string; engine: Engine } | undefined;
  platform: NodeJS.Platform;
  port: number;
}): ServerReach {
  if (o.internalUrl) return { origin: o.internalUrl.replace(/\/+$/, "") };
  const local = `http://127.0.0.1:${o.port}`;
  if (!o.container) return { origin: local };
  const { network, engine } = o.container;
  if (network === "none") return { origin: local, problem: "no_network" };
  // On a Mac or Windows the containers live in a VM, `--network host` included. The engine's name for the computer leads to its
  // loopback: all of it, which a container there can already reach, so nothing is added.
  if (o.platform === "darwin" || o.platform === "win32") {
    const host = engine === "podman" ? "host.containers.internal" : "host.docker.internal";
    return { origin: `http://${host}:${o.port}` };
  }
  if (network === "host") return { origin: local };
  // Rootless Podman: pasta carries this one port of the container's loopback to the same port of the host's. (`--map-host-loopback`
  // would open every port the host listens on, the database's too.)
  const [mode, ...options] = network.split(":");
  if (engine === "podman" && mode === "pasta")
    return { origin: local, network: `pasta:${[...options, `-T,${o.port}`].join(",")}` };
  // A bridge (rootful, or rootless Podman's) has a loopback of its own and no way to the host's.
  return { origin: local, problem: "isolated_network" };
}

/** The only paths the port for runs answers. Each takes nothing but the token of a run that is going. */
const RUN_PATHS = new Set(["/api/run-tools/mcp", "/api/run-tools/rules"]);
type Handler = (request: Request) => Response | Promise<Response>;
// Kept across `bun --hot` reloads, so the port stays and only one listener exists.
const slot = globalThis as { zettaRunGateway?: ReturnType<typeof Bun.serve> | undefined };

/** Opens the port bot runs call, on loopback only, in front of the app. Returns the port. */
export function openRunGateway(handle: Handler): number {
  const fetch = (request: Request) =>
    RUN_PATHS.has(new URL(request.url).pathname)
      ? handle(request)
      : new Response(null, { status: 404 });
  if (slot.zettaRunGateway) slot.zettaRunGateway.reload({ fetch });
  else
    slot.zettaRunGateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      // As the main listener: a computer action is silent for longer than Bun's default 10 seconds.
      idleTimeout: 120,
      maxRequestBodySize: 16 * 1024 * 1024,
      fetch,
    });
  return slot.zettaRunGateway.port!;
}

export async function closeRunGateway() {
  await slot.zettaRunGateway?.stop(true);
  slot.zettaRunGateway = undefined;
}

/** How a run that starts now reaches this server. Without the port for runs (a script, a test) it is the server's own. */
export function currentReach(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ServerReach {
  const port = slot.zettaRunGateway?.port ?? Number(env.PORT ?? 3000);
  if (env.ZETTA_INTERNAL_URL)
    return serverReach({ internalUrl: env.ZETTA_INTERNAL_URL, platform, port });
  return serverReach({ container: containerRun(env), platform, port });
}

/** What the bot is told, and passes on, when its tool call cannot be checked for a reason known before the run. */
export const UNREACHABLE: Record<ReachProblem, string> = {
  no_network:
    "Workspace rules: this tool call is refused because the bot's container has no network, so it cannot be checked. Do not try it again another way; tell the user in one line that whoever runs the server has to change ZETTA_HARNESS_NETWORK.",
  isolated_network:
    "Workspace rules: this tool call is refused because the bot's container cannot reach the Zetta server to check it. Do not try it again another way; tell the user in one line that whoever runs the server has to set ZETTA_HARNESS_NETWORK to pasta (rootless Podman) or ZETTA_INTERNAL_URL.",
};
