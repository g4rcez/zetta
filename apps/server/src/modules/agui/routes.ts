/**
 * Studio > Accounts > AG-UI agents. The header arrives sealed to the server key, like every connection secret, and no answer ever holds
 * it: an agent reads back as its name, address and framework.
 */
import { AGUI_HEADER_PURPOSE, AGUI_LIMITS } from "@zetta/core/agui";
import { TransportError } from "@zetta/core/sealed-transport";
import { Elysia } from "elysia";
import { z } from "zod";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { ConnectionsUnavailableError } from "../connections/service";
import { ConnectionStoreError } from "../connections/store-contract";
import {
  TransportKeyExpiredError,
  transportKeyring,
  type TransportKeyring,
} from "../connections/transport";
import { accessFail, fail, out, rejectUntrustedOrigin } from "../http-response";
import { AguiInputError, type AguiAgents } from "./agents";
import { AguiAddressError } from "./run";

const registerBody = z.strictObject({
  name: z.string().trim().min(1).max(AGUI_LIMITS.name),
  url: z.string().trim().min(1).max(AGUI_LIMITS.url),
  framework: z.string().max(200).optional(),
  /** The `Authorization` header, sealed in the browser. Absent: the agent takes none. */
  sealed: z.unknown().optional(),
});

const updateBody = z
  .strictObject({
    name: z.string().trim().min(1).max(AGUI_LIMITS.name).optional(),
    url: z.string().trim().min(1).max(AGUI_LIMITS.url).optional(),
    framework: z.string().max(200).optional(),
    /** `keep` (the default) leaves the header, `remove` deletes it, `replace` takes the value sealed in `sealed`. */
    header: z.enum(["keep", "replace", "remove"]).default("keep"),
    sealed: z.unknown().optional(),
  })
  .refine((v) => (v.header === "replace") === (v.sealed !== undefined), {
    message: "a new header comes sealed, and only with header: replace",
  });

export function createAguiRoutes(
  deps: { access: ReturnType<typeof createIdentityAccess>; agents: AguiAgents },
  trustedOrigins: readonly string[],
  keyring: TransportKeyring = transportKeyring,
) {
  const { access, agents } = deps;
  function mapError(e: unknown) {
    if (e instanceof AguiAddressError)
      return fail(
        400,
        "BLOCKED_URL",
        "That address is not allowed. Use the agent's public http or https address (private and local addresses need the administrator's permission).",
      );
    if (e instanceof AguiInputError)
      return fail(
        400,
        "INVALID_REQUEST",
        e.field === "header"
          ? "The authorization header must be one line of plain text."
          : "Check the details and try again.",
      );
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof ConnectionsUnavailableError)
      return fail(
        503,
        "CONNECTIONS_NOT_CONFIGURED",
        "Connections are not configured on this server.",
      );
    if (e instanceof ConnectionStoreError)
      return e.code === "not-found"
        ? fail(404, "NOT_FOUND", "Resource not found.")
        : e.code === "invalid-input"
          ? fail(400, "INVALID_REQUEST", "Check the details and try again.")
          : fail(503, "CONNECTIONS_UNAVAILABLE", "Connections are unavailable right now.");
    if (e instanceof TransportKeyExpiredError)
      return fail(409, "TRANSPORT_KEY_EXPIRED", "The encryption key rotated. Try again.");
    if (e instanceof z.ZodError || e instanceof TransportError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  }
  type Ctx = {
    userId: string;
    actor: Awaited<ReturnType<typeof access.requireActive>>;
    body: unknown;
    params: Record<string, string>;
  };
  const g =
    (work: (c: Ctx) => Promise<unknown>, status = 200) =>
    async ({
      request,
      body,
      params,
    }: {
      request: Request;
      body: unknown;
      params: Record<string, string>;
    }) => {
      try {
        const denied = rejectUntrustedOrigin(request, trustedOrigins);
        if (denied) return denied;
        const actor = await access.requireActive(request.headers);
        return out(await work({ userId: actor.userId, actor, body, params }), status);
      } catch (e) {
        return mapError(e);
      }
    };
  const openHeader = async (sealed: unknown, userId: string) =>
    z
      .strictObject({ secret: z.string().min(1).max(AGUI_LIMITS.header) })
      .parse(await keyring.open(sealed, { userId, purpose: AGUI_HEADER_PURPOSE })).secret;
  return new Elysia({ prefix: "/api", normalize: false })
    .get(
      "/agui-agents",
      g(async (c) => ({ items: await agents.list(c.actor), nextCursor: null })),
    )
    .post(
      "/agui-agents",
      g(async (c) => {
        const v = registerBody.parse(c.body);
        const header = v.sealed === undefined ? null : await openHeader(v.sealed, c.userId);
        return {
          agent: await agents.register(c.actor, {
            name: v.name,
            url: v.url,
            framework: v.framework,
            header,
          }),
        };
      }, 201),
    )
    .patch(
      "/agui-agents/:id",
      g(async (c) => {
        const id = z.string().uuid().parse(c.params.id);
        const v = updateBody.parse(c.body);
        return {
          agent: await agents.update(c.actor, id, {
            name: v.name,
            url: v.url,
            framework: v.framework,
            header:
              v.header === "replace"
                ? { action: "replace", value: await openHeader(v.sealed, c.userId) }
                : { action: v.header },
          }),
        };
      }),
    )
    .delete(
      "/agui-agents/:id",
      g(async (c) => agents.remove(c.actor, z.string().uuid().parse(c.params.id))),
    );
}
