import { Elysia, StatusMap } from "elysia";
import type { HttpStats } from "./http-stats";

/**
 * A request the counters leave out: a probe, the Server page's own polling, and the ones that stay open on purpose (the event channel
 * and a chat's stream), whose "latency" is how long somebody kept the page open.
 */
export function isUncounted(route: string, pathname: string): boolean {
  return (
    pathname === "/healthz" ||
    pathname === "/readyz" ||
    pathname.startsWith("/api/launcher/") ||
    pathname.startsWith("/api/server/") ||
    route === "/api/events" ||
    route.endsWith("/stream")
  );
}

/** The status written on a response, which Elysia keeps as a number or as the name of one. */
export function statusOf(status: unknown): number {
  if (typeof status === "number") return status;
  if (typeof status === "string") return StatusMap[status as keyof typeof StatusMap] ?? 200;
  return 200;
}

/** Counts every answered request in `stats`, by route. Add it before the routes it should see. */
export function httpCounter(stats: HttpStats, now: () => number = () => performance.now()) {
  const started = new WeakMap<Request, number>();
  return new Elysia({ name: "server-monitor-http" })
    .onRequest(({ request }) => {
      started.set(request, now());
    })
    .onAfterResponse({ as: "global" }, (context) => {
      const { request, route, set } = context;
      const begin = started.get(request);
      if (begin === undefined) return;
      started.delete(request);
      if (isUncounted(route ?? "", new URL(request.url).pathname)) return;
      // A handler that returns a `Response` of its own carries the status on it, not in `set`.
      const sent = (context as { response?: unknown }).response;
      const status = sent instanceof Response ? sent.status : statusOf(set.status);
      stats.record({ route: route || undefined, status, ms: now() - begin });
    });
}
