import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { connect as netConnect } from "node:net";
import { join } from "node:path";
import { containerUser, engineOf } from "../container-user";
import {
  browserDockerArgs,
  ComputerError,
  createComputerService,
  dockerBrowserConfig,
} from "./service";

const cfg = { bin: "docker", image: "zetta-browser:latest", memory: "1g", cpus: "1", pids: 512 };
const paths = { name: "b1", profileDir: "/data/p", egressDir: "/data/egress" };
describe("browser container configuration", () => {
  test("the container user owns the tmpfs mounts on Docker; podman, which refuses that option, gets a world-writable mode instead", () => {
    const mounts = (engine: "docker" | "podman") =>
      browserDockerArgs({ ...cfg, engine }, { ...paths, isolated: true }).filter(
        (x) => x.startsWith("/tmp:") || x.startsWith("/home/agent:"),
      );
    expect(mounts("docker")).toEqual([
      `/tmp:rw,size=256m,uid=${containerUser().uid}`,
      `/home/agent:rw,size=64m,uid=${containerUser().uid}`,
    ]);
    expect(mounts("podman")).toEqual([
      "/tmp:rw,size=256m,mode=1777",
      "/home/agent:rw,size=64m,mode=1777",
    ]);
    expect(
      dockerBrowserConfig({ ZETTA_BROWSER_RUNTIME: "docker", ZETTA_CONTAINER_ENGINE: "podman" }),
    ).toMatchObject({ engine: "podman" });
  });
  test("is off unless enabled; the container is hardened and published no port", () => {
    expect(dockerBrowserConfig({})).toBeUndefined();
    expect(dockerBrowserConfig({ ZETTA_BROWSER_RUNTIME: "docker" })).toMatchObject({
      image: "zetta-browser:latest",
    });
    const a = browserDockerArgs(cfg, { ...paths, isolated: true });
    const j = a.join(" ");
    for (const f of [
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--read-only",
      "--init",
      "--pids-limit 512",
      "--memory 1g",
      "-v /data/p:/profile:rw",
    ])
      expect(j).toContain(f);
    expect(j).not.toContain("--privileged");
    expect(j).not.toContain("--network host");
    expect(a).not.toContain("-p");
  });
  test("an isolated container has no network and reaches the world only through the mounted egress socket", () => {
    const j = browserDockerArgs(cfg, { ...paths, isolated: true }).join(" ");
    expect(j).toContain("--network none");
    expect(j).toContain("-v /data/egress:/run/zetta/egress:ro");
  });
  test("when private addresses are allowed the container keeps Docker's default network and gets no egress mount", () => {
    const j = browserDockerArgs(cfg, { ...paths, isolated: false }).join(" ");
    expect(j).not.toContain("--network");
    expect(j).not.toContain("/run/zetta/egress");
  });
});

