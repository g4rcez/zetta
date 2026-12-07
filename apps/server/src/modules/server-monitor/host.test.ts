import { describe, expect, test } from "bun:test";
import {
  cpuPercent,
  diskUsage,
  parseMeminfo,
  parseNetDev,
  parseSwapUsage,
  parseVmStat,
  rate,
  readHost,
} from "./host";

const MEMINFO = `MemTotal:       16384000 kB
MemFree:         1000000 kB
MemAvailable:    8192000 kB
Buffers:          100000 kB
SwapTotal:       2048000 kB
SwapFree:        1024000 kB
`;

const NETDEV = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9999999   100    0    0    0     0          0         0  9999999   100    0    0    0     0       0          0
  eth0: 1000      10     0    0    0     0          0         0  2000      20     0    0    0     0       0          0
  eth1: 500       5      0    0    0     0          0         0  300       3      0    0    0     0       0          0
`;

describe("host readings", () => {
  test("/proc/meminfo is read in bytes, with memory available and swap", () => {
    expect(parseMeminfo(MEMINFO)).toEqual({
      total: 16384000 * 1024,
      available: 8192000 * 1024,
      swapTotal: 2048000 * 1024,
      swapFree: 1024000 * 1024,
    });
  });

  test("memory falls back to MemFree when the kernel has no MemAvailable, and text that is not meminfo is null", () => {
    expect(parseMeminfo("MemTotal: 100 kB\nMemFree: 40 kB\n")?.available).toBe(40 * 1024);
    expect(parseMeminfo("hello")).toBeNull();
  });

  test("network totals add every interface but loopback, and a file with none is null", () => {
    expect(parseNetDev(NETDEV)).toEqual({ rx: 1500, tx: 2300 });
    expect(parseNetDev("nothing here")).toBeNull();
  });

  test("cpu is the share of time not idle between two readings, and null when no time went by", () => {
    expect(cpuPercent({ idle: 100, total: 200 }, { idle: 150, total: 300 })).toBe(50);
    expect(cpuPercent({ idle: 100, total: 200 }, { idle: 100, total: 300 })).toBe(100);
    expect(cpuPercent({ idle: 5, total: 10 }, { idle: 5, total: 10 })).toBeNull();
  });

  test("a rate is bytes a second, and a counter that went back (a reboot) or a missing reading is null", () => {
    expect(rate(1000, 6000, 5)).toBe(1000);
    expect(rate(6000, 1000, 5)).toBeNull();
    expect(rate(undefined, 1000, 5)).toBeNull();
    expect(rate(1, 2, 0)).toBeNull();
  });

  test("the file system of a real folder has a size, and one that is gone is null", async () => {
    const here = await diskUsage(import.meta.dir);
    expect(here?.total).toBeGreaterThan(0);
    expect(here!.used).toBeLessThanOrEqual(here!.total);
    expect(await diskUsage("/this/folder/does/not/exist")).toBeNull();
  });

  test("a reading of this machine lists each file system once", async () => {
    const reading = await readHost([
      import.meta.dir,
      import.meta.dir,
      "/this/folder/does/not/exist",
    ]);
    expect(reading.memTotal).toBeGreaterThan(0);
    expect(reading.memUsed).toBeLessThanOrEqual(reading.memTotal);
    expect(reading.disks).toHaveLength(1);
    expect(reading.loadavg).toHaveLength(3);
  });

  test("a Mac's memory in use is apps, wired and compressed pages, not what os.freemem leaves out", () => {
    const vmstat = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                            100000.
Pages inactive:                           90000.
Pages wired down:                         50000.
Pages occupied by compressor:             20000.
`;
    expect(parseVmStat(vmstat)).toEqual({ used: (100000 + 50000 + 20000) * 16384 });
    expect(parseVmStat("nothing")).toBeNull();
  });

  test("a Mac's swap is read in bytes from the sysctl line", () => {
    expect(
      parseSwapUsage("total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)"),
    ).toEqual({
      total: 2048 * 1024 ** 2,
      used: 1024.5 * 1024 ** 2,
    });
    expect(parseSwapUsage("total = 1.00G  used = 0.00M  free = 1.00G")?.total).toBe(1024 ** 3);
    expect(parseSwapUsage("nope")).toBeNull();
  });
});
