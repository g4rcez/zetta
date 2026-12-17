import { UNTRUSTED_BYTES_HEADERS } from "@zetta/core/artifact-csp";
import { PORTAL_ROLES, PORTAL_STATUSES } from "@zetta/db/schema/portals";
import { Elysia } from "elysia";
import { z } from "zod";
import { clientIp } from "../../client-ip";
import { byteRange, RANGE_CHUNK } from "../artifacts/routes";
import { accessFail, createGuardedRoute, fail, out, rejectUntrustedOrigin } from "../http-response";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { pageQuery } from "../pagination";
import { ReviewError } from "../reviews/service";
import { createRateLimit } from "./limits";
import { reachOf } from "./reach";
import { PortalError, type PortalContext, type Portals } from "./service";

export type PortalServices = {
  access: ReturnType<typeof createIdentityAccess>;
  portals: Portals;
};

const anchor = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("time"), timeMs: z.number() }),
  z.strictObject({
    kind: z.literal("point"),
    x: z.number(),
    y: z.number(),
    timeMs: z.number().optional(),
  }),
  z.strictObject({
    kind: z.literal("region"),
    x: z.number(),
    y: z.number(),
    w: z.number(),
    h: z.number(),
    timeMs: z.number().optional(),
  }),
]);
const noteBody = z.strictObject({
  body: z.string().max(2000),
  name: z.string().max(80),
  anchor: anchor.default({ kind: "none" }),
  versionId: z.string().uuid().optional(),
});
const decisionBody = z.strictObject({ decision: z.enum(["approve", "changes"]) });
const createBody = z.strictObject({
  name: z.string().max(120),
  projectId: z.string().uuid().optional(),
});
const updateBody = z.strictObject({
  name: z.string().max(120).optional(),
  status: z.enum(PORTAL_STATUSES).optional(),
});
const itemBody = z.strictObject({ kind: z.enum(["review", "task"]), refId: z.string().uuid() });
const linkBody = z.strictObject({
  label: z.string().max(120),
  role: z.enum(PORTAL_ROLES).optional(),
  days: z.number().int().optional(),
});

/** Every public failure that is about the link reads the same, so a wrong, old or closed one tells nobody anything. */
const noLink = () => fail(404, "NOT_FOUND", "This link does not work.");
/** What a public answer must never be: kept, indexed or guessed from. */
const PUBLIC_HEADERS = { "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" };
const publicOut = (body: unknown, status = 200) => {
  const r = out(body, status);
  for (const [k, v] of Object.entries(PUBLIC_HEADERS)) r.headers.set(k, v);
  return r;
};
const MAX_BODY_BYTES = 16 * 1024;

