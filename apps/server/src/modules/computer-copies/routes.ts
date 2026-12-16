import { Elysia } from "elysia";
import { z } from "zod";
import { AccessError, type ActiveActor } from "../identity/access";
import { accessFail, createGuardedRoute, fail } from "../http-response";
import type { ComputerCopyService } from "./service";

const id = z.string().uuid();
/** What to put back: a copy id for the bot's browser sign-ins, one for the shared folder, or both. */
const pick = z
  .strictObject({ profile: id.optional(), files: id.optional() })
  .refine((p) => p.profile || p.files);

/** The saved copies of a bot's computer: the list (dates and sizes, never a path or a file) and Restore. Archives are never served. */
export function createComputerCopyRoutes(
  copies: Pick<ComputerCopyService, "list" | "restore">,
  access: { requireActive(headers: Headers): Promise<ActiveActor> },
  trustedOrigins: readonly string[],
) {
  const g = createGuardedRoute({
    access,
    trustedOrigins,
    mapError: (e) => {
      if (e instanceof AccessError) return accessFail(e);
      const code = (e as Error | undefined)?.message;
      if (code === "NOT_FOUND")
        return fail(404, "NOT_FOUND", "That saved copy is not there any more.");
      if (code === "RESTORING")
        return fail(409, "RESTORING", "A restore is already running. Wait until it is done.");
      if (code === "RUNNING")
        return fail(
          409,
          "RUNNING",
          "A bot that uses what you picked is working. Restore when its run ends.",
        );
      if (e instanceof z.ZodError)
        return fail(400, "INVALID_REQUEST", "Check the details and try again.");
      return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
    },
  });
  return new Elysia({ prefix: "/api", normalize: false })
    .get(
      "/bots/:id/computer-copies",
      g(async (c) => copies.list(c.actor, id.parse(c.params.id))),
    )
    .post(
      "/bots/:id/computer-copies/restore",
      g(async (c) => {
        const r = await copies.restore(c.actor, id.parse(c.params.id), pick.parse(c.body));
        return { copies: r.copies, state: "restoring" as const };
      }, 202),
    );
}
