// How a bot run calls this server back: the address and the container network per setup, the port that answers only the two run paths,
// and that the harness hands both to the container.
import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { dockerArgs, dockerConfig, runCli } from "./chat/harness";
import { runToolsUrl } from "./computer/run-tools";
import {
  closeRunGateway,
  currentReach,
  openRunGateway,
  serverReach,
  UNREACHABLE,
} from "./server-reach";
import { rulesUrl } from "./workspace-rules/engine-hook";
import { engineRulesSettings } from "./workspace-rules/engine-hook-cli";
import { setRunGuard } from "./workspace-rules/run-guard";

const port = 45123;
const local = `http://127.0.0.1:${port}`;
const reach = (network: string, engine: "docker" | "podman", platform: NodeJS.Platform) =>
  serverReach({ container: { network, engine }, platform, port });

describe("the address and network of each setup", () => {
  test("runs on this computer use loopback", () => {
    for (const platform of ["linux", "darwin", "win32"] as const)
      expect(serverReach({ platform, port })).toEqual({ origin: local });
  });

  test("rootless Podman with pasta forwards this one port and nothing else", () => {
    expect(reach("pasta", "podman", "linux")).toEqual({
      origin: local,
      network: `pasta:-T,${port}`,
    });
    // What the administrator set stays.
    expect(reach("pasta:--mtu,1500", "podman", "linux")).toEqual({
      origin: local,
      network: `pasta:--mtu,1500,-T,${port}`,
    });
    expect(reach("pasta", "podman", "linux").network).not.toContain("map-host-loopback");
  });

  test("the host's network on Linux is this computer's loopback", () => {
    for (const engine of ["docker", "podman"] as const)
      expect(reach("host", engine, "linux")).toEqual({ origin: local });
  });

  test("on a Mac or Windows the engine's name for the computer, whatever the network", () => {
    for (const platform of ["darwin", "win32"] as const)
      for (const network of ["bridge", "host", "pasta", "my-net"]) {
        expect(reach(network, "podman", platform)).toEqual({
          origin: `http://host.containers.internal:${port}`,
        });
        expect(reach(network, "docker", platform)).toEqual({
          origin: `http://host.docker.internal:${port}`,
        });
      }
  });

  test("a network that does not lead to this computer is said", () => {
    for (const engine of ["docker", "podman"] as const) {
      for (const network of ["bridge", "my-net", "slirp4netns"])
        expect(reach(network, engine, "linux").problem).toBe("isolated_network");
      for (const platform of ["linux", "darwin"] as const)
        expect(reach("none", engine, platform).problem).toBe("no_network");
    }
    expect(reach("pasta", "docker", "linux").problem).toBe("isolated_network");
  });

  test("ZETTA_INTERNAL_URL wins over every setup and changes no network", () => {
    for (const network of ["pasta", "bridge", "none", "host"])
      expect(
        serverReach({
          internalUrl: "http://zetta.example.invalid:8080//",
          container: { network, engine: "podman" },
          platform: "linux",
          port,
        }),
      ).toEqual({ origin: "http://zetta.example.invalid:8080" });
  });
});

const saved = { ...process.env };
const platform = process.platform;
const setPlatform = (value: NodeJS.Platform) =>
  Object.defineProperty(process, "platform", { value, configurable: true });
