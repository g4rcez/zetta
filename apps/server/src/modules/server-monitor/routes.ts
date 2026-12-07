import { Elysia } from "elysia";
import { z } from "zod";
import { AccessError, isRoot, type createIdentityAccess } from "../identity/access";
import { accessFail, fail, out } from "../http-response";
import { decodeSeqCursor, encodeSeqCursor, pageArray, pageQuery } from "../pagination";
import type { Page } from "@zetta/core/page";
import { LOG_LEVELS } from "./log-buffer";
import type { ServerMonitor } from "./service";
import { RANGES } from "./ranges";

// `createApp` may import route modules and nothing else of the application, so the counter it installs comes through here.
export { httpCounter } from "./http-hook";
export type { HttpStats } from "./http-stats";

export type ServerMonitorServices = {
  access: ReturnType<typeof createIdentityAccess>;
  monitor: ServerMonitor;
};

const range = z.object({
  range: z.enum(RANGES).default("1h"),
  instance: z.uuid().optional(),
});
const logQuery = pageQuery.extend({
  level: z.enum(LOG_LEVELS).optional(),
  q: z.string().trim().max(100).optional(),
});

/**
 * The Server page's data. Everything here is read only and for whoever runs the server (root) alone: it shows the whole machine, not
 * one workspace. The web page hides the link from anybody else, and this is what actually refuses them.
 */
export function createServerMonitorRoutes({ access, monitor }: ServerMonitorServices) {
  async function rootOnly(headers: Headers) {
    const actor = await access.requireActive(headers);
    if (!isRoot(actor)) throw new AccessError("ACCESS_DENIED");
    return actor;
  }
  function mapError(e: unknown) {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  }
  /** One read route: root only, the query parsed, and any failure answered the same way. */
  const read =
    <T>(work: (query: Record<string, string | undefined>) => T | Promise<T>) =>
    async ({ request, query }: { request: Request; query: Record<string, string | undefined> }) => {
      try {
        await rootOnly(request.headers);
        return out(await work(query));
      } catch (e) {
        return mapError(e);
      }
    };

  return new Elysia({ prefix: "/api/server", normalize: false })
    .get(
      "/overview",
      read(() => monitor.overview()),
    )
    .get(
      "/series",
      read((query) => {
        const { range: r, instance } = range.parse(query);
        return monitor.series(r, instance);
      }),
    )
    .get(
      "/http",
      read(() => monitor.http()),
    )
    .get(
      "/work",
      read((query) => monitor.work(range.parse(query).range)),
    )
    .get(
      "/database",
      read(() => monitor.database()),
    )
    .get(
      "/containers",
      read(
        async (
          query,
        ): Promise<
          Page<unknown> & { engine: string | null; availability: string; reason?: string }
        > => {
          const { cursor, limit } = pageQuery.parse(query);
          const report = await monitor.containers();
          return {
            ...pageArray(report.items, { cursor, limit }),
            engine: report.engine,
            availability: report.availability,
            ...(report.availability === "unavailable" ? { reason: report.reason } : {}),
          };
        },
      ),
    )
    .get(
      "/logs",
      read((query): Page<unknown> & { buffered: number } => {
        const { cursor, limit, level, q } = logQuery.parse(query);
        const page = monitor.logs({
          limit,
          ...(level ? { level } : {}),
          ...(q ? { q } : {}),
          ...(cursor ? { before: decodeSeqCursor(cursor) } : {}),
        });
        return {
          items: page.items,
          nextCursor: page.nextBefore === null ? null : encodeSeqCursor(page.nextBefore),
          buffered: monitor.logSize(),
        };
      }),
    );
}
