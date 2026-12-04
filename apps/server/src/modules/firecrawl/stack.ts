import { containerPrefix } from "@zetta/core/zetta-home";

import { findRuntime, type ContainerRuntime, type RunResult } from "./runtime";

/**
 * The Firecrawl the server runs for everybody: five containers on a network of their own, from images pinned by digest. Only the API is
 * published, on 127.0.0.1, so nobody on the network can use it. Firecrawl itself refuses to scrape private and internal addresses.
 *
 * Checked against the pinned images: the API answers `GET /` when it is up, `/v2/scrape`, `/v2/map`, `/v2/crawl` and `/v2/search` work
 * with no key, there is no credits endpoint, and the whole stack uses about 2 GB of memory.
 */
const SERVICE_LABEL = "zetta.service";
const API_PORT = 3002;
const GIB = 1024 ** 3;
/** The memory of the engine and the free space of its store the stack needs. */
export const NEEDS_MEMORY = 3.5 * GIB;
export const NEEDS_DISK = 6 * GIB;

export const IMAGES = {
  redis:
    "docker.io/library/redis@sha256:5af80107c1eeecb484a2269b80a26d12bfa6521787da4663bd9f19f60a163483",
  rabbitmq:
    "docker.io/library/rabbitmq@sha256:e582c0bc7766f3342496d8485efb5a1df782b5ce3886ad017e2eaae442311f69",
  postgres:
    "ghcr.io/firecrawl/nuq-postgres@sha256:ee267d9b736b15939c8306029d138ec98b38896bcdfb62f7aaa54f5118b61426",
  browser:
    "ghcr.io/firecrawl/playwright-service@sha256:227ce3d8059173925a5a0697c63a1e947662cca934a609151651f578774edd5d",
  api: "ghcr.io/firecrawl/firecrawl@sha256:ef3c128b37e933637882335249c28f201c19568eb13bc03a30f5d2673b5e22bd",
} as const;

type Key = keyof typeof IMAGES;
type Piece = {
  key: Key;
  /** The host name the other containers use. */
  alias: string;
  memory: string;
  flags?: string[];
  env?: Record<string, string>;
  command?: string[];
  /** A command inside the container that succeeds when it is ready. */
  ready?: string[];
};

const POSTGRES = {
  POSTGRES_USER: "postgres",
  POSTGRES_PASSWORD: "postgres",
  POSTGRES_DB: "postgres",
};

/** In start order: the stores, then the browser, then the API that needs all of them. */
const PIECES: Piece[] = [
  {
    key: "redis",
    alias: "redis",
    memory: "256m",
    command: ["redis-server", "--bind", "0.0.0.0"],
    ready: ["redis-cli", "ping"],
  },
  {
    key: "rabbitmq",
    alias: "rabbitmq",
    memory: "512m",
    ready: ["rabbitmq-diagnostics", "-q", "check_running"],
  },
  {
    key: "postgres",
    alias: "nuq-postgres",
    memory: "512m",
    env: POSTGRES,
    ready: ["pg_isready", "-U", "postgres", "-d", "postgres"],
  },
  {
    key: "browser",
    alias: "playwright-service",
    memory: "1536m",
    flags: [
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--tmpfs",
      "/tmp/.cache:noexec,nosuid,size=512m",
    ],
    env: { PORT: "3000", MAX_CONCURRENT_PAGES: "4" },
  },
  {
    key: "api",
    alias: "api",
    memory: "2560m",
    env: {
      ...POSTGRES,
      HOST: "0.0.0.0",
      PORT: String(API_PORT),
      WORKER_PORT: "3005",
      ENV: "local",
      USE_DB_AUTHENTICATION: "false",
      REDIS_URL: "redis://redis:6379",
      REDIS_RATE_LIMIT_URL: "redis://redis:6379",
      PLAYWRIGHT_MICROSERVICE_URL: "http://playwright-service:3000/scrape",
      POSTGRES_HOST: "nuq-postgres",
      POSTGRES_PORT: "5432",
      NUQ_RABBITMQ_URL: "amqp://rabbitmq:5672",
      HARNESS_STARTUP_TIMEOUT_MS: "120000",
      NUM_WORKERS_PER_QUEUE: "2",
      CRAWL_CONCURRENT_REQUESTS: "4",
      MAX_CONCURRENT_JOBS: "2",
      BROWSER_POOL_SIZE: "2",
    },
    command: ["node", "dist/src/harness.js", "--start-docker"],
  },
];

