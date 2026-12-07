/**
 * The containers this install started (bot runs, browsers, playgrounds, VMs) with what each one uses, read from the container engine
 * on the host (`docker` or `podman`). Both print JSON, in different shapes (Docker one object a line, Podman one array), so the parser
 * takes either. An engine that is missing or does not answer is a reason on the page, never an error: most installs run no containers.
 */
import { containerPrefix } from "@zetta/core/zetta-home";

export const CONTAINER_KINDS = ["run", "browser", "playground", "firecrawl", "vm"] as const;
export type ContainerKind = (typeof CONTAINER_KINDS)[number];

export type ContainerRow = {
  id: string;
  name: string;
  kind: ContainerKind;
  image: string | null;
  state: string;
  status: string | null;
  /** When it started, ISO. */
  createdAt: string | null;
  cpuPercent: number | null;
  memUsed: number | null;
  memLimit: number | null;
};

export type ContainerReport =
  | { engine: string; availability: "ok"; items: ContainerRow[] }
  | {
      engine: string | null;
      availability: "unavailable";
      reason: "no-engine" | "timeout" | "failed";
      items: [];
    };

const UNITS: Record<string, number> = {
  b: 1,
  kb: 1000,
  mb: 1000 ** 2,
  gb: 1000 ** 3,
  tb: 1000 ** 4,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
  tib: 1024 ** 4,
};

/** `10.5MiB`, `1.2 GB`, `512B` as bytes. Null for anything else. */
export function parseSize(text: unknown): number | null {
  if (typeof text !== "string") return null;
  const hit = /^\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]*)\s*$/.exec(text);
  if (!hit) return null;
  const unit = UNITS[(hit[2] || "b").toLowerCase()];
  return unit === undefined ? null : Number(hit[1]) * unit;
}

/** `12.34%` as 12.34. */
export function parsePercent(text: unknown): number | null {
  if (typeof text === "number") return Number.isFinite(text) ? text : null;
  if (typeof text !== "string") return null;
  const n = Number.parseFloat(text);
  return Number.isFinite(n) ? n : null;
}

/** Docker prints one JSON object a line, Podman one array: either gives the objects. */
export function parseJsonRecords(text: string): Record<string, unknown>[] {
  const body = text.trim();
  if (!body) return [];
  try {
    const whole = JSON.parse(body) as unknown;
    if (Array.isArray(whole))
      return whole.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
    if (whole && typeof whole === "object") return [whole as Record<string, unknown>];
  } catch {
    // Not one document: one object a line.
  }
  const out: Record<string, unknown>[] = [];
  for (const line of body.split("\n")) {
    try {
      const one = JSON.parse(line) as unknown;
      if (one && typeof one === "object") out.push(one as Record<string, unknown>);
    } catch {
      // A line that is not JSON (a warning from the engine) is skipped.
    }
  }
  return out;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

function nameOf(record: Record<string, unknown>): string | null {
  const raw = record.Names ?? record.Name ?? record.name;
  if (Array.isArray(raw)) return str(raw[0]);
  // Docker lists several names comma separated.
  return str(raw)?.split(",")[0]?.replace(/^\//, "") ?? null;
}

function kindOf(name: string, env: NodeJS.ProcessEnv): ContainerKind | undefined {
  for (const kind of CONTAINER_KINDS) if (name.startsWith(containerPrefix(kind, env))) return kind;
  // A virtual machine's container is named `zetta-vm-<id>` whatever the install (computer/vm.ts).
  return name.startsWith("zetta-vm-") ? "vm" : undefined;
}

function createdOf(record: Record<string, unknown>): string | null {
  const unix = record.Created ?? record.created;
  if (typeof unix === "number" && unix > 0) return new Date(unix * 1000).toISOString();
  const at = str(record.CreatedAt);
  if (!at) return null;
  const when = new Date(at.replace(/ [A-Z]{3,4}$/, "").replace(" +0000", "Z"));
  return Number.isNaN(+when) ? null : when.toISOString();
}

/** The containers of this install from `ps` and `stats` output. Containers of another install, or of nothing of ours, are left out. */
export function buildRows(
  ps: Record<string, unknown>[],
  stats: Record<string, unknown>[],
  env: NodeJS.ProcessEnv = process.env,
): ContainerRow[] {
  const usage = new Map<string, Record<string, unknown>>();
  for (const s of stats) {
    const name = nameOf(s);
    if (name) usage.set(name, s);
  }
  const rows: ContainerRow[] = [];
  for (const record of ps) {
    const name = nameOf(record);
    if (!name) continue;
    const kind = kindOf(name, env);
    if (!kind) continue;
    const s = usage.get(name);
    const mem = str(s?.MemUsage ?? s?.mem_usage)?.split("/") ?? [];
    rows.push({
      id: (str(record.ID) ?? str(record.Id) ?? name).slice(0, 12),
      name,
      kind,
      image: str(record.Image),
      state: (str(record.State) ?? "unknown").toLowerCase(),
      status: str(record.Status),
      createdAt: createdOf(record),
      cpuPercent: parsePercent(s?.CPUPerc ?? s?.cpu_percent ?? s?.CPU),
      memUsed: parseSize(mem[0]),
      memLimit: parseSize(mem[1]),
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** Runs the engine and gives its output; throws on a failure or when it takes longer than `timeoutMs`. */
export type Run = (argv: string[], timeoutMs: number) => Promise<string>;

export const runEngine: Run = async (argv, timeoutMs) => {
  const proc = Bun.spawn(argv, {
    stdout: "pipe",
    stderr: "ignore",
    // The engine gets what it needs to find its socket and nothing of the server's secrets.
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);
  try {
    const text = await new Response(proc.stdout as ReadableStream).text();
    if ((await proc.exited) !== 0) throw new Error(timedOut ? "timeout" : "engine failed");
    return text;
  } finally {
    clearTimeout(timer);
  }
};

/** The engine to ask: the one named by `ZETTA_DOCKER_BIN`, else `docker`, else `podman`, whichever is installed. */
export function findEngine(env: NodeJS.ProcessEnv = process.env, which = Bun.which): string | null {
  for (const bin of [env.ZETTA_DOCKER_BIN, "docker", "podman"]) {
    if (!bin) continue;
    const found = which(bin);
    if (found) return found;
  }
  return null;
}

export async function listContainers(
  options: { env?: NodeJS.ProcessEnv; run?: Run; engine?: string | null; timeoutMs?: number } = {},
): Promise<ContainerReport> {
  const env = options.env ?? process.env;
  const run = options.run ?? runEngine;
  const timeoutMs = options.timeoutMs ?? 5000;
  const engine = options.engine === undefined ? findEngine(env) : options.engine;
  if (!engine) return { engine: null, availability: "unavailable", reason: "no-engine", items: [] };
  const label = engine.split("/").pop() ?? engine;
  try {
    const [ps, stats] = await Promise.all([
      run([engine, "ps", "--all", "--format", "json"], timeoutMs),
      // Stats of a stopped container are an error in some engines: it is only a gap in the table.
      run([engine, "stats", "--no-stream", "--format", "json"], timeoutMs).catch(() => ""),
    ]);
    return {
      engine: label,
      availability: "ok",
      items: buildRows(parseJsonRecords(ps), parseJsonRecords(stats), env),
    };
  } catch (e) {
    const timedOut = e instanceof Error && e.message === "timeout";
    return {
      engine: label,
      availability: "unavailable",
      reason: timedOut ? "timeout" : "failed",
      items: [],
    };
  }
}