/** The routes the owner uses (signed in) and the public ones a client uses (a token in the address). */
export function createPortalRoutes(
  { access, portals }: PortalServices,
  trustedOrigins: readonly string[],
  /** The address the web app is opened at: the link a client gets is built on it. */
  publicOrigin: string,
  limits = {
    read: { max: 240, windowMs: 60_000 },
    write: { max: 20, windowMs: 60_000 },
    bad: { max: 30, windowMs: 60_000 },
  },
) {
  // A counter per link and a counter per address, so one link cannot be hammered and one address cannot try many.
  const perLinkRead = createRateLimit(limits.read);
  const perLinkWrite = createRateLimit(limits.write);
  const perIpRead = createRateLimit({ max: limits.read.max * 2, windowMs: limits.read.windowMs });
  const perIpWrite = createRateLimit({
    max: limits.write.max * 2,
    windowMs: limits.write.windowMs,
  });
  const perIpBad = createRateLimit(limits.bad);

  // ------------------------------------------------------------------ owner
  const mapOwner = (e: unknown) => {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof PortalError)
      return fail(
        e.code === "PORTALS_OFF" || e.code === "BAD_STATE" ? 409 : 400,
        e.code,
        e.message,
      );
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    console.error(`portal: unhandled error name=${(e as Error | undefined)?.name ?? typeof e}`);
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  };
  const g = createGuardedRoute({ access, trustedOrigins, mapError: mapOwner });
  const id = (c: { params: Record<string, string> }) => z.string().uuid().parse(c.params.id);

  // ------------------------------------------------------------------ client
  type Ctx = { request: Request; params: Record<string, string>; server: unknown };
  const addressOf = (c: Ctx) =>
    clientIp(
      c.request,
      (c.server as { requestIP?: (r: Request) => { address: string } | null } | null)?.requestIP?.(
        c.request,
      )?.address,
    ) ?? "unknown";

  /**
   * The link of a request, or the response to send. Counts the address first; a link that does not open counts against the address
   * again, so trying tokens one after another stops soon.
   */
  async function open(c: Ctx, write: boolean): Promise<PortalContext | Response> {
    const ip = addressOf(c);
    if (write) {
      const denied = rejectUntrustedOrigin(c.request, trustedOrigins);
      if (denied) return denied;
    }
    if (!(write ? perIpWrite : perIpRead).hit(ip)) return tooMany();
    const token = c.params.token ?? "";
    const ctx = await portals.open(token);
    if (!ctx) {
      if (!perIpBad.hit(ip)) return tooMany();
      return noLink();
    }
    if (!(write ? perLinkWrite : perLinkRead).hit(ctx.accessId)) return tooMany();
    return ctx;
  }
  const tooMany = () =>
    fail(429, "TOO_MANY", "That was a lot of requests. Wait a minute and try again.");
  const mapClient = (e: unknown) => {
    if (e instanceof AccessError) return noLink();
    if (e instanceof PortalError)
      return fail(
        e.code === "READ_ONLY" ? 403 : e.code === "BAD_STATE" ? 409 : 400,
        e.code,
        e.message,
      );
    if (e instanceof ReviewError)
      return fail(e.code === "BAD_STATE" ? 409 : 400, e.code, e.message);
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    console.error(`portal: unhandled error name=${(e as Error | undefined)?.name ?? typeof e}`);
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  };
  const asPublic = (r: Response) => {
    for (const [k, v] of Object.entries(PUBLIC_HEADERS)) r.headers.set(k, v);
    return r;
  };
  /** A public route: the link, then the work, with the public headers on whatever answer comes back. */
  const client =
    (write: boolean, work: (ctx: PortalContext, c: Ctx & { body: unknown }) => Promise<unknown>) =>
    async (c: Ctx & { body: unknown }) => {
      try {
        const length = Number(c.request.headers.get("content-length") ?? 0);
        if (write && length > MAX_BODY_BYTES)
          return asPublic(fail(413, "TOO_LARGE", "That is too large."));
        const ctx = await open(c, write);
        if (ctx instanceof Response) return asPublic(ctx);
        return publicOut(await work(ctx, c));
      } catch (e) {
        return asPublic(mapClient(e));
      }
    };

  return (
    new Elysia({ prefix: "/api", normalize: false })
      // ---------------------------------------------------------------- owner
      .get(
        "/portals/status",
        g(async ({ actor }) => ({
          enabled: await portals.isOn(actor.workspaceId),
          reach: reachOf(publicOrigin),
          origin: publicOrigin,
        })),
      )
      .get(
        "/portals",
        g(async (c) => portals.list(c.actor, pageQuery.parse(c.query))),
      )
      .post(
        "/portals",
        g(async (c) => ({ portal: await portals.create(c.actor, createBody.parse(c.body)) }), 201),
      )
      .get(
        "/portals/:id",
        g(async (c) => portals.get(c.actor, id(c))),
      )
      .patch(
        "/portals/:id",
        g(async (c) => ({
          portal: await portals.update(c.actor, id(c), updateBody.parse(c.body)),
        })),
      )
      .delete(
        "/portals/:id",
        g(async (c) => portals.remove(c.actor, id(c))),
      )
      .post(
        "/portals/:id/items",
        g(
          async (c) => ({ item: await portals.addItem(c.actor, id(c), itemBody.parse(c.body)) }),
          201,
        ),
      )
      .delete(
        "/portals/:id/items/:itemId",
        g(async (c) =>
          portals.removeItem(c.actor, id(c), z.string().uuid().parse(c.params.itemId)),
        ),
      )
      .post(
        "/portals/:id/links",
        g(async (c) => portals.createAccess(c.actor, id(c), linkBody.parse(c.body)), 201),
      )
      .post(
        "/portals/:id/links/:linkId/rotate",
        g(async (c) =>
          portals.rotateAccess(c.actor, id(c), z.string().uuid().parse(c.params.linkId)),
        ),
      )
      .delete(
        "/portals/:id/links/:linkId",
        g(async (c) =>
          portals.revokeAccess(c.actor, id(c), z.string().uuid().parse(c.params.linkId)),
        ),
      )
      // ---------------------------------------------------------------- client
      .get(
        "/portal/:token",
        client(false, (ctx) => portals.view(ctx)),
      )
      .post(
        "/portal/:token/reviews/:reviewId/notes",
        client(true, async (ctx, c) => {
          const reviewId = z.string().uuid().parse(c.params.reviewId);
          const input = noteBody.parse(c.body);
          const note = await portals.note(ctx, reviewId, input);
          return { note: { id: note.id } };
        }),
      )
      .post(
        "/portal/:token/reviews/:reviewId/decision",
        client(true, async (ctx, c) => {
          const reviewId = z.string().uuid().parse(c.params.reviewId);
          const { decision } = decisionBody.parse(c.body);
          const row = await portals.decide(ctx, reviewId, decision);
          return { status: row.status };
        }),
      )
      .get("/portal/:token/reviews/:reviewId/versions/:versionId/content", async (c) => {
        try {
          const ctx = await open(c as unknown as Ctx, false);
          if (ctx instanceof Response) return asPublic(ctx);
          const { row, path } = await portals.file(
            ctx,
            z.string().uuid().parse(c.params.reviewId),
            z.string().uuid().parse(c.params.versionId),
          );
          // Only the two kinds a review is made of leave through here: a page or a document would run in the client's browser.
          if (row.kind !== "video" && row.kind !== "image") return asPublic(noLink());
          const file = Bun.file(path);
          if (!(await file.exists())) return asPublic(noLink());
          const headers: Record<string, string> = {
            ...UNTRUSTED_BYTES_HEADERS,
            ...PUBLIC_HEADERS,
            "content-type": row.mimeType,
            "content-disposition": "inline",
            "cache-control": "no-store",
            "accept-ranges": "bytes",
          };
          const range = byteRange(c.request.headers.get("range"), file.size);
          if (range === null)
            return new Response(null, {
              status: 416,
              headers: { ...headers, "content-range": `bytes */${file.size}` },
            });
          if (!range) return new Response(file, { headers });
          const end = Math.min(range.end, range.start + RANGE_CHUNK - 1);
          return new Response(await file.slice(range.start, end + 1).arrayBuffer(), {
            status: 206,
            headers: {
              ...headers,
              "content-range": `bytes ${range.start}-${end}/${file.size}`,
              "content-length": String(end - range.start + 1),
            },
          });
        } catch (e) {
          return asPublic(mapClient(e));
        }
      })
  );
}