export class StackError extends Error {}

export type StackProgress = { text: string; percent: number };
export type Containers = "none" | "stopped" | "running";

export type StackDeps = {
  runtime?: () => ContainerRuntime | null;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
  freePort?: () => number;
  env?: NodeJS.ProcessEnv;
  /** How long to wait for one piece to be ready. */
  readyMs?: number;
};

const freePort = () => {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
};

/** The last lines of what the engine said, short enough to show to a person. */
const tail = (r: RunResult) =>
  (r.stderr || r.stdout).trim().split("\n").slice(-2).join(" ").slice(0, 240);

export function createStack(deps: StackDeps = {}) {
  const runtimeOf = deps.runtime ?? findRuntime;
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  const readyMs = deps.readyMs ?? 180_000;
  const prefix = containerPrefix("firecrawl", deps.env ?? process.env);
  const name = (key: Key) => prefix + key;
  const network = `${prefix}net`;
  const label = `${SERVICE_LABEL}=${prefix}`;

  function runtime() {
    const found = runtimeOf();
    if (!found)
      throw new StackError(
        "This server cannot run containers. Install Podman or Docker, then try again.",
      );
    return found;
  }

  /** Why Firecrawl cannot be installed here, or null when it can. */
  async function problem(): Promise<string | null> {
    const found = runtimeOf();
    if (!found)
      return "This server cannot run containers. Install Podman or Docker, then try again.";
    const info = await found.run(["info", "--format", "{{json .}}"], 15_000);
    if (info.code !== 0) return "The container engine does not answer. Start it, then try again.";
    let data: {
      MemTotal?: number;
      host?: { memTotal?: number };
      store?: { graphRootAllocated?: number; graphRootUsed?: number };
    };
    try {
      data = JSON.parse(info.stdout) as typeof data;
    } catch {
      return null;
    }
    const memory = data.host?.memTotal ?? data.MemTotal;
    if (memory && memory < NEEDS_MEMORY)
      return `Firecrawl needs ${NEEDS_MEMORY / GIB} GB of memory and the container engine has ${(memory / GIB).toFixed(1)} GB.`;
    const { graphRootAllocated: size, graphRootUsed: used } = data.store ?? {};
    if (size && used !== undefined && size - used < NEEDS_DISK && !(await haveImages(found)))
      return `Firecrawl needs about ${NEEDS_DISK / GIB} GB of free space for its images.`;
    return null;
  }

  async function haveImages(found: ContainerRuntime) {
    for (const image of Object.values(IMAGES))
      if ((await found.run(["image", "inspect", image], 15_000)).code !== 0) return false;
    return true;
  }

  /** What the engine holds of this stack: read from it, so it is right after a restart. */
  async function containers(): Promise<Containers> {
    const found = runtimeOf();
    if (!found) return "none";
    const list = await found.run(
      ["ps", "-a", "--filter", `label=${label}`, "--format", "{{.Names}} {{.State}}"],
      15_000,
    );
    if (list.code !== 0) return "none";
    const states = new Map(
      list.stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split(" ") as [string, string]),
    );
    if (!states.size) return "none";
    return PIECES.every((p) => states.get(name(p.key)) === "running") ? "running" : "stopped";
  }

  /** The address of the running API, from the port the engine publishes. */
  async function address(): Promise<string | null> {
    const found = runtimeOf();
    if (!found) return null;
    const out = await found.run(["port", name("api"), `${API_PORT}/tcp`], 15_000);
    const port = out.code === 0 ? /:(\d+)\s*$/m.exec(out.stdout)?.[1] : undefined;
    return port ? `http://127.0.0.1:${port}` : null;
  }

  async function answers(url: string): Promise<boolean> {
    try {
      const res = await doFetch(`${url}/`, {
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function waitFor(what: string, check: () => Promise<boolean>) {
    const end = Date.now() + readyMs;
    do {
      if (await check()) return;
      await sleep(2000);
    } while (Date.now() < end);
    throw new StackError(`${what} did not become ready in time.`);
  }

  async function start(found: ContainerRuntime, piece: Piece, port: number) {
    const args = [
      "run",
      "-d",
      "--name",
      name(piece.key),
      "--label",
      label,
      "--network",
      network,
      "--network-alias",
      piece.alias,
      "--restart",
      "unless-stopped",
      "--memory",
      piece.memory,
      "--log-opt",
      "max-size=10m",
      ...(piece.flags ?? []),
      ...Object.entries(piece.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
      ...(piece.key === "api" ? ["-p", `127.0.0.1:${port}:${API_PORT}`] : []),
      IMAGES[piece.key],
      ...(piece.command ?? []),
    ];
    const r = await found.run(args, 120_000);
    if (r.code !== 0) throw new StackError(`Could not start Firecrawl (${piece.key}): ${tail(r)}`);
  }

  async function ready(found: ContainerRuntime, piece: Piece) {
    if (!piece.ready) return;
    await waitFor(
      `Firecrawl's ${piece.key}`,
      async () => (await found.run(["exec", name(piece.key), ...piece.ready!], 20_000)).code === 0,
    );
  }

  /** Removes the containers, their data and the network. The images stay, so installing again is fast. */
  async function remove() {
    const found = runtimeOf();
    if (!found) return;
    // A container that is not there is not an error.
    for (const piece of [...PIECES].reverse())
      await found.run(["rm", "--force", "--volumes", name(piece.key)], 60_000);
    await found.run(["network", "rm", network], 30_000);
    if ((await containers()) !== "none") throw new StackError("Could not remove Firecrawl.");
  }

  return {
    problem,
    containers,
    address,
    answers,
    remove,

    /** Installs from nothing and returns the address. A failure removes what was started. */
    async install(onProgress: (p: StackProgress) => void = () => {}): Promise<string> {
      const why = await problem();
      if (why) throw new StackError(why);
      const found = runtime();
      const images = Object.values(IMAGES);
      for (const [i, image] of images.entries()) {
        onProgress({ text: `Downloading ${i + 1} of ${images.length}`, percent: i * 15 });
        if ((await found.run(["image", "inspect", image], 15_000)).code === 0) continue;
        const pulled = await found.run(["pull", image], 30 * 60_000);
        if (pulled.code !== 0) throw new StackError(`The download failed: ${tail(pulled)}`);
      }
      onProgress({ text: "Starting", percent: 80 });
      await remove();
      try {
        const made = await found.run(["network", "create", network], 30_000);
        if (made.code !== 0) throw new StackError(`Could not create a network: ${tail(made)}`);
        const port = (deps.freePort ?? freePort)();
        const url = `http://127.0.0.1:${port}`;
        const stores = PIECES.filter((p) => p.ready);
        for (const piece of stores) await start(found, piece, port);
        for (const piece of stores) await ready(found, piece);
        for (const piece of PIECES.filter((p) => !p.ready)) await start(found, piece, port);
        onProgress({ text: "Waiting for Firecrawl to answer", percent: 90 });
        await waitFor("Firecrawl", () => answers(url));
        return url;
      } catch (e) {
        await remove().catch(() => {});
        throw e;
      }
    },

    /** Starts the containers of an installed stack that are stopped (after a reboot). Does nothing when there is none. */
    async ensureRunning(): Promise<void> {
      if ((await containers()) !== "stopped") return;
      const found = runtime();
      for (const piece of PIECES) {
        const r = await found.run(["start", name(piece.key)], 120_000);
        if (r.code !== 0)
          throw new StackError(`Could not start Firecrawl (${piece.key}): ${tail(r)}`);
        await ready(found, piece);
      }
    },
  };
}
export type Stack = ReturnType<typeof createStack>;
