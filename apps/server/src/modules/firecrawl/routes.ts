import { Elysia } from "elysia";

import { accessFail, createGuardedRoute, fail } from "../http-response";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { SettingsError } from "../settings/service";
import { ServiceSetupError, type FirecrawlSetup } from "./setup";

export type FirecrawlServices = {
  access: ReturnType<typeof createIdentityAccess>;
  setup: FirecrawlSetup;
};

/** The Firecrawl the server runs for the Local mode of the plugin: how it is, install, remove, ask for it. */
export function createFirecrawlRoutes(
  { access, setup }: FirecrawlServices,
  trustedOrigins: readonly string[],
) {
  function mapError(e: unknown) {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof ServiceSetupError)
      return fail(
        e.code === "FORBIDDEN" ? 403 : e.code === "INVALID" ? 400 : 409,
        e.code,
        e.message,
      );
    if (e instanceof SettingsError) return fail(409, e.code, e.message);
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  }
  const g = createGuardedRoute({ access, trustedOrigins, mapError });
  return new Elysia({ prefix: "/api/services/firecrawl", normalize: false })
    .get(
      "/",
      g((c) => setup.status(c.actor)),
    )
    .post(
      "/install",
      g(async (c) => {
        await setup.install(c.actor);
        return { ok: true };
      }),
    )
    .post(
      "/remove",
      g(async (c) => {
        await setup.remove(c.actor);
        return { ok: true };
      }),
    )
    .post(
      "/request",
      g(async (c) => {
        await setup.request(c.actor);
        return { ok: true };
      }),
    );
}
