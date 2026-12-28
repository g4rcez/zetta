import { Elysia } from "elysia";
import { z } from "zod";
import { TransportError } from "@zetta/core/sealed-transport";
import { tenant } from "@zetta/db";
import {
  TransportKeyExpiredError,
  transportKeyring,
  type TransportKeyring,
} from "../connections/transport";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { MAX_ALLOWED_TOOLS } from "./limits";
import { ACCOUNT_USES } from "./account-use";
import { ACCOUNT_USE_ERRORS, AccountUseError } from "./account-use-store";
import { McpError, type Mcp } from "./mcp";
import { clientDocument, workspaceOfState } from "./plugins/mcp-oauth";
import { pastedParams } from "./plugins/pasted-redirect";
import { getPlugin, PluginError } from "./plugins/registry";
import { SourceError, type Sources } from "./sources";
import { accessFail, fail, out, rejectUntrustedOrigin } from "../http-response";
import { pageArray, pageQuery } from "../pagination";

export type IntegrationServices = {
  access: ReturnType<typeof createIdentityAccess>;
  mcp: Mcp;
  sources: Sources;
};
const uuid = z.string().uuid();
const pluginId = z.string().regex(/^[a-z0-9_-]{1,32}$/);
/** Which configuration of a plugin a request is about: the user's own (default) or the workspace's team one. */
const scopeOf = z.enum(["mine", "team"]);
/** What a sealed plugin body opens to. Same limits the plaintext body had. */
const sealedConfig = z.strictObject({
  config: z.record(z.string().max(40), z.string().max(4000)).default({}),
});

const accountUseBody = z.strictObject({ use: z.enum(ACCOUNT_USES) });

