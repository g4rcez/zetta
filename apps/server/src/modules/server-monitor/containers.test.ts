import { describe, expect, test } from "bun:test";
import { containerPrefix } from "@zetta/core/zetta-home";
import {
  buildRows,
  listContainers,
  parseJsonRecords,
  parsePercent,
  parseSize,
  type Run,
} from "./containers";

const ENV = {} as NodeJS.ProcessEnv;
const run = containerPrefix("run", ENV);

const DOCKER_PS = [
  {
    ID: "abcdef1234567890",
    Names: `${run}one`,
    Image: "zetta-harness:latest",
    State: "running",
    Status: "Up 2 minutes",
    CreatedAt: "2026-12-07 03:58:00 +0000 UTC",
  },
  {
    ID: "ffff0000ffff0000",
    Names: "someone-elses-db",
    Image: "postgres",
    State: "running",
    Status: "Up 1 day",
  },
]
  .map((r) => JSON.stringify(r))
  .join("\n");
const DOCKER_STATS = JSON.stringify({
  Name: `${run}one`,
  CPUPerc: "12.50%",
  MemUsage: "10MiB / 1GiB",
  MemPerc: "0.98%",
});

const PODMAN_PS = JSON.stringify([
  {
    Id: "0123456789abcdef",
    Names: [`${run}two`],
    Image: "zetta-harness",
    State: "exited",
    Status: "Exited (0) 1 minute ago",
    Created: 1_796_000_000,
  },
]);
const PODMAN_STATS = JSON.stringify([
  { name: `${run}two`, cpu_percent: "0.00%", mem_usage: "5MB / 2GB" },
]);

describe("container output", () => {
  test("sizes and percentages are read from the engine's text", () => {
    expect(parseSize("10MiB")).toBe(10 * 1024 ** 2);
    expect(parseSize("1.5 GB")).toBe(1.5 * 1000 ** 3);
    expect(parseSize("512B")).toBe(512);
    expect(parseSize("lots")).toBeNull();
    expect(parsePercent("12.50%")).toBe(12.5);
    expect(parsePercent("--")).toBeNull();
  });

  test("Docker's one object a line and Podman's one array both parse, and a warning line is skipped", () => {
    expect(parseJsonRecords(DOCKER_PS)).toHaveLength(2);
    expect(parseJsonRecords(PODMAN_PS)).toHaveLength(1);
    expect(parseJsonRecords(`WARN something\n${DOCKER_STATS}`)).toHaveLength(1);
    expect(parseJsonRecords("")).toEqual([]);
  });

  test("only this install's containers are listed, with what they use", () => {
    const rows = buildRows(parseJsonRecords(DOCKER_PS), parseJsonRecords(DOCKER_STATS), ENV);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "abcdef123456",
      name: `${run}one`,
      kind: "run",
      state: "running",
      cpuPercent: 12.5,
      memUsed: 10 * 1024 ** 2,
      memLimit: 1024 ** 3,
    });
    expect(rows[0]!.createdAt).toBe("2026-12-07T03:58:00.000Z");
  });

  test("a virtual machine and the Firecrawl stack are listed too, by their own names", () => {
    const ps = [
      { ID: "a1", Names: "zetta-vm-0198f0a0-1111-7222-8333-444455556666", State: "running" },
      { ID: "b2", Names: `${containerPrefix("firecrawl", ENV)}api`, State: "running" },
      { ID: "c3", Names: "zetta-something-else", State: "running" },
    ];
    expect(buildRows(ps, [], ENV).map((r) => r.kind)).toEqual(["firecrawl", "vm"]);
  });

  test("a stopped Podman container has its start time from the unix stamp and no usage", () => {
    const [row] = buildRows(parseJsonRecords(PODMAN_PS), parseJsonRecords(PODMAN_STATS), ENV);
    expect(row).toMatchObject({
      state: "exited",
      kind: "run",
      cpuPercent: 0,
      memUsed: 5 * 1000 ** 2,
    });
    expect(row!.createdAt).toBe(new Date(1_796_000_000 * 1000).toISOString());
  });
});

describe("listing containers", () => {
  test("no engine on the host is a reason, not an error", async () => {
    expect(await listContainers({ env: ENV, engine: null })).toEqual({
      engine: null,
      availability: "unavailable",
      reason: "no-engine",
      items: [],
    });
  });

  test("the engine is asked for the list and the usage", async () => {
    const calls: string[][] = [];
    const fake: Run = async (argv) => {
      calls.push(argv);
      return argv.includes("ps") ? DOCKER_PS : DOCKER_STATS;
    };
    const report = await listContainers({ env: ENV, engine: "/usr/bin/docker", run: fake });
    expect(report.availability).toBe("ok");
    expect(report.items).toHaveLength(1);
    expect(calls.map((c) => c[1])).toEqual(["ps", "stats"]);
  });

  test("usage that cannot be read leaves the list, only without numbers", async () => {
    const fake: Run = async (argv) => {
      if (argv.includes("stats")) throw new Error("engine failed");
      return DOCKER_PS;
    };
    const report = await listContainers({ env: ENV, engine: "docker", run: fake });
    expect(report.items[0]).toMatchObject({ cpuPercent: null, memUsed: null });
  });

  test("an engine that fails or is too slow says so", async () => {
    const failing: Run = async () => {
      throw new Error("engine failed");
    };
    const slow: Run = async () => {
      throw new Error("timeout");
    };
    expect(await listContainers({ env: ENV, engine: "docker", run: failing })).toMatchObject({
      availability: "unavailable",
      reason: "failed",
    });
    expect(await listContainers({ env: ENV, engine: "docker", run: slow })).toMatchObject({
      availability: "unavailable",
      reason: "timeout",
    });
  });
});
