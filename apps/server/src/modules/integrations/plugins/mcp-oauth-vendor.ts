import { createHash, randomBytes } from "node:crypto";

import { signInHooks } from "./mcp-oauth";
import { registerPlugin, type PluginDef } from "./registry";

/** Test helper: a vendor's MCP server and sign-in server, faked at `fetch`. Its hosts are public addresses, so no name is looked up. */
export const MCP_URL = "https://1.1.1.1/mcp";
export const ISSUER = "https://8.8.8.8";

type Json = Record<string, unknown>;
type Reply = Response | undefined;
const json = (v: unknown, status = 200) => Response.json(v, { status });

export function fakeVendor() {
  const vendor = {
    /** Changes to what the vendor says about itself. */
    resource: {} as Json,
    metadata: {} as Json,
    registration: {} as Json,
    /** Answers a request before the vendor does. */
    intercept: undefined as ((url: URL, init?: RequestInit) => Reply | Promise<Reply>) | undefined,
    calls: [] as { url: string; body: string; authorization: string | null }[],
    refreshes: 0,
    expiresIn: 3600 as number | undefined,
    live: new Set<string>(),
    revoked: [] as string[],
  };
  const codes = new Map<string, { challenge: string; redirect: string; client: string }>();
  let n = 0;
  let clients = 0;
  const issue = () => {
    const pair = { access: `at-${++n}`, refresh: `rt-${n}` };
    vendor.live.add(pair.refresh);
    return json({
      access_token: pair.access,
      refresh_token: pair.refresh,
      token_type: "Bearer",
      ...(vendor.expiresIn === undefined ? {} : { expires_in: vendor.expiresIn }),
    });
  };
  const resourceOf = () => ({
    resource: MCP_URL,
    authorization_servers: [ISSUER],
    scopes_supported: ["read"],
    ...vendor.resource,
  });
  const metadataOf = () => ({
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    registration_endpoint: `${ISSUER}/register`,
    revocation_endpoint: `${ISSUER}/revoke`,
    response_types_supported: ["code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["read", "offline_access"],
    authorization_response_iss_parameter_supported: true,
    ...vendor.metadata,
  });
  const token = (form: URLSearchParams) => {
    if (form.get("resource") !== resourceOf().resource)
      return json({ error: "invalid_target" }, 400);
    if (form.get("grant_type") === "refresh_token") {
      vendor.refreshes++;
      // Used once: an old refresh token ends the whole sign-in, as at Railway.
      if (vendor.live.delete(form.get("refresh_token") ?? "")) return issue();
      vendor.live.clear();
      return json({ error: "invalid_grant", error_description: "secret-detail" }, 400);
    }
    const grant = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? "");
    const proof = createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    return grant?.challenge === proof && grant.redirect === form.get("redirect_uri")
      ? issue()
      : json({ error: "invalid_grant", error_description: "secret-detail" }, 400);
  };
  const answer = async (input: URL | Request | string, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = init?.body ? String(init.body) : "";
    vendor.calls.push({
      url: url.href,
      body,
      authorization: new Headers(init?.headers).get("authorization"),
    });
    const early = await vendor.intercept?.(url, init);
    if (early) return early;
    if (url.href === "https://1.1.1.1/.well-known/oauth-protected-resource/mcp")
      return json(resourceOf());
    if (url.href === `${ISSUER}/.well-known/oauth-authorization-server`) return json(metadataOf());
    if (url.href === `${ISSUER}/register`)
      return json(
        { ...JSON.parse(body), client_id: `client-${++clients}`, ...vendor.registration },
        201,
      );
    if (url.href === `${ISSUER}/token`) return token(new URLSearchParams(body));
    if (url.href === `${ISSUER}/revoke`) {
      vendor.revoked.push(new URLSearchParams(body).get("token") ?? "");
      return new Response(null, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  /** The person approves on the vendor's page: the query the browser comes back with. */
  const approve = (authorizeUrl: string) => {
    const q = new URL(authorizeUrl).searchParams;
    const code = randomBytes(8).toString("hex");
    codes.set(code, {
      challenge: q.get("code_challenge") ?? "",
      redirect: q.get("redirect_uri") ?? "",
      client: q.get("client_id") ?? "",
    });
    return new URLSearchParams({ code, state: q.get("state") ?? "", iss: ISSUER });
  };
  return Object.assign(vendor, { fetch: answer as typeof fetch, approve });
}

/** A catalog entry with sign-in that points at the fake vendor. `key`: it also takes a pasted key. */
export function fakeSignInPlugin(
  id: string,
  key = false,
  signIn: { scopes?: string[]; revokeJson?: string } = {},
): PluginDef {
  const def: PluginDef = {
    id,
    name: "Vendor",
    description: "Only for tests.",
    icon: "cloud",
    category: "other",
    kind: "mcp",
    auth: "oauth",
    fields: key ? [{ key: "token", label: "Key", secret: true, optional: true }] : [],
    mcp: {
      transport: "http",
      url: MCP_URL,
      signIn,
      ...(key ? { secretField: "token" } : {}),
    },
    ...signInHooks(() => def),
  };
  return registerPlugin(def);
}
