import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  selectClientAuthMethod,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { OAuthError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthorizationServerMetadata } from "@modelcontextprotocol/sdk/shared/auth.js";
import {
  checkResourceAllowed,
  resourceUrlFromServerUrl,
} from "@modelcontextprotocol/sdk/shared/auth-utils.js";
import { tenant } from "@zetta/db";

import { assertPublicUrl } from "../../computer/service";
import { b64u, redirectBase, sha } from "./oauth2";
import { PluginError, type PluginContext, type PluginDef } from "./registry";

/**
 * Sign-in for remote MCP servers that let an app register itself (MCP authorization: RFC 9728, 8414, 7591, 7636, 8707). The person clicks
 * Connect and approves at the vendor; there is no app to create and no key to paste. See plans/038-mcp-oauth-sign-in.md.
 *
 * Everything the vendor's metadata says is untrusted: each address is https and public at every request (also where the server allows
 * private networks), redirects are refused, and a token is used only for the server it was issued for. The SDK's small functions do the
 * protocol; its `auth()` is not used, because it may register or start a sign-in in the middle of a tool call.
 */
type Config = Readonly<Record<string, string>>;
type Client = { client_id: string; client_secret?: string; token_endpoint_auth_method?: string };
/** What is needed to talk to the vendor again. Sealed with the tokens. */
type Vendor = {
  issuer: string;
  tokenUrl: string;
  revokeUrl?: string | undefined;
  authMethods: string[];
  resource: string;
  client: Client;
};
type Pending = Vendor & { s: string; v: string; exp: number; redirect: string; iss: boolean };
/** `expiresAt` is absent when the vendor gave no lifetime. */
type Session = Vendor & { access: string; refresh?: string | undefined; expiresAt?: number };

const STATE_TTL_MS = 10 * 60_000;
const REQUEST_MS = 20_000;
const MAX_BYTES = 256 * 1024;

export const signInOf = (d: PluginDef | undefined) =>
  d?.mcp?.transport === "http" ? d.mcp.signIn : undefined;

const parse = <T>(raw: string | undefined): T | undefined => {
  try {
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
};
/** The setting a pasted key is read as. An entry with no key field has one too: a server the person added by hand under its name. */
const keyOf = (key: string | undefined) => key ?? "token";
/** The sealed text of a server that offers sign-in: a JSON object, or a key the person pasted, kept as it is (`key`). */
export function readSealed(raw: string, key: string | undefined): Record<string, string> {
  const v = raw.startsWith("{") ? parse<Record<string, string>>(raw) : undefined;
  return v ?? { [keyOf(key)]: raw };
}
export function writeSealed(config: Config, key: string | undefined): string | undefined {
  const filled = Object.entries(config).filter(([, v]) => v !== "");
  if (!filled.length) return undefined;
  return filled.length === 1 && filled[0]![0] === keyOf(key)
    ? filled[0]![1]
    : JSON.stringify(Object.fromEntries(filled));
}

const NEEDS = {
  none: (service: string) => `${service} is not connected.`,
  ended: (service: string) => `The ${service} sign-in ended.`,
  refused: (service: string) => `${service} refused the saved sign-in or key.`,
};
export const needsSignIn = (service: string, why: keyof typeof NEEDS = "none") =>
  new PluginError("NEEDS_AUTH", NEEDS[why](service), "Open the plugin and click Connect.");
const unreachable = (service: string) =>
  new PluginError("UNREACHABLE", `${service}'s sign-in server did not answer.`, "Try again later.");
const unsupported = (service: string) =>
  new PluginError(
    "SIGN_IN_UNSUPPORTED",
    `${service}'s sign-in did not answer the way Zetta expects.`,
    "Try again later. If it stays like this, the service changed its sign-in.",
  );

/**
 * A request to an address the vendor named. A redirect is not followed (it comes back with no `Location`, so nothing after this can follow
 * it either), the answer is bounded, and its body never reaches a log or an error.
 */
const guarded = (service: string) => async (url: string | URL, init?: RequestInit) => {
  const u = new URL(url);
  if (u.protocol !== "https:") throw unsupported(service);
  await assertPublicUrl(u.href).catch(() => {
    throw unsupported(service);
  });
  const signal = AbortSignal.timeout(REQUEST_MS);
  try {
    const res = await fetch(u, { ...init, redirect: "manual", signal });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) throw unsupported(service);
      chunks.push(chunk);
    }
    return new Response(size ? Buffer.concat(chunks) : null, { status: res.status });
  } catch (e) {
    throw e instanceof PluginError ? e : unreachable(service);
  }
};
/** Runs an SDK step. Its errors can quote the vendor's answer, so only a fixed text goes on. */
async function step<T>(service: string, work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (e) {
    throw e instanceof PluginError ? e : unsupported(service);
  }
}