const folders: string[] = [];
afterEach(async () => {
  setRunGuard(undefined);
  setPlatform(platform);
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  await closeRunGateway();
  await Promise.all(folders.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const podmanOnPasta = () => {
  delete process.env.ZETTA_INTERNAL_URL;
  Object.assign(process.env, {
    ZETTA_HARNESS_RUNTIME: "docker",
    ZETTA_DOCKER_BIN: "podman",
    ZETTA_CONTAINER_ENGINE: "podman",
    ZETTA_HARNESS_NETWORK: "pasta",
  });
};

describe("the port for runs", () => {
  test("answers the two run paths on loopback and no other", async () => {
    const asked: string[] = [];
    const n = openRunGateway((r) => (asked.push(new URL(r.url).pathname), new Response("app")));
    const get = async (path: string) => (await fetch(`http://127.0.0.1:${n}${path}`)).status;
    expect(await get("/api/run-tools/mcp")).toBe(200);
    expect(await get("/api/run-tools/rules")).toBe(200);
    for (const path of [
      "/",
      "/api/auth/sign-in/email",
      "/api/run-tools",
      "/api/run-tools/rules/",
      "/api/run-tools/rules/../../bots",
      "/api/run-tools/%72ules",
    ])
      expect(await get(path)).toBe(404);
    expect(asked).toEqual(["/api/run-tools/mcp", "/api/run-tools/rules"]);
    // Opening again (bun --hot) keeps the port and takes the new app.
    expect(openRunGateway(() => new Response("again"))).toBe(n);
    expect(await (await fetch(`http://127.0.0.1:${n}/api/run-tools/mcp`)).text()).toBe("again");
  });

  test("both URLs name it, and ZETTA_INTERNAL_URL still wins", () => {
    const n = openRunGateway(() => new Response());
    podmanOnPasta();
    setPlatform("linux");
    expect(rulesUrl()).toBe(`http://127.0.0.1:${n}/api/run-tools/rules`);
    expect(runToolsUrl()).toBe(`http://127.0.0.1:${n}/api/run-tools/mcp`);
    expect(currentReach().network).toBe(`pasta:-T,${n}`);
    setPlatform("darwin");
    expect(rulesUrl()).toBe(`http://host.containers.internal:${n}/api/run-tools/rules`);
    process.env.ZETTA_INTERNAL_URL = "http://zetta.example.invalid/";
    expect(rulesUrl()).toBe("http://zetta.example.invalid/api/run-tools/rules");
    expect(runToolsUrl()).toBe("http://zetta.example.invalid/api/run-tools/mcp");
  });

  test("the container argv carries the network of the reach", () => {
    openRunGateway(() => new Response());
    podmanOnPasta();
    const { network } = currentReach(process.env, "linux");
    const argv = dockerArgs(
      { ...dockerConfig()!, network: network! },
      { name: "x", argv: ["claude"], env: {} },
    );
    expect(argv[argv.indexOf("--network") + 1]).toBe(network!);
  });

  test("a reason known before the run goes to the hook", () => {
    const args = (unchecked?: string) => {
      const settings = engineRulesSettings({
        url: local,
        runtime: "container",
        ...(unchecked ? { unchecked } : {}),
      });
      return JSON.parse(settings).hooks.PreToolUse[0].hooks[0].args as string[];
    };
    expect(args().at(-1)).toBe(local);
    expect(args(UNREACHABLE.isolated_network).slice(-2)).toEqual([
      local,
      UNREACHABLE.isolated_network,
    ]);
  });
});

/** A container client that says it can run the CLI and writes down the arguments of each run. */
async function fakeClient() {
  const dir = await mkdtemp(join(tmpdir(), "zetta-reach-"));
  folders.push(dir);
  const path = join(dir, "podman");
  await writeFile(
    path,
    `#!/bin/sh
case "$*" in *--version) echo "2.1.312 (Claude Code)"; exit 0 ;; esac
# The end of a run also kills its container: only the run itself is written down.
[ "$1" = run ] || exit 0
printf '%s\\n' "$@" > "${dir}/args"
echo '{"type":"result","subtype":"success","is_error":false,"result":"ok"}'
`,
  );
  await chmod(path, 0o755);
  return { path, args: async () => (await readFile(join(dir, "args"), "utf8")).split("\n") };
}

describe.skipIf(platform === "win32")("a container run on Linux with rootless Podman", () => {
  const run = async (network: string, concerned: boolean) => {
    const n = openRunGateway(() => new Response());
    const client = await fakeClient();
    podmanOnPasta();
    Object.assign(process.env, { ZETTA_DOCKER_BIN: client.path, ZETTA_HARNESS_NETWORK: network });
    setPlatform("linux");
    setRunGuard(async () =>
      concerned ? { url: rulesUrl(), token: "t".repeat(43), revoke: () => {} } : undefined,
    );
    await runCli({
      harness: "claude-code",
      prompt: "say ok",
      model: null,
      userId: "u1",
      botId: "b1",
      resolve: () => client.path,
    });
    const args = await client.args();
    const settings = args.find((a) => a.startsWith("--settings="))?.slice("--settings=".length);
    return {
      port: n,
      network: args[args.indexOf("--network") + 1],
      hook: settings
        ? (JSON.parse(settings).hooks.PreToolUse[0].hooks[0].args as string[])
        : undefined,
    };
  };

  test("under a rule, pasta forwards the port the hook asks", async () => {
    const r = await run("pasta", true);
    expect(r.network).toBe(`pasta:-T,${r.port}`);
    expect(r.hook!.at(-1)).toBe(`http://127.0.0.1:${r.port}/api/run-tools/rules`);
  });

  test("with nothing to call back, the network is the configured one", async () => {
    expect((await run("pasta", false)).network).toBe("pasta");
  });

  test("on a bridge the hook is given the reason to answer with", async () => {
    const r = await run("bridge", true);
    expect(r.network).toBe("bridge");
    expect(r.hook!.at(-1)).toBe(UNREACHABLE.isolated_network);
  });
});
