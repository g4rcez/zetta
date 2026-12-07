import { describe, expect, test } from "bun:test";
import type { DrainContext } from "evlog";
import { createLogBuffer, entryOf } from "./log-buffer";

const ctx = (event: Record<string, unknown>, request?: DrainContext["request"]) =>
  ({ event, ...(request ? { request } : {}) }) as unknown as DrainContext;

describe("log entries", () => {
  test("an event keeps its plain fields, the address without its query, and the length of the request", () => {
    const e = entryOf(
      ctx({
        timestamp: "2026-12-07T10:00:00.000Z",
        level: "info",
        method: "GET",
        path: "/api/bots?token=secret&x=1",
        status: 200,
        duration: "12ms",
        headers: { authorization: "Bearer secret" },
        body: "private text",
      }),
      1,
    );
    expect(e).toEqual({
      seq: 1,
      at: "2026-12-07T10:00:00.000Z",
      level: "info",
      method: "GET",
      path: "/api/bots",
      status: 200,
      durationMs: 12,
      message: null,
    });
    expect(JSON.stringify(e)).not.toContain("secret");
    expect(JSON.stringify(e)).not.toContain("private");
  });

  test("the level follows the status when evlog gives none, and a duration in seconds is milliseconds", () => {
    expect(entryOf(ctx({ status: 503 }), 1).level).toBe("error");
    expect(entryOf(ctx({ status: 404 }), 1).level).toBe("warn");
    expect(entryOf(ctx({ status: 200, duration: "1.5s" }), 1).durationMs).toBe(1500);
  });

  test("an error keeps its message, cut short", () => {
    const e = entryOf(ctx({ status: 500, error: { message: "x".repeat(1000) } }), 1);
    expect(e.message).toHaveLength(240);
  });

  test("the request line of the drain stands in for a missing path", () => {
    expect(entryOf(ctx({}, { method: "POST", path: "/api/x?y=1" }), 1)).toMatchObject({
      method: "POST",
      path: "/api/x",
    });
  });
});

describe("the log buffer", () => {
  const fill = (n: number, capacity = 100) => {
    const b = createLogBuffer(capacity);
    for (let i = 1; i <= n; i++)
      b.drain(ctx({ level: i % 5 === 0 ? "error" : "info", path: `/p/${i}`, status: 200 }));
    return b;
  };

  test("it keeps the newest entries up to its capacity", () => {
    const b = fill(10, 4);
    expect(b.size()).toBe(4);
    expect(b.read({ limit: 10 }).items.map((e) => e.path)).toEqual([
      "/p/10",
      "/p/9",
      "/p/8",
      "/p/7",
    ]);
  });

  test("pages continue where the last one stopped, without a repeat or a gap", () => {
    const b = fill(7);
    const seen: string[] = [];
    let before: number | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const page = b.read({ limit: 3, ...(before === undefined ? {} : { before }) });
      seen.push(...page.items.map((e) => e.path!));
      if (page.nextBefore === null) break;
      before = page.nextBefore;
    }
    expect(seen).toEqual(["/p/7", "/p/6", "/p/5", "/p/4", "/p/3", "/p/2", "/p/1"]);
  });

  test("a level shows that level and worse, and a search matches the path ignoring case", () => {
    const b = fill(10);
    expect(b.read({ limit: 10, level: "error" }).items.map((e) => e.path)).toEqual([
      "/p/10",
      "/p/5",
    ]);
    expect(b.read({ limit: 10, q: "/P/3" }).items.map((e) => e.path)).toEqual(["/p/3"]);
  });
});