const isHttps = (url: string | undefined) => Boolean(url && URL.parse(url)?.protocol === "https:");
const sameIssuer = (a: string, b: string) => a.replace(/\/$/, "") === b.replace(/\/$/, "");
/** Whether a token for `resource` may be sent to `server`. */
const covers = (resource: string, server: string) =>
  Boolean(URL.parse(resource)) &&
  checkResourceAllowed({
    requestedResource: resourceUrlFromServerUrl(server),
    configuredResource: resource,
  });
const metadataOf = (v: Pick<Vendor, "issuer" | "tokenUrl" | "authMethods">) =>
  ({
    issuer: v.issuer,
    authorization_endpoint: v.issuer,
    token_endpoint: v.tokenUrl,
    response_types_supported: ["code"],
    token_endpoint_auth_methods_supported: v.authMethods,
  }) as AuthorizationServerMetadata;

/** Where the vendor sends the person back. Vendors accept https, or http on this computer. */
function returnAddress(id: string, service: string) {
  const u = URL.parse(`${redirectBase()}/api/plugins/${id}/callback`);
  const local = u && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (!u || !(u.protocol === "https:" || (u.protocol === "http:" && local)))
    throw new PluginError(
      "NOT_CONFIGURED",
      `${service} only signs in to an https address, and this Zetta has none.`,
      "Ask the administrator to give Zetta an https address (ZETTA_SERVER_URL), then connect again.",
    );
  return u.href;
}

const running = new Map<string, Promise<unknown>>();
/**
 * One change at a time to the sign-in of one configuration (its server row id, which belongs to one workspace): connect, callback, refresh
 * and disconnect. Each reads the saved state again when its turn comes, so none writes back tokens another one already replaced.
 */
export async function oneAtATime<T>(serverId: string, work: () => Promise<T>): Promise<T> {
  const turn = (running.get(serverId) ?? Promise.resolve()).then(work, work);
  running.set(serverId, turn);
  try {
    return await turn;
  } finally {
    if (running.get(serverId) === turn) running.delete(serverId);
  }
}

