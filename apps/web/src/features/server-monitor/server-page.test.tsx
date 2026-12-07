import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";
import type {
  ContainerPage,
  DatabaseReport,
  HttpReport,
  LogPage,
  MetricSeries,
  Overview,
  WorkReport,
} from "./server-api";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const AT = Array.from({ length: 6 }, (_, i) => 1_796_000_000_000 + i * 30_000);
const col = (...v: (number | null)[]) => v;
const SERIES: MetricSeries = {
  stepMs: 30_000,
  at: AT,
  cpu: col(null, 10, 20, 30, 45, 40),
  load1: col(0.2, 0.3, 0.4, 0.5, 0.6, 0.5),
  memUsed: col(4e9, 4e9, 4e9, 4e9, 4e9, 4e9),
  memTotal: col(8e9, 8e9, 8e9, 8e9, 8e9, 8e9),
  swapUsed: col(0, 0, 0, 0, 0, 0),
  diskUsed: col(1e11, 1e11, 1e11, 1e11, 1e11, 1e11),
  diskTotal: col(5e11, 5e11, 5e11, 5e11, 5e11, 5e11),
  netRx: col(null, null, null, null, null, null),
  netTx: col(null, null, null, null, null, null),
  rss: col(2e8, 2e8, 2e8, 2e8, 2e8, 2e8),
  heap: col(1e8, 1e8, 1e8, 1e8, 1e8, 1e8),
  loopLagMs: col(1, 2, 1, 3, 1, 2),
  rpm: col(60, 70, 80, 90, 120, 100),
  errors4xx: col(1, 1, 1, 1, 1, 1),
  errors5xx: col(0, 0, 0, 0, 3, 0),
  p50: col(10, 11, 12, 10, 11, 12),
  p95: col(80, 85, 90, 80, 95, 90),
  p99: col(120, 130, 140, 120, 150, 140),
};
const OVERVIEW: Overview = {
  instance: {
    id: "00000000-0000-7000-8000-0000000000a1",
    name: "zetta-one",
    role: "all",
    version: "abc1234",
    startedAt: "2026-12-07T01:00:00.000Z",
  },
  host: {
    hostname: "zetta-host",
    platform: "linux",
    release: "6.8",
    cores: 8,
    uptimeSeconds: 183_600,
    runtime: "Bun 1.3",
    pid: 1,
    loadavg: [0.45, 0.4, 0.3],
    disks: [{ path: "/", used: 1e11, total: 5e11 }],
  },
  process: { rss: 2e8, heapUsed: 1e8, heapTotal: 2e8, external: 0, uptimeSeconds: 7200 },
  now: {
    at: AT[5]!,
    windowMs: 5000,
    cpu: 40,
    load1: 0.5,
    memUsed: 4e9,
    memTotal: 8e9,
    swapUsed: 0,
    diskUsed: 1e11,
    diskTotal: 5e11,
    netRx: null,
    netTx: null,
    rss: 2e8,
    heap: 1e8,
    loopLagMs: 2,
    requests: 8,
    errors4xx: 0,
    errors5xx: 0,
    p50: 10,
    p95: 80,
    p99: 120,
  },
  queue: { pending: 3, running: 2, failed: 1, merged: 0, sent: 0, held: 0 },
  database: { sizeBytes: 5e7, maxConnections: 100, connections: 12, cacheHit: 99.5 },
  instances: 1,
};
const HTTP: HttpReport = {
  routes: [{ route: "/api/bots/:id", requests: 120, errors4xx: 2, errors5xx: 1, p50: 12, p95: 90 }],
  latency: {
    edgesMs: [5, 10, 25],
    counts: [10, 20, 5, 1],
    p50: 10,
    p95: 25,
    p99: 40,
    requests: 36,
  },
};
const BUCKETS = AT;
const WORK: WorkReport = {
  series: {
    stepMs: 30_000,
    buckets: BUCKETS,
    turnsOk: [1, 2, 3, 4, 5, 6],
    turnsFailed: [0, 0, 1, 0, 0, 0],
    turnsOther: [0, 0, 0, 0, 0, 0],
    tokensInput: [100, 0, 0, 0, 0, 0],
    tokensOutput: [50, 0, 0, 0, 0, 0],
    tokensCache: [0, 0, 0, 0, 0, 0],
  },
  queue: OVERVIEW.queue,
  units: [
    {
      name: "agenda",
      runs: 4,
      failures: 1,
      lastRunAt: "2026-12-07T04:00:00.000Z",
      lastMs: 120,
      lastError: "TypeError",
    },
  ],
  instances: [
    {
      id: OVERVIEW.instance!.id,
      name: "zetta-one",
      role: "all",
      version: "abc1234",
      startedAt: "2026-12-07T01:00:00.000Z",
      heartbeatAt: "2026-12-07T04:00:00.000Z",
      state: "live",
    },
  ],
};
const DATABASE: DatabaseReport = {
  version: "PostgreSQL 18.0",
  sizeBytes: 5e7,
  maxConnections: 100,
  backends: 12,
  pool: { max: 20, total: 3, idle: 1, waiting: 0 },
  cacheHit: 99.5,
  commits: 1000,
  rollbacks: 3,
  deadlocks: 0,
  tables: [{ name: "message", bytes: 4e6, rows: 1200 }],
};
let containers: ContainerPage = {
  items: [],
  nextCursor: null,
  engine: "docker",
  availability: "ok",
};
const LOGS: LogPage = {
  items: [
    {
      seq: 3,
      at: "2026-12-07T04:00:03.000Z",
      level: "error",
      method: "GET",
      path: "/api/boom",
      status: 500,
      durationMs: 12,
      message: "kaboom",
    },
    {
      seq: 2,
      at: "2026-12-07T04:00:02.000Z",
      level: "info",
      method: "GET",
      path: "/api/ok",
      status: 200,
      durationMs: 3,
      message: null,
    },
  ],
  nextCursor: "next-page",
  buffered: 250,
};