describe("a browser that goes out through the person's computer", () => {
  test("does not start without a computer that is ready, and says what to do", async () => {
    const root = await mkdtemp(join(process.cwd(), ".zetta-browser-test-"));
    try {
      let asked: unknown;
      const svc = createComputerService({
        docker: { ...cfg, engine: "docker" },
        root,
        homeRoute: async (who) => ((asked = who), undefined),
      });
      const e = await svc.start("hu1", "b-bot1", { botId: "bot1" }).catch((x) => x);
      expect(e).toBeInstanceOf(ComputerError);
      expect((e as ComputerError).code).toBe("UNAVAILABLE");
      expect((e as ComputerError).detail).toContain("Share this computer");
      expect(asked).toEqual({ userId: "hu1", botId: "bot1" });
      // Nothing was started or left behind for the next attempt.
      expect(await svc.list("hu1")).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test("a browser that runs on the host never goes out through the person's computer: its proxy would be a loopback port anyone here could use", async () => {
    const root = await mkdtemp(join(process.cwd(), ".zetta-browser-test-"));
    try {
      let asked = 0;
      const svc = createComputerService({
        root,
        homeRoute: async () => (
          asked++,
          async () => {
            throw new Error("must not be used");
          }
        ),
      });
      const e = await svc.start("hu3", "b-bot1", { botId: "bot1" }).catch((x) => x);
      expect(e).toBeInstanceOf(ComputerError);
      expect((e as ComputerError).code).toBe("UNSUPPORTED");
      expect((e as ComputerError).detail).toContain("containers");
      // The route was never even asked for, and nothing was left running.
      expect(asked).toBe(0);
      expect(await svc.list("hu3")).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test("a server with no route at all refuses it the same way", async () => {
    const root = await mkdtemp(join(process.cwd(), ".zetta-browser-test-"));
    try {
      const svc = createComputerService({ docker: { ...cfg, engine: "docker" }, root });
      expect(
        await svc.start("hu2", "b-bot1", { botId: "bot1" }).then(
          () => "started",
          (x) => (x as ComputerError).code,
        ),
      ).toBe("UNAVAILABLE");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

// Real containers: opt-in (needs docker and `docker build -t zetta-browser:latest docker/browser`).
// On macOS with a podman machine the temp folder must be one the machine shares (TMPDIR=/private/tmp/...): bind mounts from /var/folders fail.
const real = process.env.ZETTA_DOCKER_TEST === "1" ? describe : describe.skip;
real("computer sessions in docker (real)", () => {
  let root: string;
  const server = Bun.serve({
    port: 0,
    hostname: "0.0.0.0",
    fetch: () =>
      new Response("<html><body><h1>Hello from the host</h1></body></html>", {
        headers: { "content-type": "text/html" },
      }),
  });
  const names = async () => {
    const p = Bun.spawn(
      ["docker", "ps", "--filter", "name=zetta-browser-", "--format", "{{.Names}}"],
      { stdout: "pipe", env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } },
    );
    return (await new Response(p.stdout).text()).trim();
  };
  afterAll(async () => {
    server.stop(true);
    if (root) await rm(root, { recursive: true, force: true });
  });

  test("a session runs in its own container, reads a page, is isolated from the host filesystem, and the container disappears on close", async () => {
    root = await mkdtemp(join(process.cwd(), ".zetta-browser-test-"));
    const svc = createComputerService({
      docker: { ...cfg, engine: engineOf("docker") },
      root,
      allowPrivate: true,
    });
    try {
      await svc.start("du1", "p1");
      expect((await names()).split("\n").filter(Boolean)).toHaveLength(1);
      const text = await svc.read("du1", "p1", `http://host.docker.internal:${server.port}/`);
      expect(text).toContain("Hello from the host");
      expect((await svc.screenshot("du1", "p1")).length).toBeGreaterThan(1000);
      // file:// is blocked by policy and the container cannot see host files either way
      expect(
        await svc.act("du1", "p1", "agent", { type: "open", url: "file:///etc/hostname" }).then(
          () => "ok",
          (e) => (e as ComputerError).code,
        ),
      ).not.toBe("ok");
      await svc.close("du1", "p1");
      await Bun.sleep(1500);
      expect(await names()).toBe("");
    } finally {
      await svc.closeAll();
    }
  }, 180_000);

  // Skipped on macOS on purpose: the engine runs in a VM there (Podman machine, Docker Desktop), and the route is a unix socket made on
  // the host in a bind-mounted folder. The container sees the socket file but `connect` is refused: sockets do not cross the VM's
  // shared folder. It runs on Linux, where the engine shares the host's kernel.
  test.skipIf(process.platform === "darwin")(
    "a browser started to go out through the person's computer reaches the site only by that route, and its proxy and folder go away on close",
    async () => {
      root ??= await mkdtemp(join(process.cwd(), ".zetta-browser-test-"));
      // The public name below is the real example.com on the internet, which says something else: the words below can only come by the route.
      const site = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: (req) =>
          new Response(
            `<html><body><h1>Seen from the person's computer</h1><p>host ${req.headers.get("host")}</p></body></html>`,
            { headers: { "content-type": "text/html" } },
          ),
      });
      const routed: { host: string; port: number }[] = [];
      const svc = createComputerService({
        docker: { ...cfg, engine: engineOf("docker") },
        root,
        homeRoute: async () => async (host, port) => {
          routed.push({ host, port });
          return netConnect({ host: "127.0.0.1", port: Number(site.port) });
        },
      });
      try {
        await svc.start("du4", "p-home", { botId: "bot1" });
        const text = await svc.read("du4", "p-home", "http://example.com/");
        expect(text).toContain("Seen from the person's computer");
        // The request was for the name the page asked for, not for whatever the route dialed.
        expect(text).toContain("host example.com");
        expect(routed).toContainEqual({ host: "example.com", port: 80 });
        await svc.close("du4", "p-home");
        await Bun.sleep(1500);
        expect(await names()).toBe("");
        const left = await Array.fromAsync(
          new Bun.Glob("egress/home-*").scan({ cwd: root, onlyFiles: false }),
        );
        expect(left).toEqual([]);
      } finally {
        await svc.closeAll();
        site.stop(true);
      }
    },
    180_000,
  );

  test("two users get two separate containers; the SSRF policy still applies in docker mode", async () => {
    const svc = createComputerService({
      docker: { ...cfg, engine: engineOf("docker") },
      root,
      allowPrivate: false,
    });
    try {
      await svc.start("du2", "a");
      await svc.start("du3", "a");
      expect((await names()).split("\n").filter(Boolean)).toHaveLength(2);
      expect(
        await svc
          .act("du2", "a", "agent", {
            type: "open",
            url: "http://169.254.169.254/latest/meta-data",
          })
          .then(
            () => "ok",
            (e) => (e as ComputerError).code,
          ),
      ).toBe("BLOCKED_URL");
      expect(
        await svc.screenshot("du3", "zzz").then(
          () => "ok",
          (e) => (e as ComputerError).code,
        ),
      ).toBe("NOT_FOUND");
    } finally {
      await svc.closeAll();
    }
    await Bun.sleep(1500);
    expect(await names()).toBe("");
  }, 180_000);
});