/** The workspace a sign-in was started in. Not trusted: the identity check takes it only for a member, and the whole state is compared. */
export const workspaceOfState = (state: string | null) =>
  state?.match(/\.([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i)?.[1];

/** The address of this installation's client document for one plugin. It is also the client's id, character for character. */
const clientDocumentUrl = (id: string) => `${redirectBase()}/api/plugins/${id}/client.json`;
/**
 * What a vendor that does not let Zetta register with a public address (Vercel) reads instead: who this client is and where it may send
 * people back (Client ID Metadata Document). Public, and the same for every workspace: it must never say anything about one.
 */
export function clientDocument(d: PluginDef | undefined) {
  if (!d || !signInOf(d)) return undefined;
  return {
    client_id: clientDocumentUrl(d.id),
    client_name: "Zetta",
    redirect_uris: [returnAddress(d.id, d.name)],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

async function start(d: PluginDef, ctx: PluginContext) {
  const url = d.mcp?.transport === "http" ? d.mcp.url : "";
  const redirect = returnAddress(d.id, d.name);
  const fetchFn = guarded(d.name);
  const about = await step(d.name, discoverOAuthProtectedResourceMetadata(url, {}, fetchFn));
  const issuer = about.authorization_servers?.[0];
  if (!issuer || !covers(about.resource, url)) throw unsupported(d.name);
  const meta = await step(d.name, discoverAuthorizationServerMetadata(issuer, { fetchFn }));
  if (
    !meta ||
    !sameIssuer(meta.issuer, issuer) ||
    !isHttps(meta.authorization_endpoint) ||
    !isHttps(meta.token_endpoint) ||
    !meta.code_challenge_methods_supported?.includes("S256")
  )
    throw unsupported(d.name);
  const authMethods = meta.token_endpoint_auth_methods_supported ?? [];
  const wanted = signInOf(d)?.scopes ?? about.scopes_supported ?? [];
  // Vendors that know this scope give a refresh token only when it is asked for.
  const offline = meta.scopes_supported?.includes("offline_access") ? ["offline_access"] : [];
  const scope = [...new Set([...wanted, ...offline])].join(" ") || undefined;
  // A vendor may refuse to register a public address and read Zetta's client document from it instead.
  const byDocument =
    (meta as Record<string, unknown>).client_id_metadata_document_supported === true &&
    redirect.startsWith("https://") &&
    authMethods.includes("none");
  const registered = await step(
    d.name,
    registerClient(issuer, {
      metadata: meta,
      clientMetadata: {
        client_name: "Zetta",
        redirect_uris: [redirect],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: ["none", "client_secret_basic", "client_secret_post"].find(
          (m) => authMethods.includes(m),
        ),
      },
      ...(scope ? { scope } : {}),
      fetchFn,
    }).catch((e): Client => {
      if (e instanceof PluginError || !byDocument) throw e;
      return { client_id: clientDocumentUrl(d.id), token_endpoint_auth_method: "none" };
    }),
  );
  const { client_id, client_secret, token_endpoint_auth_method } = registered;
  const client = JSON.parse(
    JSON.stringify({ client_id, client_secret, token_endpoint_auth_method }),
  ) as Client;
  // The vendor's redirect names no workspace, so the state does. A person may be in several, each with its own configuration.
  const workspace = tenant.current();
  const state = b64u(randomBytes(32)) + (workspace ? `.${workspace}` : "");
  const { authorizationUrl, codeVerifier } = await step(
    d.name,
    startAuthorization(issuer, {
      metadata: meta,
      clientInformation: client,
      redirectUrl: redirect,
      state,
      resource: about.resource as unknown as URL, // as the vendor wrote it: a URL object would add a slash some refuse
      ...(scope ? { scope } : {}),
    }),
  );
  const revokeUrl = (meta as { revocation_endpoint?: string }).revocation_endpoint;
  const pending: Pending = {
    s: b64u(sha(state)),
    v: codeVerifier,
    exp: Date.now() + STATE_TTL_MS,
    redirect,
    iss: (meta as Record<string, unknown>).authorization_response_iss_parameter_supported === true,
    issuer,
    tokenUrl: meta.token_endpoint,
    ...(isHttps(revokeUrl) ? { revokeUrl } : {}),
    authMethods,
    resource: about.resource,
    client,
  };
  // Beside what is saved: a working key or sign-in stays in use until this one is finished.
  await ctx.setConfig({ ...ctx.config, pending: JSON.stringify(pending) });
  return { authorizeUrl: authorizationUrl.href };
}

const sessionFrom = (
  v: Vendor,
  t: { access_token: string; refresh_token?: string | undefined; expires_in?: number | undefined },
): Session => ({
  issuer: v.issuer,
  tokenUrl: v.tokenUrl,
  revokeUrl: v.revokeUrl,
  authMethods: v.authMethods,
  resource: v.resource,
  client: v.client,
  access: t.access_token,
  refresh: t.refresh_token,
  ...(t.expires_in === undefined ? {} : { expiresAt: Date.now() + t.expires_in * 1000 }),
});

async function finish(d: PluginDef, ctx: PluginContext, params: URLSearchParams) {
  const pending = parse<Pending>(ctx.config.pending);
  const state = params.get("state") ?? "";
  const a = Buffer.from(b64u(sha(state)));
  const b = Buffer.from(pending?.s ?? "");
  if (!pending || !state || a.length !== b.length || !timingSafeEqual(a, b))
    throw new PluginError("INVALID_STATE", "That sign-in link is no longer valid. Start again.");
  const { pending: _used, ...kept } = ctx.config;
  await ctx.setConfig(kept); // single use, gone before the code is exchanged
  if (Date.now() > pending.exp)
    throw new PluginError("STATE_EXPIRED", "That sign-in took too long. Start again.");
  // An answer from another sign-in server than the one this started at (mix-up) is refused, an error included.
  const iss = params.get("iss");
  if (iss === null ? pending.iss : !sameIssuer(iss, pending.issuer))
    throw new PluginError("INVALID_STATE", `That answer did not come from ${d.name}. Start again.`);
  if (params.get("error")) throw new PluginError("ACCESS_DENIED", `${d.name} access was declined.`);
  const code = params.get("code");
  if (!code || code.length > 4000)
    throw new PluginError("INVALID_STATE", `${d.name} did not return a code.`);
  const tokens = await exchangeAuthorization(pending.issuer, {
    metadata: metadataOf(pending),
    clientInformation: pending.client,
    authorizationCode: code,
    codeVerifier: pending.v,
    redirectUri: pending.redirect,
    resource: pending.resource as unknown as URL,
    fetchFn: guarded(d.name),
  }).catch((e) => {
    if (e instanceof PluginError) throw e;
    throw new PluginError(
      "EXCHANGE_FAILED",
      `${d.name} refused the sign-in.`,
      "Connect again from the plugin page.",
    );
  });
  await ctx.setConfig({ session: JSON.stringify(sessionFrom(pending, tokens)) });
  const old = parse<Session>(kept.session);
  // With the shared client document both sign-ins are one client at the vendor: ending the old one could end the new one too.
  if (old?.client.client_id !== pending.client.client_id) await revoke(d, old);
}

/** Ends a sign-in at the vendor, when it has an address for that (RFC 7009). Best effort: here it is forgotten either way. */
async function revoke(d: PluginDef, s: Session | undefined) {
  if (!s) return;
  const own = signInOf(d)?.revokeJson;
  if (own) {
    await guarded(d.name)(own, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: s.client.client_id,
        client_secret: s.client.client_secret,
        refresh_token: s.refresh,
      }),
    }).catch(() => undefined);
    return;
  }
  if (!s.revokeUrl) return;
  const body = new URLSearchParams({
    token: s.refresh ?? s.access,
    token_type_hint: s.refresh ? "refresh_token" : "access_token",
  });
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
  const { client_id, client_secret } = s.client;
  if (selectClientAuthMethod(s.client, s.authMethods) === "client_secret_basic")
    headers.Authorization = `Basic ${Buffer.from(`${client_id}:${client_secret}`).toString("base64")}`;
  else {
    body.set("client_id", client_id);
    if (client_secret && s.client.token_endpoint_auth_method !== "none")
      body.set("client_secret", client_secret);
  }
  await guarded(d.name)(s.revokeUrl, { method: "POST", headers, body }).catch(() => undefined);
}

/** The lifecycle hooks of a catalog entry with sign-in. The plugin service runs each one alone (`oneAtATime`), on state it just read. */
export const signInHooks = (def: () => PluginDef) =>
  ({
    connect: (ctx) => start(def(), ctx),
    callback: (ctx, params) => finish(def(), ctx, params),
    async disconnect(ctx) {
      await revoke(def(), parse<Session>(ctx.config.session));
      await ctx.setConfig({});
    },
  }) satisfies Pick<PluginDef, "connect" | "callback" | "disconnect">;

/** The saved state of one configuration: `read` gives it as it is now, `write` replaces it in place. */
export type SignInStore = {
  serverId: string;
  /** The address the token will be sent to. */
  url: string;
  read(): Promise<Config | undefined>;
  write(next: Config): Promise<void>;
};
const lasts = (s: Session, ms: number) =>
  s.expiresAt === undefined || s.expiresAt - Date.now() > ms;
/** The vendor's answers that mean this sign-in is over. Anything else may pass, so the tokens are kept. */
const OVER = new Set(["invalid_grant", "invalid_client", "unauthorized_client"]);

/**
 * The bearer token to use now: a pasted key as it is, or the sign-in's access token with at least `minLeftMs` to live, refreshed first
 * when needed. Many vendors take a refresh token once (Railway then cancels everything), so calls that run together share one refresh,
 * and a refresh that failed is never repeated here.
 */
export async function usableToken(
  d: PluginDef,
  store: SignInStore,
  minLeftMs = 60_000,
): Promise<string> {
  const key = keyOf(d.fields.find((f) => f.secret)?.key);
  const current = async () => {
    const config = (await store.read()) ?? {};
    const session = parse<Session>(config.session);
    if (session) {
      if (!covers(session.resource, store.url)) throw needsSignIn(d.name);
      return session;
    }
    const pasted = config[key];
    if (!pasted) throw needsSignIn(d.name, config.ended ? "ended" : "none");
    return pasted;
  };
  const now = await current();
  if (typeof now === "string") return now;
  if (lasts(now, minLeftMs)) return now.access;
  return oneAtATime(store.serverId, async () => {
    const session = await current();
    if (typeof session === "string") return session;
    if (lasts(session, minLeftMs)) return session.access; // another call refreshed it
    const stillGood = lasts(session, 60_000);
    if (!session.refresh) {
      if (stillGood) return session.access;
      throw needsSignIn(d.name, "ended");
    }
    // A sign-in started meanwhile is saved beside the tokens, and stays.
    const { session: _old, ...rest } = (await store.read()) ?? {};
    let next: Session;
    try {
      next = sessionFrom(
        session,
        await refreshAuthorization(session.issuer, {
          metadata: metadataOf(session),
          clientInformation: session.client,
          refreshToken: session.refresh,
          resource: session.resource as unknown as URL,
          fetchFn: guarded(d.name),
        }),
      );
    } catch (e) {
      if (e instanceof OAuthError && OVER.has(e.errorCode)) {
        await store.write({ ...rest, ended: "yes" });
        throw needsSignIn(d.name, "ended");
      }
      if (stillGood) return session.access;
      throw e instanceof PluginError ? e : unreachable(d.name);
    }
    await store.write({ ...rest, session: JSON.stringify(next) });
    return next.access;
  });
}
