import { Elysia } from "elysia";
import { z } from "zod";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { accessFail, createGuardedRoute, fail } from "../http-response";
import { pageQuery } from "../pagination";
import {
  REVIEW_NOTE_MAX,
  REVIEW_STATUSES,
  ReviewError,
  TIME_MAX_MS,
  type Reviews,
} from "./service";

export type ReviewServices = {
  access: ReturnType<typeof createIdentityAccess>;
  reviews: Reviews;
};

const uuid = z.string().uuid();
const share = z.number().min(0).max(1);
const moment = z.number().int().min(0).max(TIME_MAX_MS);
/** Where a note points: nowhere, a moment, a spot (at a moment, on a video) or an area. */
const anchor = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("time"), timeMs: moment }),
  z.strictObject({ kind: z.literal("point"), x: share, y: share, timeMs: moment.optional() }),
  z.strictObject({
    kind: z.literal("region"),
    x: share,
    y: share,
    w: share.refine((n) => n > 0),
    h: share.refine((n) => n > 0),
    timeMs: moment.optional(),
  }),
]);

const listQuery = pageQuery.extend({
  status: z.enum(REVIEW_STATUSES).optional(),
  botId: uuid.optional(),
  projectId: uuid.optional(),
  q: z.string().trim().max(200).optional(),
});
const create = z.strictObject({
  artifactId: uuid,
  title: z.string().trim().min(1).max(200).optional(),
  botId: uuid.nullish(),
  projectId: uuid.nullish(),
  taskId: uuid.nullish(),
});
const version = z.strictObject({
  artifactId: uuid,
  changeNote: z.string().trim().max(1000).optional(),
});
const note = z.strictObject({
  body: z.string().trim().min(1).max(REVIEW_NOTE_MAX),
  anchor: anchor.default({ kind: "none" }),
  versionId: uuid.optional(),
});
const noteStatus = z.strictObject({ status: z.enum(["open", "resolved"]) });
const decision = z.strictObject({ decision: z.enum(["approve", "changes"]) });

/** Reviews of videos and pictures: the person's own, their versions and notes, and the decision. */
export function createReviewRoutes(
  { access, reviews }: ReviewServices,
  trustedOrigins: readonly string[],
) {
  const mapError = (e: unknown) => {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof ReviewError)
      return fail(e.code === "BAD_STATE" ? 409 : 400, e.code, e.message);
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    console.error(`reviews: unhandled error name=${(e as Error | undefined)?.name ?? typeof e}`);
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  };
  const g = createGuardedRoute({ access, trustedOrigins, mapError });
  const id = (params: Record<string, string>) => uuid.parse(params.id);
  return new Elysia({ prefix: "/api/reviews", normalize: false })
    .get(
      "/",
      g(async ({ actor, query }) => {
        const { cursor, limit, ...filters } = listQuery.parse(query);
        return reviews.list(actor, filters, {
          ...(cursor ? { cursor } : {}),
          limit,
        });
      }),
    )
    .get(
      "/waiting",
      g(async ({ actor }) => ({ waiting: await reviews.waiting(actor) })),
    )
    .get(
      "/:id",
      g(async ({ actor, params }) => reviews.get(actor, id(params))),
    )
    .post(
      "/",
      g(
        async ({ actor, body }) => ({ review: await reviews.create(actor, create.parse(body)) }),
        201,
      ),
    )
    .delete(
      "/:id",
      g(async ({ actor, params }) => {
        await reviews.remove(actor, id(params));
        return { ok: true };
      }),
    )
    .post(
      "/:id/versions",
      g(
        async ({ actor, params, body }) =>
          reviews.addVersion(actor, id(params), version.parse(body)),
        201,
      ),
    )
    .post(
      "/:id/notes",
      g(async ({ actor, params, body }) => {
        const v = note.parse(body);
        return { note: await reviews.addNote(actor, id(params), v) };
      }, 201),
    )
    .patch(
      "/:id/notes/:noteId",
      g(async ({ actor, params, body }) => ({
        note: await reviews.setNoteStatus(
          actor,
          id(params),
          uuid.parse(params.noteId),
          noteStatus.parse(body).status,
        ),
      })),
    )
    .delete(
      "/:id/notes/:noteId",
      g(async ({ actor, params }) => {
        await reviews.removeNote(actor, id(params), uuid.parse(params.noteId));
        return { ok: true };
      }),
    )
    .post(
      "/:id/decision",
      g(async ({ actor, params, body }) => ({
        review: await reviews.decide(actor, id(params), decision.parse(body).decision),
      })),
    );
}
