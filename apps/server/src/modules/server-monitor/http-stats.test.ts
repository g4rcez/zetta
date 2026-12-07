import { describe, expect, test } from "bun:test";
import { Elysia } from "elysia";
import { httpCounter, isUncounted, statusOf } from "./http-hook";
import { createHttpStats, newHistogram, percentile } from "./http-stats";

describe("latency percentiles", () => {
  test("no requests have no percentile", () => {
    expect(percentile(newHistogram(), 0.5)).toBeNull();
  });

  test("a percentile sits inside the bucket that holds it", () => {
    const stats = createHttpStats();
    // 90 fast requests (under 5 ms) and 10 slow ones (between 500 and 1000 ms).
    for (let i = 0; i < 90; i++) stats.record({ route: "/a", status: 200, ms: 2 });
    for (let i = 0; i < 10; i++) stats.record({ route: "/a", status: 200, ms: 800 });
    const w = stats.drainWindow();
    expect(w.requests).toBe(100);
    expect(w.p50!).toBeLessThanOrEqual(5);
    expect(w.p95!).toBeGreaterThan(500);
    expect(w.p95!).toBeLessThanOrEqual(1000);
  });

  test("a request slower than the last bucket reads as that bucket's edge", () => {
    const stats = createHttpStats();
    stats.record({ route: "/a", status: 200, ms: 60_000 });
    expect(stats.drainWindow().p99).toBe(10_000);
  });
});

describe("request counters", () => {
  test("a window counts requests and failures by class, then starts over", () => {
    const stats = createHttpStats();
    stats.record({ route: "/a", status: 200, ms: 1 });
    stats.record({ route: "/a", status: 404, ms: 1 });
    stats.record({ route: "/a", status: 503, ms: 1 });
    expect(stats.drainWindow()).toMatchObject({ requests: 3, errors4xx: 1, errors5xx: 1 });
    expect(stats.drainWindow()).toMatchObject({
      requests: 0,
      errors4xx: 0,
      errors5xx: 0,
      p50: null,
    });
  });

  test("routes are listed busiest first with their errors, and a request no route matched is one row", () => {
    const stats = createHttpStats();
    for (let i = 0; i < 3; i++) stats.record({ route: "/api/bots/:id", status: 200, ms: 10 });
    stats.record({ route: "/api/bots/:id", status: 500, ms: 10 });
    stats.record({ route: undefined, status: 404, ms: 1 });
    stats.record({ route: undefined, status: 404, ms: 1 });
    const rows = stats.routes();
    expect(rows.map((r) => r.route)).toEqual(["/api/bots/:id", "unmatched"]);
    expect(rows[0]).toMatchObject({ requests: 4, errors5xx: 1 });
    expect(rows[1]).toMatchObject({ requests: 2, errors4xx: 2 });
  });

  test("routes past the cap count under one row called other", () => {
    const stats = createHttpStats({ maxRoutes: 3 });
    for (let i = 0; i < 10; i++) stats.record({ route: `/r${i}`, status: 200, ms: 1 });
    const rows = stats.routes(100);
    expect(rows).toHaveLength(4);
    expect(rows.find((r) => r.route === "other")?.requests).toBe(7);
  });

  test("the route table keeps an hour: older minutes drop out", () => {
    let now = 0;
    const stats = createHttpStats({ now: () => now });
    stats.record({ route: "/old", status: 200, ms: 1 });
    now = 61 * 60_000;
    stats.record({ route: "/new", status: 200, ms: 1 });
    expect(stats.routes().map((r) => r.route)).toEqual(["/new"]);
    expect(stats.latency().requests).toBe(1);
  });
});

describe("the request hook", () => {
  test("it counts answered requests by their route pattern, with the status, and leaves out probes and its own page", async () => {
    const stats = createHttpStats();
    const app = new Elysia()
      .use(httpCounter(stats))
      .get("/api/bots/:id", ({ params }) => params.id)
      .get("/api/fail", () => new Response("no", { status: 500 }))
      .get("/healthz", () => "ok")
      .get("/api/server/overview", () => "{}")
      .get("/api/chat/stream", () => "x");
    for (const path of [
      "/api/bots/1",
      "/api/bots/2",
      "/api/fail",
      "/healthz",
      "/api/server/overview",
      "/api/chat/stream",
      "/nowhere",
    ])
      await app.handle(new Request(`http://localhost${path}`));
    // The hook runs after the response is sent.
    await Bun.sleep(20);
    const rows = Object.fromEntries(stats.routes().map((r) => [r.route, r]));
    expect(rows["/api/bots/:id"]).toMatchObject({ requests: 2, errors5xx: 0 });
    expect(rows["/api/fail"]).toMatchObject({ requests: 1, errors5xx: 1 });
    expect(rows["/healthz"]).toBeUndefined();
    expect(rows["/api/server/overview"]).toBeUndefined();
    expect(rows["/api/chat/stream"]).toBeUndefined();
    expect(rows["unmatched"]).toMatchObject({ requests: 1, errors4xx: 1 });
  });

  test("what is left out, and how a status is read", () => {
    expect(isUncounted("/api/events", "/api/events")).toBe(true);
    expect(isUncounted("/api/x/:id/stream", "/api/x/1/stream")).toBe(true);
    expect(isUncounted("/api/bots", "/api/bots")).toBe(false);
    expect(statusOf(undefined)).toBe(200);
    expect(statusOf(404)).toBe(404);
    expect(statusOf("Not Found")).toBe(404);
  });
});
