import { Elysia } from "elysia";
import { z } from "zod";

import { accessFail, createGuardedRoute, fail } from "../http-response";
import { AccessError, isRoot, type createIdentityAccess } from "../identity/access";
import { EngineSetupError, type EngineSetupService } from "./setup";

export type EngineSetupServices = {
  access: ReturnType<typeof createIdentityAccess>;
  setup: EngineSetupService;
};

const name = z.string().min(1).max(40);

/** Installing a missing engine. Readiness itself is `GET /api/harnesses` (modules/chat). */
export function createEngineSetupRoutes(
  { access, setup }: EngineSetupServices,
  trustedOrigins: readonly string[],
) {
  function mapError(e: unknown) {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof EngineSetupError)
      return fail(
        e.code === "FORBIDDEN" ? 403 : e.code === "INVALID" ? 400 : 409,
        e.code,
        e.message,
      );
    if (e instanceof z.ZodError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  }
  const g = createGuardedRoute({ access, trustedOrigins, mapError });
  return new Elysia({ prefix: "/api/harnesses", normalize: false })
    .get(
      "/requests",
      g(async (c) => ({
        // What the page may offer this person, said by the server so it never rests on a cached identity.
        may: isRoot(c.actor) ? "install" : "ask",
        requested: await setup.requested(c.actor),
      })),
    )
    .post(
      "/:harness/install",
      g(async (c) => {
        await setup.install(c.actor, name.parse((c.params as { harness: string }).harness));
        return { ok: true };
      }),
    )
    .post(
      "/:harness/request",
      g(async (c) => {
        await setup.request(c.actor, name.parse((c.params as { harness: string }).harness));
        return { ok: true };
      }),
    );
}