export function createIntegrationRoutes(
  { access, mcp, sources }: IntegrationServices,
  trustedOrigins: readonly string[],
  keyring: TransportKeyring = transportKeyring,
) {
  type Ctx = {
    actor: Awaited<ReturnType<typeof access.requireActive>>;
    body: unknown;
    params: Record<string, string>;
    query: Record<string, string | undefined>;
    scope: z.infer<typeof scopeOf>;
  };
  function mapError(e: unknown) {
    if (e instanceof AccessError) return accessFail(e);
    if (e instanceof McpError)
      return fail(
        e.code === "NOT_BOUND"
          ? 404
          : e.code === "TOOL_NOT_ALLOWED"
            ? 403
            : e.code === "TIMEOUT"
              ? 504
              : e.code === "FAILED"
                ? 502
                : 400,
        e.code,
        e.code === "STDIO_NOT_ALLOWED"
          ? "Local commands are for the administrator (or members, when the administrator allows it in Studio > Server settings) and must be on the allowed list there."
          : e.code === "BLOCKED_URL"
            ? "That address is not allowed."
            : e.code === "NOT_BOUND"
              ? "That server is not connected to this bot."
              : e.code === "TOOL_NOT_ALLOWED"
                ? "This bot may not use that tool."
                : e.code === "TIMEOUT"
                  ? "The server took too long."
                  : e.code === "FAILED"
                    ? "The server could not be reached."
                    : "Check the details and try again.",
      );
    if (e instanceof PluginError)
      return fail(
        e.code === "NOT_BOUND"
          ? 404
          : e.code === "TOOL_NOT_ALLOWED" || e.code === "ADMIN_ONLY"
            ? 403
            : e.code === "TIMEOUT"
              ? 504
              : e.code === "ALREADY_INSTALLED"
                ? 409
                : e.code === "CONNECTIONS_NOT_CONFIGURED"
                  ? 503
                  : e.code === "FAILED"
                    ? 502
                    : 400,
        e.code,
        e.safe,
      );
    if (e instanceof AccountUseError)
      return fail(ACCOUNT_USE_ERRORS[e.code][0], e.code, ACCOUNT_USE_ERRORS[e.code][1]);
    if (e instanceof SourceError)
      return fail(
        e.code === "BLOCKED" ? 400 : 502,
        e.code,
        e.code === "BLOCKED" ? "That address is not allowed." : "The source could not be read.",
      );
    if (e instanceof TransportKeyExpiredError)
      return fail(409, "TRANSPORT_KEY_EXPIRED", "The encryption key rotated. Try again.");
    if (e instanceof z.ZodError || e instanceof TransportError)
      return fail(400, "INVALID_REQUEST", "Check the details and try again.");
    console.error("integrations: unhandled error", e);
    return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
  }
  const g =
    (work: (c: Ctx) => Promise<unknown>, status = 200) =>
    async ({
      request,
      body,
      params,
      query,
    }: {
      request: Request;
      body: unknown;
      params: Record<string, string>;
      query: Record<string, string | undefined>;
    }) => {
      try {
        const denied = rejectUntrustedOrigin(request, trustedOrigins);
        if (denied) return denied;
        return out(
          await work({
            actor: await access.requireActive(request.headers),
            body,
            params,
            query,
            scope: scopeOf.catch("mine").parse(new URL(request.url).searchParams.get("scope")),
          }),
          status,
        );
      } catch (e) {
        return mapError(e);
      }
    };
  return (
    new Elysia({ prefix: "/api", normalize: false })
      .get(
        "/mcp/servers",
        g(async (c) => mcp.listServersPage(c.actor, pageQuery.parse(c.query))),
      )
      .post(
        "/mcp/servers",
        g(
          async (c) => ({
            server: await mcp.addServer(
              c.actor,
              z
                .strictObject({
                  name: z.string().regex(/^[a-z0-9_-]{1,32}$/),
                  transport: z.enum(["http", "stdio"]),
                  url: z.string().url().max(2000).optional(),
                  command: z.string().max(300).optional(),
                  args: z.array(z.string().max(300)).max(16).optional(),
                  connectionId: uuid.optional(),
                })
                .parse(c.body),
            ),
          }),
          201,
        ),
      )
      .delete(
        "/mcp/servers/:id",
        g(async (c) => ({ server: await mcp.removeServer(c.actor, uuid.parse(c.params.id)) })),
      )
      .get(
        "/mcp/servers/:id/tools",
        g(async (c) => {
          // Read before the remote server is asked: a bad request opens no session.
          const q = pageQuery.parse(c.query);
          return pageArray(await mcp.tools(c.actor, uuid.parse(c.params.id)), q);
        }),
      )
      .get(
        "/bots/:id/integrations",
        g(async (c) => mcp.boundPage(c.actor, uuid.parse(c.params.id), pageQuery.parse(c.query))),
      )
      .put(
        "/bots/:id/integrations/:serverId",
        g(async (c) => ({
          binding: await mcp.bind(c.actor, uuid.parse(c.params.id), uuid.parse(c.params.serverId)),
        })),
      )
      .get(
        "/bots/:id/integrations/:serverId/tools",
        // The tools come a page at a time; `toolsMode` and `allowedTools` are whole on every page, so a save never works from part of the set.
        g(async (c) => {
          const q = pageQuery.parse(c.query);
          const { tools, ...access } = await mcp.toolAccess(
            c.actor,
            uuid.parse(c.params.id),
            uuid.parse(c.params.serverId),
          );
          return { ...pageArray(tools, q), ...access };
        }),
      )
      .put(
        "/bots/:id/integrations/:serverId/tools",
        g(async (c) =>
          mcp.setToolAccess(
            c.actor,
            uuid.parse(c.params.id),
            uuid.parse(c.params.serverId),
            z
              .strictObject({
                toolsMode: z.enum(["all", "selected"]),
                allowedTools: z.array(z.string().min(1).max(200)).max(MAX_ALLOWED_TOOLS),
              })
              .parse(c.body),
          ),
        ),
      )
      .delete(
        "/bots/:id/integrations/:serverId",
        g(async (c) => ({
          binding: await mcp.unbind(
            c.actor,
            uuid.parse(c.params.id),
            uuid.parse(c.params.serverId),
          ),
        })),
      )
      .get(
        "/plugins/catalog",
        g(async (c) => {
          const q = pageQuery.parse(c.query);
          return pageArray(await mcp.plugins.catalogFor(c.actor), q);
        }),
      )
      .get(
        "/plugins",
        g(async (c) => {
          const q = pageQuery.parse(c.query);
          return pageArray(await mcp.plugins.list(c.actor), q);
        }),
      )
      .post(
        "/plugins",
        g(async (c) => {
          // The config arrives sealed to the server key (see @zetta/core/sealed-transport); a plaintext `config` fails the strict schema.
          const v = z
            .strictObject({
              id: pluginId,
              sealed: z.unknown(),
              botIds: z.array(uuid).max(50).default([]),
            })
            .parse(c.body);
          const { config } = sealedConfig.parse(
            await keyring.open(v.sealed, {
              userId: c.actor.userId,
              purpose: `plugin.install:${v.id}`,
            }),
          );
          return {
            plugin: await mcp.plugins.install(c.actor, v.id, config, v.botIds, c.scope),
          };
        }, 201),
      )
      .delete(
        "/plugins/:id",
        g(async (c) => ({
          plugin: await mcp.plugins.uninstall(c.actor, pluginId.parse(c.params.id), c.scope),
        })),
      )
      .put(
        "/plugins/:id/config",
        g(async (c) => {
          const id = pluginId.parse(c.params.id);
          const { sealed } = z.strictObject({ sealed: z.unknown() }).parse(c.body);
          const { config } = sealedConfig.parse(
            await keyring.open(sealed, {
              userId: c.actor.userId,
              purpose: `plugin.configure:${id}`,
            }),
          );
          return { plugin: await mcp.plugins.configure(c.actor, id, config, c.scope) };
        }),
      )
      .post(
        "/plugins/:id/test",
        g(async (c) => mcp.plugins.test(c.actor, pluginId.parse(c.params.id), c.scope)),
      )
      .post(
        "/plugins/:id/connect",
        g(async (c) =>
          mcp.plugins.connect(
            c.actor,
            pluginId.parse(c.params.id),
            z
              .strictObject({ options: z.record(z.string().max(40), z.unknown()).optional() })
              .parse(c.body ?? {}).options,
            c.scope,
          ),
        ),
      )
      .post(
        "/plugins/:id/disconnect",
        g(async (c) =>
          mcp.plugins.disconnect(
            c.actor,
            pluginId.parse(c.params.id),
            c.scope,
            z
              .strictObject({ options: z.record(z.string().max(40), z.unknown()).optional() })
              .parse(c.body ?? {}).options,
          ),
        ),
      )
      // The address the user pastes when the provider's redirect cannot load (Google "Desktop app" client: a loopback redirect). Same effect as the callback below.
      .post(
        "/plugins/:id/complete",
        g(async (c) => {
          const { url } = z.strictObject({ url: z.string().trim().min(1).max(4000) }).parse(c.body);
          await mcp.plugins.callback(c.actor, pluginId.parse(c.params.id), pastedParams(url));
          return { ok: true };
        }),
      )
      // Read by a vendor's sign-in server, not by a person: no session, no database, and the same answer whoever asks.
      .get("/plugins/:id/client.json", ({ params }) => {
        try {
          const document = clientDocument(getPlugin(params.id));
          if (document)
            return Response.json(document, { headers: { "cache-control": "public, max-age=300" } });
        } catch {
          // This installation has no address a vendor can use.
        }
        return fail(404, "NOT_FOUND", "Resource not found.");
      })
      // Browser navigation from the plugin's OAuth provider: no JSON, no token in the URL; always ends in a redirect to the plugin's page with a status flag.
      .get("/plugins/:id/callback", async ({ request, params }) => {
        const id = pluginId.safeParse(params.id);
        const web = trustedOrigins[0] ?? "";
        const query = new URL(request.url).searchParams;
        // The provider's redirect carries no workspace. A sign-in that names its own in the state is finished there, by a member of it.
        const workspace = workspaceOfState(query.get("state"));
        const back = (ok: boolean, reason?: string) =>
          new Response(null, {
            status: 303,
            headers: {
              location: `${web.replace(/\/+$/, "")}/${id.success ? `plugins/${id.data}` : "studio/plugins"}?plugin=${id.success ? id.data : "unknown"}&status=${ok ? "ok" : "error"}${reason ? `&reason=${encodeURIComponent(reason)}` : ""}${workspace ? `&w=${workspace}` : ""}`,
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
            },
          });
        try {
          if (!id.success) return back(false, "INVALID_REQUEST");
          const plugin = id.data;
          const finish = async () =>
            mcp.plugins.callback(await access.requireActive(request.headers), plugin, query);
          await (workspace ? tenant.open(finish, workspace) : finish());
          return back(true);
        } catch (e) {
          return back(
            false,
            e instanceof PluginError || e instanceof AccessError ? e.code : "UNAVAILABLE",
          );
        }
      })
      .get(
        "/bots/:id/plugins",
        g(async (c) => {
          const q = pageQuery.parse(c.query);
          return pageArray(await mcp.plugins.bindingScopes(c.actor, uuid.parse(c.params.id)), q);
        }),
      )
      // Whose account each plugin of the bot uses for the people it is shared with. Anyone who sees the bot reads it; its owner sets it.
      .get(
        "/bots/:id/account-use",
        g(async (c) =>
          pageArray(
            await mcp.accountUse.list(c.actor, uuid.parse(c.params.id)),
            pageQuery.parse(c.query),
          ),
        ),
      )
      .put(
        "/bots/:id/account-use/:pluginId",
        g(async (c) =>
          mcp.accountUse.set(
            c.actor,
            uuid.parse(c.params.id),
            pluginId.parse(c.params.pluginId),
            accountUseBody.parse(c.body).use,
          ),
        ),
      )
      // The same for every bot of the person at once: a plugin's page shows a switch for each of them.
      .get(
        "/plugins/bindings",
        g(async (c) => ({ bots: await mcp.plugins.bindingScopesByBot(c.actor) })),
      )
      .put(
        "/bots/:id/plugins/:pluginId",
        g(async (c) => ({
          binding: await mcp.plugins.setBinding(
            c.actor,
            uuid.parse(c.params.id),
            pluginId.parse(c.params.pluginId),
            true,
            c.scope,
          ),
        })),
      )
      .delete(
        "/bots/:id/plugins/:pluginId",
        g(async (c) => ({
          binding: await mcp.plugins.setBinding(
            c.actor,
            uuid.parse(c.params.id),
            pluginId.parse(c.params.pluginId),
            false,
            c.scope,
          ),
        })),
      )
      .get(
        "/sources",
        g(async (c) => sources.listPage(c.actor, pageQuery.parse(c.query))),
      )
      .post(
        "/sources",
        g(async (c) => {
          const label = z.string().trim().min(1).max(100);
          const v = z
            .discriminatedUnion("kind", [
              z.strictObject({
                kind: z.enum(["rss", "web"]),
                url: z.string().url().max(2000),
                label,
              }),
              z.strictObject({
                kind: z.literal("email"),
                label,
                connectionId: z.string().min(1).max(100),
                host: z.string().max(253),
                port: z.number().int().min(1).max(65535).optional(),
                user: z.string().min(1).max(254),
                mailbox: z.string().max(100).optional(),
                limit: z.number().int().min(1).max(25).optional(),
              }),
              z.strictObject({
                kind: z.literal("x"),
                label,
                connectionId: z.string().min(1).max(100),
                mode: z.enum(["user", "search"]),
                value: z.string().min(1).max(400),
              }),
            ])
            .parse(c.body);
          return {
            source:
              v.kind === "email"
                ? await sources.addEmail(c.actor, v)
                : v.kind === "x"
                  ? await sources.addX(c.actor, v)
                  : await sources.add(c.actor, v),
          };
        }, 201),
      )
      .delete(
        "/sources/:id",
        g(async (c) => ({ source: await sources.remove(c.actor, uuid.parse(c.params.id)) })),
      )
      .post(
        "/sources/briefing",
        g(async (c) =>
          sources.briefing(
            c.actor,
            z.strictObject({ sourceIds: z.array(uuid).max(10).optional() }).parse(c.body ?? {})
              .sourceIds,
          ),
        ),
      )
  );
}
