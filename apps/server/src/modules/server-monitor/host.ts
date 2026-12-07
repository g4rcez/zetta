/**
 * What the machine and this process are doing right now, read from the operating system with no dependency. Every reading that a
 * platform cannot give is `null`, so the page shows a gap instead of a made-up number (a desktop install on macOS has no /proc).
 */
import { readFile, statfs } from "node:fs/promises";
import { cpus, freemem, hostname, loadavg, platform, release, totalmem, uptime } from "node:os";

export type CpuTimes = { idle: number; total: number };

/** The cumulative CPU time of every core, added up. Two readings make a percentage (`cpuPercent`). */
export function cpuTimes(cores = cpus()): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const { times } of cores) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

/** The share of CPU time spent working between two readings, 0 to 100. Null when no time went by. */
export function cpuPercent(before: CpuTimes, after: CpuTimes): number | null {
  const total = after.total - before.total;
  if (total <= 0) return null;
  const idle = after.idle - before.idle;
  return Math.min(100, Math.max(0, (1 - idle / total) * 100));
}

export type Meminfo = { total: number; available: number; swapTotal: number; swapFree: number };

/** `/proc/meminfo` (kB lines) in bytes. Null when the text is not that file. */
export function parseMeminfo(text: string): Meminfo | null {
  const kb = (key: string) => {
    const hit = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, "m").exec(text);
    return hit ? Number(hit[1]) * 1024 : undefined;
  };
  const total = kb("MemTotal");
  const available = kb("MemAvailable") ?? kb("MemFree");
  if (total === undefined || available === undefined) return null;
  return { total, available, swapTotal: kb("SwapTotal") ?? 0, swapFree: kb("SwapFree") ?? 0 };
}

/**
 * macOS `vm_stat`: memory in use as Activity Monitor counts it (apps, wired and compressed), not as `os.freemem()` does, which leaves out the
 * file cache the system hands back at once and so reads as nearly full on any Mac. Null when the text is not that output.
 */
export function parseVmStat(text: string): { used: number } | null {
  const size = /page size of (\d+) bytes/.exec(text)?.[1];
  const pages = (label: string) => {
    const hit = new RegExp(`^${label}:\\s+(\\d+)\\.`, "m").exec(text);
    return hit ? Number(hit[1]) : undefined;
  };
  const active = pages("Pages active");
  const wired = pages("Pages wired down");
  if (!size || active === undefined || wired === undefined) return null;
  return { used: (active + wired + (pages("Pages occupied by compressor") ?? 0)) * Number(size) };
}

/** macOS `sysctl -n vm.swapusage` (`total = 2048.00M  used = 1024.00M  free = ...`) in bytes. */
export function parseSwapUsage(text: string): { used: number; total: number } | null {
  const mb = (key: string) => {
    const hit = new RegExp(`${key} = (\\d+(?:\\.\\d+)?)([KMG])`).exec(text);
    if (!hit) return undefined;
    return Number(hit[1]) * { K: 1024, M: 1024 ** 2, G: 1024 ** 3 }[hit[2] as "K" | "M" | "G"];
  };
  const total = mb("total");
  const used = mb("used");
  return total === undefined || used === undefined ? null : { used, total };
}

export type NetTotals = { rx: number; tx: number };

/** `/proc/net/dev`: the bytes received and sent by every interface but loopback, added up since boot. Null when nothing parses. */
export function parseNetDev(text: string): NetTotals | null {
  let rx = 0;
  let tx = 0;
  let seen = false;
  for (const line of text.split("\n")) {
    const at = line.indexOf(":");
    if (at < 0) continue;
    const name = line.slice(0, at).trim();
    if (!name || name === "lo") continue;
    const fields = line
      .slice(at + 1)
      .trim()
      .split(/\s+/)
      .map(Number);
    // Field 0 is the bytes received, field 8 the bytes sent.
    if (fields.length < 9 || fields.some(Number.isNaN)) continue;
    rx += fields[0]!;
    tx += fields[8]!;
    seen = true;
  }
  return seen ? { rx, tx } : null;
}

export type DiskUsage = { path: string; used: number; total: number };

/** The space of the file system holding `path`. Null when the platform cannot say (or the path is gone). */
export async function diskUsage(path: string): Promise<DiskUsage | null> {
  try {
    const s = await statfs(path);
    const total = s.blocks * s.bsize;
    const used = total - s.bavail * s.bsize;
    return total > 0 ? { path, used, total } : null;
  } catch {
    return null;
  }
}

const readText = (path: string) => readFile(path, "utf8").catch(() => null);

