/**
 * Counts of what this process answered: how many requests, how many failed, how long they took, and which routes. Memory only, per
 * process: a server with several instances reports each one's own (the page says which instance it is looking at).
 *
 * Latency goes into fixed buckets, so a busy server costs one array increment a request and the percentiles are read from the buckets
 * (an estimate inside the bucket, exact at its edge). Routes are the registered pattern (`/api/bots/:id`), never the address asked
 * for, so the table cannot grow with the ids people open; beyond `maxRoutes` a minute's extra routes count as `other`.
 */
export const LATENCY_BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000] as const;
const SLOTS = LATENCY_BUCKETS_MS.length + 1;

export type Histogram = number[];
export const newHistogram = (): Histogram => Array.from({ length: SLOTS }, () => 0);

function slotOf(ms: number) {
  for (let i = 0; i < LATENCY_BUCKETS_MS.length; i++) if (ms <= LATENCY_BUCKETS_MS[i]!) return i;
  return SLOTS - 1;
}

const addInto = (into: Histogram, from: Histogram) => {
  for (let i = 0; i < SLOTS; i++) into[i]! += from[i]!;
};

/** The latency (ms) under which a share `q` (0..1) of the requests finished. Null with no requests. Slower than the last bucket reads as that bucket's edge. */
export function percentile(h: Histogram, q: number): number | null {
  const total = h.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  const target = q * total;
  let seen = 0;
  for (let i = 0; i < SLOTS; i++) {
    const count = h[i]!;
    if (count === 0) continue;
    if (seen + count >= target) {
      const low = i === 0 ? 0 : LATENCY_BUCKETS_MS[i - 1]!;
      const high = LATENCY_BUCKETS_MS[Math.min(i, LATENCY_BUCKETS_MS.length - 1)]!;
      if (i === SLOTS - 1) return high;
      return low + ((target - seen) / count) * (high - low);
    }
    seen += count;
  }
  return LATENCY_BUCKETS_MS[LATENCY_BUCKETS_MS.length - 1]!;
}

/** What happened since the sampler last asked. */
export type HttpWindow = {
  requests: number;
  errors4xx: number;
  errors5xx: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
};

export type RouteRow = {
  route: string;
  requests: number;
  errors4xx: number;
  errors5xx: number;
  p50: number | null;
  p95: number | null;
};

type Agg = { requests: number; errors4xx: number; errors5xx: number; hist: Histogram };
const newAgg = (): Agg => ({ requests: 0, errors4xx: 0, errors5xx: 0, hist: newHistogram() });

const MINUTE = 60_000;
/** How many minutes the route table keeps. */
export const ROUTE_WINDOW_MINUTES = 60;
const OTHER = "other";

export function createHttpStats({
  now = Date.now,
  maxRoutes = 200,
}: { now?: () => number; maxRoutes?: number } = {}) {
  let window = newAgg();
  /** Minute number (epoch minutes) → the routes of that minute. */
  const minutes = new Map<number, Map<string, Agg>>();

  function prune(current: number) {
    for (const key of minutes.keys())
      if (key <= current - ROUTE_WINDOW_MINUTES) minutes.delete(key);
  }

  function bump(agg: Agg, status: number, ms: number) {
    agg.requests++;
    if (status >= 500) agg.errors5xx++;
    else if (status >= 400) agg.errors4xx++;
    agg.hist[slotOf(ms)]!++;
  }

  return {
    /** One answered request. `route` is the registered pattern, or undefined for a request no route matched. */
    record(input: { route: string | undefined; status: number; ms: number }) {
      const { status, ms } = input;
      bump(window, status, ms);
      const minute = Math.floor(now() / MINUTE);
      let routes = minutes.get(minute);
      if (!routes) {
        routes = new Map();
        minutes.set(minute, routes);
        prune(minute);
      }
      const name = input.route?.trim() || "unmatched";
      let agg = routes.get(name);
      if (!agg) {
        // Past the cap a new route counts under `other`, which is one more row than the cap.
        const key = routes.size >= maxRoutes ? OTHER : name;
        agg = routes.get(key) ?? newAgg();
        routes.set(key, agg);
      }
      bump(agg, status, ms);
    },

    /** The counts since the last call, which starts the next window. */
    drainWindow(): HttpWindow {
      const w = window;
      window = newAgg();
      return {
        requests: w.requests,
        errors4xx: w.errors4xx,
        errors5xx: w.errors5xx,
        p50: percentile(w.hist, 0.5),
        p95: percentile(w.hist, 0.95),
        p99: percentile(w.hist, 0.99),
      };
    },

    /** The routes of the last hour, the busiest first. */
    routes(limit = 50): RouteRow[] {
      prune(Math.floor(now() / MINUTE));
      const merged = new Map<string, Agg>();
      for (const routes of minutes.values())
        for (const [name, agg] of routes) {
          const into = merged.get(name) ?? newAgg();
          into.requests += agg.requests;
          into.errors4xx += agg.errors4xx;
          into.errors5xx += agg.errors5xx;
          addInto(into.hist, agg.hist);
          merged.set(name, into);
        }
      return [...merged]
        .map(([route, a]) => ({
          route,
          requests: a.requests,
          errors4xx: a.errors4xx,
          errors5xx: a.errors5xx,
          p50: percentile(a.hist, 0.5),
          p95: percentile(a.hist, 0.95),
        }))
        .sort((a, b) => b.requests - a.requests || a.route.localeCompare(b.route))
        .slice(0, limit);
    },

    /** The latency distribution of the last hour: how many requests fell in each bucket, with the bucket's upper edge. */
    latency() {
      prune(Math.floor(now() / MINUTE));
      const all = newHistogram();
      for (const routes of minutes.values())
        for (const agg of routes.values()) addInto(all, agg.hist);
      return {
        edgesMs: [...LATENCY_BUCKETS_MS],
        counts: all,
        p50: percentile(all, 0.5),
        p95: percentile(all, 0.95),
        p99: percentile(all, 0.99),
        requests: all.reduce((a, b) => a + b, 0),
      };
    },
  };
}

export type HttpStats = ReturnType<typeof createHttpStats>;
