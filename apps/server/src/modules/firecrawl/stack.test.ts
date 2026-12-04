import { describe, expect, test } from "bun:test";

import { containerBin, type RunResult } from "./runtime";
import { createStack, IMAGES, StackError } from "./stack";

const ok = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "" });
const fail = (stderr = "boom"): RunResult => ({ code: 1, stdout: "", stderr });
const GIB = 1024 ** 3;

/** A container engine that keeps what was run, enough to answer `ps`, `port` and `rm`. */
function engine(opts: { memory?: number; broken?: (args: string[]) => boolean } = {}) {
  const calls: string[][] = [];
  const containers = new Map<string, string>();
  const images = new Set<string>();
  const run = async (args: string[]): Promise<RunResult> => {
    calls.push(args);
    if (opts.broken?.(args)) return fail("no space left on device");
    const [verb] = args;
    if (verb === "info") return ok(JSON.stringify({ MemTotal: opts.memory ?? 8 * GIB }));
    if (verb === "image") return images.has(args[2]!) ? ok() : fail();
    if (verb === "pull") images.add(args[1]!);
    if (verb === "run") containers.set(args[args.indexOf("--name") + 1]!, "running");
    if (verb === "start") containers.set(args[1]!, "running");
    if (verb === "rm") containers.delete(args.at(-1)!);
    if (verb === "ps") return ok([...containers].map(([n, s]) => `${n} ${s}`).join("\n"));
    if (verb === "port") return ok("127.0.0.1:34000\n");
    return ok();
  };
  const stack = createStack({
    runtime: () => ({ bin: "fake", run }),
    fetch: (async () => new Response("up")) as unknown as typeof fetch,
    sleep: async () => {},
    freePort: () => 34000,
    env: {},
    readyMs: 0,
  });
  return { stack, calls, containers, images };
}
const runs = (calls: string[][]) => calls.filter((c) => c[0] === "run");

describe("whether it can run here", () => {
  test("no container engine", async () => {
    const stack = createStack({ runtime: () => null });
    expect(await stack.problem()).toContain("cannot run containers");
    await expect(stack.install()).rejects.toThrow(StackError);
    expect(await stack.containers()).toBe("none");
  });

  test("too little memory", async () => {
    const { stack } = engine({ memory: 2 * GIB });
    expect(await stack.problem()).toContain("memory");
  });

  test("an engine that does not answer", async () => {
    const { stack } = engine({ broken: (a) => a[0] === "info" });
    expect(await stack.problem()).toContain("does not answer");
  });

  test("the binary: the setting of the host, else docker, else podman", () => {
    expect(containerBin({ ZETTA_DOCKER_BIN: "/x/podman" }, () => null)).toBe("/x/podman");
    expect(containerBin({}, (n) => (n === "podman" ? "/bin/podman" : null))).toBe("/bin/podman");
    expect(containerBin({}, () => null)).toBeNull();
  });
});

describe("install", () => {
  test("pulls the pinned images, starts the stores before the rest, publishes only the API on this machine", async () => {
    const { stack, calls, containers } = engine();
    expect(await stack.install()).toBe("http://127.0.0.1:34000");
    for (const image of Object.values(IMAGES)) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(calls.filter((c) => c[0] === "pull")).toHaveLength(5);
    expect(runs(calls).map((c) => c[c.indexOf("--name") + 1])).toEqual(
      ["redis", "rabbitmq", "postgres", "browser", "api"].map((k) => `zetta-firecrawl-${k}`),
    );
    const published = runs(calls).filter((c) => c.includes("-p"));
    expect(published).toHaveLength(1);
    expect(published[0]![published[0]!.indexOf("-p") + 1]).toBe("127.0.0.1:34000:3002");
    // The stores are ready before the browser and the API start.
    const lastExec = calls.findLastIndex((c) => c[0] === "exec");
    const browser = calls.findIndex((c) => c[0] === "run" && c.includes("zetta-firecrawl-browser"));
    expect(lastExec).toBeLessThan(browser);
    expect(containers.size).toBe(5);
    expect(await stack.containers()).toBe("running");
    expect(await stack.address()).toBe("http://127.0.0.1:34000");
  });

  test("images already there are not pulled again", async () => {
    const { stack, calls, images } = engine();
    for (const image of Object.values(IMAGES)) images.add(image);
    await stack.install();
    expect(calls.filter((c) => c[0] === "pull")).toHaveLength(0);
  });

  test("a failure removes what was started and says why", async () => {
    const { stack, containers } = engine({
      broken: (a) => a[0] === "run" && a.includes("zetta-firecrawl-browser"),
    });
    await expect(stack.install()).rejects.toThrow("no space left on device");
    expect(containers.size).toBe(0);
  });

  test("a store that never gets ready is a failure", async () => {
    const { stack, containers } = engine({ broken: (a) => a[0] === "exec" });
    await expect(stack.install()).rejects.toThrow("did not become ready");
    expect(containers.size).toBe(0);
  });
});

describe("after a restart", () => {
  test("stopped containers are started again, in order", async () => {
    const { stack, calls, containers } = engine();
    await stack.install();
    for (const n of containers.keys()) containers.set(n, "exited");
    expect(await stack.containers()).toBe("stopped");
    calls.length = 0;
    await stack.ensureRunning();
    expect(calls.filter((c) => c[0] === "start").map((c) => c[1])).toEqual(
      ["redis", "rabbitmq", "postgres", "browser", "api"].map((k) => `zetta-firecrawl-${k}`),
    );
  });

  test("nothing installed: nothing started", async () => {
    const { stack, calls } = engine();
    await stack.ensureRunning();
    expect(calls.some((c) => c[0] === "start" || c[0] === "run")).toBe(false);
  });

  test("remove takes the containers, their data and the network", async () => {
    const { stack, calls, containers } = engine();
    await stack.install();
    calls.length = 0;
    await stack.remove();
    expect(containers.size).toBe(0);
    expect(calls.filter((c) => c[0] === "rm").every((c) => c.includes("--volumes"))).toBe(true);
    expect(calls.some((c) => c[0] === "network" && c[1] === "rm")).toBe(true);
  });
});

test("the boot sweeps of other containers never match these names", () => {
  for (const swept of ["zetta-run-", "zetta-browser-", "zetta-vm-", "zetta-playground-"])
    expect("zetta-firecrawl-api".startsWith(swept)).toBe(false);
});
