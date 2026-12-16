import { Elysia } from "elysia";
import { z } from "zod";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { accessFail, fail, out } from "../http-response";
import {
  USAGE_BUCKETS,
  USAGE_GROUPS,
  USAGE_PERIODS,
  USAGE_SCOPES,
  UsageError,
  usageCsv,
  type Usage,
} from "./service";

export type UsageServices = {
  access: ReturnType<typeof createIdentityAccess>;
  usage: Usage;
};

/** Every filter of the Usage page is a query parameter, so the page keeps them in its address and the export link carries them. */
const filters = z.strictObject({
  period: z.enum(USAGE_PERIODS).default("30d"),
  bucket: z.enum(USAGE_BUCKETS).optional(),
  scope: z.enum(USAGE_SCOPES).default("mine"),
  group: z.enum(USAGE_GROUPS).default("bot"),
});

/** The Usage page's data: read only, the signed-in person's own numbers, or everyone's for a workspace admin. */
export function createUsageRoutes({ access, usage }: UsageServices) {
  function mapError(e: unknown) {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof UsageError)
      return fail(403, "FORBIDDEN", "Only an administrator can see everyone's usage.");
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    console.error(`usage: unhandled error name=${(e as Error | undefined)?.name ?? typeof e}`);
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  }
  async function read(request: Request, query: Record<string, string | undefined>) {
    const actor = await access.requireActive(request.headers);
    const q = filters.parse(query);
    return usage.report(actor, {
      period: q.period,
      scope: q.scope,
      group: q.group,
      ...(q.bucket ? { bucket: q.bucket } : {}),
    });
  }
  type Ctx = { request: Request; query: Record<string, string | undefined> };

  return new Elysia({ prefix: "/api/usage", normalize: false })
    .get("/", async ({ request, query }: Ctx) => {
      try {
        return out({ usage: await read(request, query) });
      } catch (e) {
        return mapError(e);
      }
    })
    .get("/export.csv", async ({ request, query }: Ctx) => {
      try {
        const report = await read(request, query);
        return new Response(usageCsv(report), {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="usage-${report.period}-${report.scope}-${report.group}.csv"`,
            "cache-control": "no-store",
          },
        });
      } catch (e) {
        return mapError(e);
      }
    });
}
