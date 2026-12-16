import { Elysia } from "elysia";
import { z } from "zod";
import { ATTENTION_MARKS } from "@zetta/core/attention-kinds";
import { BRIEF_EVERY_HOURS_MAX, BRIEF_MODES, BRIEF_TIME, RAISING_LIST } from "@zetta/core/brief";
import type { Database } from "@zetta/db";
import { accessFail, createGuardedRoute, fail } from "../http-response";
import { AccessError, type createIdentityAccess } from "../identity/access";
import type { Raising } from "./raising";
import { BriefScheduleError, readSchedule, writeSchedule } from "./schedule";

export type BriefServices = {
  access: ReturnType<typeof createIdentityAccess>;
  db: Database;
  raising: Raising;
};

const scheduleBody = z.strictObject({
  mode: z.enum(BRIEF_MODES),
  days: z.array(z.number().int().min(0).max(6)).max(7),
  at: z.string().regex(BRIEF_TIME),
  everyHours: z.number().int().min(0).max(BRIEF_EVERY_HOURS_MAX),
});
const markBody = z.strictObject({ mark: z.enum(ATTENTION_MARKS) });
const linesBody = z.strictObject({
  lines: z.array(z.string().max(RAISING_LIST.lineChars * 2)).max(RAISING_LIST.lines * 2),
});
const uuid = z.string().uuid();

/** The person's brief schedule, the marks on raised cards, and each bot's list of what is worth raising. */
export function createBriefRoutes(
  { access, db, raising }: BriefServices,
  trustedOrigins: readonly string[],
) {
  function mapError(e: unknown) {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof z.ZodError || e instanceof BriefScheduleError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  }
  const g = createGuardedRoute({ access, trustedOrigins, mapError });
  return new Elysia({ prefix: "/api", normalize: false })
    .get(
      "/brief/schedule",
      g(async (c) => {
        const { timezone, ...schedule } = await readSchedule(db, c.actor.userId);
        return { schedule, timezone };
      }),
    )
    .put(
      "/brief/schedule",
      g(async (c) => {
        await writeSchedule(db, c.actor.userId, scheduleBody.parse(c.body));
        const { timezone, ...schedule } = await readSchedule(db, c.actor.userId);
        return { schedule, timezone };
      }),
    )
    .post(
      "/attention/:id/feedback",
      g(async (c) =>
        raising.mark(c.actor.userId, uuid.parse(c.params.id), markBody.parse(c.body).mark),
      ),
    )
    .get(
      "/bots/:id/raising",
      g(async (c) => raising.list(c.actor.userId, uuid.parse(c.params.id))),
    )
    .put(
      "/bots/:id/raising",
      g(async (c) =>
        raising.save(c.actor.userId, uuid.parse(c.params.id), linesBody.parse(c.body).lines),
      ),
    )
    .post(
      "/bots/:id/raising/resume",
      g(async (c) => {
        const id = uuid.parse(c.params.id);
        await raising.list(c.actor.userId, id);
        return raising.resume(c.actor.userId, id);
      }),
    );
}
