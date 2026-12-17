import { verifyPack, type AuditPack } from "@zetta/core/audit-seal";
import type { Database } from "@zetta/db";
import { Elysia } from "elysia";
import { z } from "zod";
import { audit } from "../features/audit";
import { AccessError, type ActiveActor, type createIdentityAccess } from "../identity/access";
import { accessFail, createGuardedRoute, fail, out, rejectUntrustedOrigin } from "../http-response";
import { pageQuery } from "../pagination";
import { AuditExportError, eventsCsv, exportRange, type AuditExport } from "./export";
import type { AuditKeys } from "./keys";

export type AuditServices = {
  access: ReturnType<typeof createIdentityAccess>;
  db: Database;
  keys: AuditKeys;
  exports: AuditExport;
};

/** The most a pack sent to be checked may weigh. */
const MAX_PACK_BYTES = 100 * 1024 * 1024;

const exportQuery = z.strictObject({
  from: z.string().min(1).max(40),
  to: z.string().min(1).max(40),
  format: z.enum(["json", "csv"]).default("json"),
});

const packShape = z.object({
  version: z.literal(1),
  workspaceId: z.string().min(1),
  events: z.array(z.record(z.string(), z.unknown())),
  seals: z.array(z.record(z.string(), z.unknown())),
  keys: z.array(z.record(z.string(), z.unknown())),
});

/** Evidence for an audit: the sealed trail of the workspace, and a way to check a copy. For a workspace's owner or administrator. */
export function createAuditRoutes(
  { access, db, keys, exports }: AuditServices,
  trustedOrigins: readonly string[],
) {
  const mapError = (e: unknown) => {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof AuditExportError)
      return fail(e.code === "TOO_LARGE" ? 413 : 400, e.code, e.message);
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    console.error(`audit: unhandled error name=${(e as Error | undefined)?.name ?? typeof e}`);
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  };
  const admin = async (headers: Headers): Promise<ActiveActor> => {
    const actor = await access.requireActive(headers);
    if (!actor.isAdmin) throw new AccessError("ACCESS_DENIED");
    return actor;
  };
  const g = createGuardedRoute({ access: { requireActive: admin }, trustedOrigins, mapError });

  return new Elysia({ prefix: "/api/audit", normalize: false })
    .get(
      "/key",
      g(async () => ({ keys: await keys.publicKeys(), activeId: await keys.activeId() })),
    )
    .get(
      "/status",
      g(async () => ({ status: await exports.status() })),
    )
    .get(
      "/seals",
      g(async ({ query }) => exports.sealsPage(pageQuery.parse(query))),
    )
    .get(
      "/export",
      async ({
        request,
        query,
      }: {
        request: Request;
        query: Record<string, string | undefined>;
      }) => {
        try {
          const actor = await admin(request.headers);
          const q = exportQuery.parse(query);
          const range = exportRange(q.from, q.to);
          const pack = await exports.pack(actor, range);
          await audit(db, actor.userId, { kind: "audit_export", outcome: "ok", detail: q.format });
          const name = `activity-${range.from.toISOString().slice(0, 10)}-${range.to.toISOString().slice(0, 10)}`;
          const headers = (type: string, ext: string) => ({
            "content-type": type,
            "content-disposition": `attachment; filename="${name}.${ext}"`,
            "cache-control": "no-store",
          });
          return q.format === "csv"
            ? new Response(eventsCsv(pack.events), {
                headers: headers("text/csv; charset=utf-8", "csv"),
              })
            : new Response(JSON.stringify(pack), { headers: headers("application/json", "json") });
        } catch (e) {
          return mapError(e);
        }
      },
    )
    .post("/verify", async ({ request, body }: { request: Request; body: unknown }) => {
      try {
        const denied = rejectUntrustedOrigin(request, trustedOrigins);
        if (denied) return denied;
        await admin(request.headers);
        if (Number(request.headers.get("content-length") ?? 0) > MAX_PACK_BYTES)
          return fail(413, "TOO_LARGE", "That file is too large to check here.");
        packShape.parse(body);
        try {
          return out({ result: verifyPack(body as AuditPack) });
        } catch {
          return fail(400, "INVALID_PACK", "That file is not an activity pack.");
        }
      } catch (e) {
        return mapError(e);
      }
    });
}