/** Output of a command on this machine, or null when it is missing, fails or takes too long. */
async function command(argv: string[], timeoutMs = 2000): Promise<string | null> {
  try {
    const proc = Bun.spawn(argv, { stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    try {
      const text = await new Response(proc.stdout as ReadableStream).text();
      return (await proc.exited) === 0 ? text : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/** What a Mac says about memory, kept a little: it moves slowly and each reading starts two programs. */
let darwinMemory:
  | { at: number; used: number | null; swapUsed: number | null; swapTotal: number | null }
  | undefined;
async function readDarwinMemory(now: number) {
  if (darwinMemory && now - darwinMemory.at < 15_000) return darwinMemory;
  const [vm, swap] = await Promise.all([
    command(["vm_stat"]),
    command(["sysctl", "-n", "vm.swapusage"]),
  ]);
  const swapUsage = swap ? parseSwapUsage(swap) : null;
  darwinMemory = {
    at: now,
    used: (vm ? parseVmStat(vm) : null)?.used ?? null,
    swapUsed: swapUsage?.used ?? null,
    swapTotal: swapUsage?.total ?? null,
  };
  return darwinMemory;
}

export type HostReading = {
  /** Epoch milliseconds. */
  at: number;
  cpu: CpuTimes;
  loadavg: [number, number, number];
  memUsed: number;
  memTotal: number;
  swapUsed: number;
  swapTotal: number;
  /** Cumulative bytes since boot; null off Linux. A rate needs two readings. */
  net: NetTotals | null;
  disks: DiskUsage[];
};

/** One reading of the machine. `paths` are the file systems to measure (the root and the server's data folder, for example). */
export async function readHost(paths: readonly string[], now = Date.now()): Promise<HostReading> {
  const [meminfo, netdev, disks] = await Promise.all([
    readText("/proc/meminfo"),
    readText("/proc/net/dev"),
    Promise.all(paths.map(diskUsage)),
  ]);
  const mem = meminfo ? parseMeminfo(meminfo) : null;
  const mac = platform() === "darwin" ? await readDarwinMemory(now) : undefined;
  const memTotal = mem?.total ?? totalmem();
  const memUsed = mem
    ? mem.total - mem.available
    : Math.min(memTotal, mac?.used ?? totalmem() - freemem());
  // The same device can sit behind two of the paths: list each file system once, by its numbers.
  const seen = new Set<string>();
  const unique: DiskUsage[] = [];
  for (const d of disks) {
    if (!d) continue;
    const key = `${d.total}:${d.used}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(d);
  }
  return {
    at: now,
    cpu: cpuTimes(),
    loadavg: loadavg() as [number, number, number],
    memUsed,
    memTotal,
    swapUsed: mem ? mem.swapTotal - mem.swapFree : (mac?.swapUsed ?? 0),
    swapTotal: mem?.swapTotal ?? mac?.swapTotal ?? 0,
    net: netdev ? parseNetDev(netdev) : null,
    disks: unique,
  };
}

/** Bytes a second between two cumulative readings. Null when either is missing, or the counter went back (a reboot). */
export function rate(before: number | undefined, after: number | undefined, seconds: number) {
  if (before === undefined || after === undefined || seconds <= 0 || after < before) return null;
  return (after - before) / seconds;
}

export type ProcessReading = {
  rss: number;
  heapUsed: number;
  heapTotal: number;
  external: number;
  uptimeSeconds: number;
};

export function readProcess(): ProcessReading {
  const m = process.memoryUsage();
  return {
    rss: m.rss,
    heapUsed: m.heapUsed,
    heapTotal: m.heapTotal,
    external: m.external,
    uptimeSeconds: process.uptime(),
  };
}

export type HostFacts = {
  hostname: string;
  platform: string;
  release: string;
  cores: number;
  uptimeSeconds: number;
  runtime: string;
  pid: number;
};

/** What does not change while the server runs, plus the host's uptime. */
export function hostFacts(): HostFacts {
  return {
    hostname: hostname(),
    platform: platform(),
    release: release(),
    cores: cpus().length,
    uptimeSeconds: uptime(),
    runtime: `Bun ${Bun.version}`,
    pid: process.pid,
  };
}

/**
 * How late the event loop runs its timers: a loop that is busy answers late. The largest delay since the last read, in
 * milliseconds. `read` also starts the next window.
 */
export function createLagMonitor(intervalMs = 250) {
  let max = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    max = Math.max(max, now - last - intervalMs);
    last = now;
  }, intervalMs);
  timer.unref();
  return {
    read() {
      const out = Math.max(0, max);
      max = 0;
      return out;
    },
    stop: () => clearInterval(timer),
  };
}
