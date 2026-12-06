import { Elysia } from "elysia";
import { z } from "zod";
import { accessFail, createGuardedRoute, fail } from "../http-response";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { pageQuery } from "../pagination";
import {
  SHARE_LIMIT,
  SHARING_ERRORS,
  SHARING_VISIBILITIES,
  SharingError,
  type BotSharing,
} from "./service";

export type BotSharingServices = {
  access: ReturnType<typeof createIdentityAccess>;
  botSharing: BotSharing;
};

const uuid = z.string().uuid();
const setBody = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
  visibility: z.enum(SHARING_VISIBILITIES),
  userIds: z.array(z.string().min(1).max(200)).max(SHARE_LIMIT).optional(),
});

/** Who a bot is shared with (see docs/decisions/bot-sharing.md). Typed as a bare Elysia like the other modules: app.ts cannot chain the full type. */
export function createBotSharingRoutes(
  { access, botSharing }: BotSharingServices,
  trustedOrigins: readonly string[],
): Elysia<"/api"> {
  const mapError = (e: unknown) => {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof SharingError)
      return fail(SHARING_ERRORS[e.code][0], e.code, e.detail ?? SHARING_ERRORS[e.code][1]);
    if (e instanceof z.ZodError)
      return fail(
        400,
        "INVALID_REQUEST",
        e.issues[0]?.message ?? "Check the details and try again.",
      );
    console.error(
      `bot-sharing: unhandled error name=${(e as Error | undefined)?.name ?? typeof e}`,
    );
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  };
  const g = createGuardedRoute({ access, trustedOrigins, mapError });

  const routes = new Elysia({ prefix: "/api", normalize: false })
    .get(
      "/bots/:id/sharing",
      g(async ({ actor, params, query }) =>
        botSharing.read(actor, uuid.parse(params.id), pageQuery.parse(query)),
      ),
    )
    .put(
      "/bots/:id/sharing",
      g(async ({ actor, params, body }) =>
        botSharing.set(actor, uuid.parse(params.id), setBody.parse(body)),
      ),
    );
  return routes as unknown as Elysia<"/api">;
}