let admin = true;
const asked: string[] = [];
globalThis.fetch = (async (input: URL | Request | string) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  asked.push(`${url.pathname}${url.search}`);
  const ok = (body: unknown) => Response.json(body);
  if (url.pathname === "/api/identity/status")
    return ok({ state: "active", userId: "u1", isAdmin: admin });
  if (url.pathname === "/api/server/overview") return ok(OVERVIEW);
  if (url.pathname === "/api/server/series") return ok(SERIES);
  if (url.pathname === "/api/server/http") return ok(HTTP);
  if (url.pathname === "/api/server/work") return ok(WORK);
  if (url.pathname === "/api/server/database") return ok(DATABASE);
  if (url.pathname === "/api/server/containers") return ok(containers);
  if (url.pathname === "/api/server/logs")
    return ok(
      url.searchParams.get("cursor")
        ? {
            items: [{ ...LOGS.items[1]!, seq: 1, path: "/api/older" }],
            nextCursor: null,
            buffered: 250,
          }
        : LOGS,
    );
  return Response.json(
    { error: { code: "TEST", message: `unexpected ${url.pathname}` } },
    { status: 500 },
  );
}) as typeof fetch;

const settle = (ms = 80) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const text = () => win.document.body.textContent ?? "";

async function mount(entry: string) {
  asked.length = 0;
  const { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { ServerPage } = await import("./server-page");
  const { parseServerSearch, withServerSearch } = await import("./server-search");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <RouterOutletHost />
      </QueryClientProvider>
    ),
  });
  const { Outlet } = await import("@tanstack/react-router");
  function RouterOutletHost() {
    return <Outlet />;
  }
  const server = createRoute({
    getParentRoute: () => root,
    path: "/server",
    validateSearch: (s: Record<string, unknown>) => parseServerSearch(s),
    component: function ServerRoute() {
      const search = server.useSearch();
      const navigate = server.useNavigate();
      return (
        <ServerPage
          search={search}
          setSearch={(patch, replace) =>
            void navigate({ search: (prev) => withServerSearch(prev, patch), replace })
          }
        />
      );
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([server]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  await act(async () =>
    createRoot(host as unknown as Element).render(<RouterProvider router={router} />),
  );
  await settle();
  return { host, router };
}
const reset = (isAdmin = true) => {
  admin = isAdmin;
  containers = { items: [], nextCursor: null, engine: "docker", availability: "ok" };
};
const labels = (host: Element) =>
  [...host.querySelectorAll("svg[role=img]")].map((s) => s.getAttribute("aria-label") ?? "");

test("the administrator sees the figures of the machine and the overview charts, with no number that is not a number", async () => {
  reset();
  const { host } = await mount("/server");
  expect(text()).toContain("Answered by zetta-one on zetta-host");
  expect(text()).toContain("40%");
  expect(text()).toContain("Load 0.45 · 8 cores");
  expect(text()).toContain("2d 3h");
  expect(text()).toContain("Server up for2h");
  const charts = labels(host);
  expect(charts.some((l) => l.startsWith("CPU use."))).toBe(true);
  expect(charts.some((l) => l.startsWith("Memory in use."))).toBe(true);
  for (const d of host.querySelectorAll("svg path"))
    expect(d.getAttribute("d") ?? "").not.toContain("NaN");
  // No network counters on this system: the page says so instead of drawing an empty chart.
  expect(text()).toContain("This system does not report network use.");
  expect(asked).toContain("/api/server/series?range=1h");
});

test("a member is told it is not theirs and the page asks the server for nothing", async () => {
  reset(false);
  await mount("/server");
  expect(text()).toContain("Only whoever runs this server can see its health.");
  expect(asked.filter((r) => r.startsWith("/api/server"))).toEqual([]);
});

test("the range comes from the address and reaches the request, and its link is marked", async () => {
  reset();
  const { host } = await mount("/server?range=24h");
  expect(asked).toContain("/api/server/series?range=24h");
  const current = host.querySelector("nav[aria-label='How far back'] a[aria-current]");
  expect(current?.textContent).toBe("24 hours");
});

test("the tabs are links that keep the filter in the address", async () => {
  reset();
  const { host } = await mount("/server");
  const tab = [...host.querySelectorAll("nav[aria-label='Sections'] a")].find(
    (a) => a.textContent === "Logs",
  )!;
  expect(tab.getAttribute("href")).toBe("/server?tab=logs");
  expect(host.querySelector("nav[aria-label='Sections'] a[aria-current]")?.textContent).toBe(
    "Overview",
  );
});

test("traffic shows the routes of the last hour with their errors, and stacked requests", async () => {
  reset();
  const { host } = await mount("/server?tab=traffic");
  expect(text()).toContain("/api/bots/:id");
  expect(text()).toContain("120");
  expect(labels(host).some((l) => l.startsWith("Requests a minute."))).toBe(true);
  expect(text()).toContain("Up to 5 ms");
  expect(text()).toContain("Slower than 25 ms");
});

test("the bots tab shows the queue, the background work with its failures, and the server processes", async () => {
  reset();
  await mount("/server?tab=bots&range=24h");
  expect(asked).toContain("/api/server/work?range=24h");
  expect(text()).toContain("Message queue");
  expect(text()).toContain("agenda");
  expect(text()).toContain("1 failed · last TypeError");
  expect(text()).toContain("zetta-one");
  expect(text()).toContain("Running");
});

test("the database tab shows the engine, the biggest tables and the app's own connections, and no session of anybody else", async () => {
  reset();
  await mount("/server?tab=database");
  expect(text()).toContain("PostgreSQL 18.0");
  expect(text()).toContain("message");
  expect(text()).toContain("Zetta's connections");
  expect(text()).toContain("up to 20");
  expect(text()).toContain("12");
  expect(text()).not.toContain("Queries running now");
  expect(text()).toContain("99.5%");
});

test("containers: an engine that is missing is a reason, and a list is a table with what each one uses", async () => {
  reset();
  containers = {
    items: [],
    nextCursor: null,
    engine: null,
    availability: "unavailable",
    reason: "no-engine",
  };
  await mount("/server?tab=containers");
  expect(text()).toContain("No container engine (Docker or Podman) was found");
  containers = {
    items: [
      {
        id: "abc",
        name: "zetta-run-one",
        kind: "run",
        image: "x",
        state: "running",
        status: "Up",
        createdAt: null,
        cpuPercent: 12.5,
        memUsed: 10 * 1024 ** 2,
        memLimit: 1024 ** 3,
      },
    ],
    nextCursor: null,
    engine: "docker",
    availability: "ok",
  };
  await mount("/server?tab=containers");
  expect(text()).toContain("zetta-run-one");
  expect(text()).toContain("12.5%");
  expect(text()).toContain("10 MB / 1 GB");
});

test("the log filter is read from the address with no clicks, and older entries load on request", async () => {
  reset();
  const { host } = await mount("/server?tab=logs&level=error&q=boom");
  expect(asked).toContain("/api/server/logs?limit=100&level=error&q=boom");
  expect(text()).toContain("/api/boom");
  expect(text()).toContain("kaboom");
  expect(text()).toContain("250 entries kept");
  const search = host.querySelector("input[type=search]") as HTMLInputElement;
  expect(search.value).toBe("boom");
  const older = [...host.querySelectorAll("button")].find((b) => b.textContent === "Load older")!;
  await act(async () => older.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));
  await settle();
  expect(asked.some((r) => r.includes("cursor=next-page"))).toBe(true);
  expect(text()).toContain("/api/older");
  expect(text()).toContain("Back to live");
});

test("the Server page is in the address list of the app and only the administrator is offered it", async () => {
  const { pageGroups } = await import("@/components/sidebar-pages");
  const ids = (admin: boolean) =>
    pageGroups("full", admin).flatMap((g) => g.links.map((l) => l.id));
  expect(ids(true)).toContain("server");
  expect(ids(false)).not.toContain("server");
});
