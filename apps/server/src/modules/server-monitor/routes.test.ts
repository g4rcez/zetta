import { describe, expect, test } from "bun:test";
import type { Database } from "@zetta/db";
import { createApp } from "../../app";
import { createIdentityAccess } from "../identity/access";
import type { ContainerReport } from "./containers";
import type { DatabaseStats } from "./db-stats";
import { createHttpStats } from "./http-stats";
import { createLogBuffer } from "./log-buffer";
import type { Point, Sampler } from "./sampler";
import { createServerMonitor } from "./service";
import type { WorkStats } from "./work-stats";

const origin = "https://app.example.invalid";

const point = (at: number): Point => ({
  at,
  windowMs: 5000,
  cpu: 12.5,
  load1: 0.4,
  memUsed: 4e9,
  memTotal: 8e9,
  swapUsed: 0,
  diskUsed: 1e11,
  diskTotal: 5e11,
  netRx: 1000,
  netTx: 500,
  rss: 2e8,
  heap: 1e8,
  loopLagMs: 3,
  requests: 10,
  errors4xx: 1,
  errors5xx: 0,
  p50: 12,
  p95: 80,
  p99: 120,
});

const containers: ContainerReport = {
  engine: "docker",
  availability: "ok",
  items: ["a", "b", "c"].map((n) => ({
    id: n,
    name: `zetta-run-${n}`,
    kind: "run" as const,
    image: "zetta-harness:latest",
    state: "running",
    status: "Up",
    createdAt: null,
    cpuPercent: 1,
    memUsed: 1e6,
    memLimit: 1e9,
  })),
};

const databaseStats: DatabaseStats = {
  version: "PostgreSQL 18.0",
  sizeBytes: 5e7,
  maxConnections: 100,
  backends: 2,
  pool: { max: 20, total: 2, idle: 1, waiting: 0 },
  cacheHit: 99.5,
  commits: 10,
  rollbacks: 0,
  deadlocks: 0,
  tables: [],
};

function app() {
  const logs = createLogBuffer(100);
  for (let i = 0; i < 5; i++)
    logs.push({
      at: new Date(1_700_000_000_000 + i * 1000).toISOString(),
      level: i === 3 ? "error" : "info",
      method: "GET",
      path: `/api/thing/${i}`,
      status: i === 3 ? 500 : 200,
      durationMs: 10,
      message: null,
    });
  const sampler = {
    latest: () => point(Date.now()),
    host: () => undefined,
    points: () => [point(Date.now())],
  } as unknown as Sampler;
  const work = {
    queue: async () => ({ pending: 1, running: 2, failed: 0, merged: 0, sent: 0, held: 0 }),
    series: async () => ({}),
    instances: async () => [],
  } as unknown as WorkStats;
  const monitor = createServerMonitor({
    db: {} as Database,
    sampler,
    http: createHttpStats(),
    logs,
    work,
    instanceId: () => undefined,
    containers: async () => containers,
    database: async () => databaseStats,
  });
  const auth = {
    api: {
      getSession: async ({ headers }: { headers: Headers }) => {
        const id = headers.get("cookie");
        return id
          ? {
              user: { id, name: "Fixture", email: "fixture@example.invalid" },
              session: { id: "s" },
            }
          : null;
      },
    },
    handler: () => new Response("auth"),
  };
  // `admin` set the server up (and so is root); `owner` runs a workspace of their own on it; anyone else is a member.
  const access = createIdentityAccess(auth, async (id) =>
    id === "owner" ? { isAdmin: true, isRoot: false } : { isAdmin: id === "admin" },
  );
  return createApp({
    auth,
    serverMonitor: { access, monitor },
    webOrigin: origin,
    desktopOrigins: [],
  });
}

const get = (a: ReturnType<typeof app>, path: string, user?: string) =>
  a.handle(
    new Request(`http://localhost/api/server${path}`, { headers: user ? { cookie: user } : {} }),
  );

const ROUTES = ["/overview", "/series", "/http", "/work", "/database", "/containers", "/logs"];

describe("server monitor access", () => {
  test("nobody signed in gets 401 on every route", async () => {
    const a = app();
    for (const path of ROUTES) expect((await get(a, path)).status).toBe(401);
  });

  test("a member and a workspace administrator that does not run the server get 403 on every route", async () => {
    const a = app();
    for (const user of ["member", "owner"])
      for (const path of ROUTES) expect((await get(a, path, user)).status).toBe(403);
  });

  test("whoever runs the server reads them all", async () => {
    const a = app();
    for (const path of ROUTES) expect((await get(a, path, "admin")).status).toBe(200);
  });
});

describe("server monitor answers", () => {
  test("the overview has the latest reading, the queue and the database", async () => {
    const body = (await (await get(app(), "/overview", "admin")).json()) as {
      now: Point;
      queue: { pending: number; running: number };
      database: { sizeBytes: number; cacheHit: number };
    };
    expect(body.now.cpu).toBe(12.5);
    expect(body.queue).toMatchObject({ pending: 1, running: 2 });
    expect(body.database).toMatchObject({ sizeBytes: 5e7, cacheHit: 99.5 });
  });

  test("the hour of this process is in minute steps, with a gap where nothing was read", async () => {
    const body = (await (await get(app(), "/series?range=1h", "admin")).json()) as {
      stepMs: number;
      at: number[];
      cpu: (number | null)[];
    };
    expect(body.stepMs).toBe(60_000);
    expect(body.at.length).toBe(61);
    expect(body.cpu.filter((v) => v !== null)).toEqual([12.5]);
  });

  test("a range or instance that is not one is a 400", async () => {
    const a = app();
    expect((await get(a, "/series?range=1y", "admin")).status).toBe(400);
    expect((await get(a, "/series?instance=nope", "admin")).status).toBe(400);
  });

  test("containers are a page, with the engine and its state", async () => {
    const body = (await (await get(app(), "/containers?limit=2", "admin")).json()) as {
      items: unknown[];
      nextCursor: string | null;
      engine: string;
      availability: string;
    };
    expect(body.items).toHaveLength(2);
    expect(body.nextCursor).not.toBeNull();
    expect(body).toMatchObject({ engine: "docker", availability: "ok" });
  });

  test("logs come newest first, a page at a time, and filter by level and text", async () => {
    const a = app();
    const first = (await (await get(a, "/logs?limit=2", "admin")).json()) as {
      items: { path: string; seq: number }[];
      nextCursor: string | null;
      buffered: number;
    };
    expect(first.items.map((e) => e.path)).toEqual(["/api/thing/4", "/api/thing/3"]);
    expect(first.buffered).toBe(5);
    const second = (await (
      await get(a, `/logs?limit=2&cursor=${first.nextCursor}`, "admin")
    ).json()) as { items: { path: string }[] };
    expect(second.items.map((e) => e.path)).toEqual(["/api/thing/2", "/api/thing/1"]);
    const errors = (await (await get(a, "/logs?level=error", "admin")).json()) as {
      items: { path: string }[];
      nextCursor: string | null;
    };
    expect(errors.items.map((e) => e.path)).toEqual(["/api/thing/3"]);
    expect(errors.nextCursor).toBeNull();
    const found = (await (await get(a, "/logs?q=thing/0", "admin")).json()) as {
      items: { path: string }[];
    };
    expect(found.items.map((e) => e.path)).toEqual(["/api/thing/0"]);
  });

  test("a cursor that cannot be read is a 400", async () => {
    expect((await get(app(), "/logs?cursor=not-a-cursor", "admin")).status).toBe(400);
  });
});
