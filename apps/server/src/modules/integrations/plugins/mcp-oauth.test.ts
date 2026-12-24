import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import { CATALOG } from "./catalog";
import { clientDocument, oneAtATime, readSealed, usableToken, type SignInStore } from "./mcp-oauth";
import { fakeSignInPlugin, fakeVendor, ISSUER, MCP_URL } from "./mcp-oauth-vendor";
import { unregisterPlugin, type PluginDef } from "./registry";
import { actor, world } from "./test-world";

const ID = "signin-fake";
const KEYED = "signin-keyed";
const JSON_REVOKE = "signin-json";
const A = actor("a");
const realFetch = globalThis.fetch;
const base = process.env.ZETTA_OAUTH_REDIRECT_BASE;
let def: PluginDef;
let keyed: PluginDef;
let vendor: ReturnType<typeof fakeVendor>;
let w: ReturnType<typeof world>;

beforeAll(() => {
  def = fakeSignInPlugin(ID);
  keyed = fakeSignInPlugin(KEYED, true);
  fakeSignInPlugin(JSON_REVOKE, false, { revokeJson: "https://8.8.8.8/own-revoke" });
});
afterAll(() => {
  unregisterPlugin(ID);
  unregisterPlugin(KEYED);
  unregisterPlugin(JSON_REVOKE);
});
beforeEach(() => {
  process.env.ZETTA_OAUTH_REDIRECT_BASE = "https://zetta.example.invalid";
  vendor = fakeVendor();
  globalThis.fetch = vendor.fetch;
  w = world({ db: { insert: () => ({ values: async () => {} }) } });
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (base === undefined) delete process.env.ZETTA_OAUTH_REDIRECT_BASE;
  else process.env.ZETTA_OAUTH_REDIRECT_BASE = base;
});

/** What is sealed for the plugin now, opened. */
const saved = (id = ID) => {
  const connection = w.servers.find((s) => s.name === id)?.connectionId;
  const raw = connection ? w.secrets.get(connection)!.secret : undefined;
  return raw === undefined ? undefined : readSealed(raw, "token");
};
const sessionNow = () => JSON.parse(saved()!.session!) as Record<string, unknown>;
const connect = async (id = ID) => (await w.plugins.connect(A, id)) as { authorizeUrl: string };
const signedIn = async () => {
  await w.plugins.install(A, ID, {});
  await w.plugins.callback(A, ID, vendor.approve((await connect()).authorizeUrl));
};
const failure = async (work: Promise<unknown>) =>
  work.then(
    () => ({ code: "none", text: "" }),
    (e: { code?: string; safe?: string; fix?: string; message: string }) => ({
      code: e.code ?? "other",
      text: `${e.message} ${e.safe} ${e.fix}`,
    }),
  );

describe("connect and callback", () => {
  test("Connect registers Zetta and opens the consent page with PKCE, the resource and offline access", async () => {
    await w.plugins.install(A, ID, {});
    const url = new URL((await connect()).authorizeUrl);
    expect(url.origin + url.pathname).toBe("https://8.8.8.8/authorize");
    const q = Object.fromEntries(url.searchParams);
    expect(q).toMatchObject({
      client_id: "client-1",
      redirect_uri: "https://zetta.example.invalid/api/plugins/signin-fake/callback",
      resource: "https://1.1.1.1/mcp",
      code_challenge_method: "S256",
      scope: "read offline_access",
      prompt: "consent",
    });
    // The state is kept as a hash only.
    expect(JSON.stringify(saved())).not.toContain(q.state!);
  });

  test("the callback saves the tokens, and the same address a second time is refused", async () => {
    await w.plugins.install(A, ID, {});
    const back = vendor.approve((await connect()).authorizeUrl);
    await w.plugins.callback(A, ID, back);
    expect(sessionNow()).toMatchObject({ access: "at-1", refresh: "rt-1" });
    expect(saved()!.pending).toBeUndefined();
    expect((await failure(w.plugins.callback(A, ID, back))).code).toBe("INVALID_STATE");
    expect(sessionNow()).toMatchObject({ access: "at-1" });
  });

  test("another person cannot finish a sign-in, and it stays open for the one who started it", async () => {
    const B = actor("b");
    await w.plugins.install(A, ID, {});
    await w.plugins.install(B, ID, {});
    const back = vendor.approve((await connect()).authorizeUrl);
    expect((await failure(w.plugins.callback(B, ID, back))).code).toBe("INVALID_STATE");
    await w.plugins.callback(A, ID, back);
    expect(sessionNow()).toMatchObject({ access: "at-1" });
  });

  test("a wrong or missing issuer in the answer is refused, before the code is sent anywhere", async () => {
    await w.plugins.install(A, ID, {});
    const wrong = vendor.approve((await connect()).authorizeUrl);
    wrong.set("iss", "https://9.9.9.9");
    expect((await failure(w.plugins.callback(A, ID, wrong))).code).toBe("INVALID_STATE");
    const missing = vendor.approve((await connect()).authorizeUrl);
    missing.delete("iss");
    expect((await failure(w.plugins.callback(A, ID, missing))).code).toBe("INVALID_STATE");
    expect(vendor.calls.some((c) => c.url.endsWith("/token"))).toBe(false);
  });

  test("a vendor that does not announce the issuer parameter may leave it out", async () => {
    vendor.metadata = { authorization_response_iss_parameter_supported: undefined };
    await w.plugins.install(A, ID, {});
    const back = vendor.approve((await connect()).authorizeUrl);
    back.delete("iss");
    await w.plugins.callback(A, ID, back);
    expect(sessionNow()).toMatchObject({ access: "at-1" });
  });

  test("a sign-in older than ten minutes, and a declined one, save nothing", async () => {
    await w.plugins.install(A, ID, {});
    const late = vendor.approve((await connect()).authorizeUrl);
    const now = Date.now;
    Date.now = () => now() + 11 * 60_000;
    try {
      expect((await failure(w.plugins.callback(A, ID, late))).code).toBe("STATE_EXPIRED");
    } finally {
      Date.now = now;
    }
    const declined = vendor.approve((await connect()).authorizeUrl);
    declined.delete("code");
    declined.set("error", "access_denied");
    expect((await failure(w.plugins.callback(A, ID, declined))).code).toBe("ACCESS_DENIED");
    expect(saved()).toBeUndefined();
  });

  test("a refused code shows a fixed text, not the vendor's words", async () => {
    await w.plugins.install(A, ID, {});
    const back = vendor.approve((await connect()).authorizeUrl);
    back.set("code", "stolen-code");
    const f = await failure(w.plugins.callback(A, ID, back));
    expect(f.code).toBe("EXCHANGE_FAILED");
    expect(f.text).not.toContain("secret-detail");
    expect(f.text).not.toContain("stolen-code");
  });

  test("an http address that is not this computer cannot be used; localhost can", async () => {
    await w.plugins.install(A, ID, {});
    process.env.ZETTA_OAUTH_REDIRECT_BASE = "http://192.168.1.10:3000";
    expect((await failure(connect())).code).toBe("NOT_CONFIGURED");
    expect(vendor.calls).toEqual([]);
    process.env.ZETTA_OAUTH_REDIRECT_BASE = "http://localhost:3000";
    expect((await connect()).authorizeUrl).toContain("localhost%3A3000");
  });

  test("a new sign-in replaces the old one, which is ended at the vendor", async () => {
    await signedIn();
    await w.plugins.callback(A, ID, vendor.approve((await connect()).authorizeUrl));
    expect(sessionNow()).toMatchObject({ access: "at-2" });
    expect(vendor.revoked).toEqual(["rt-1"]);
  });

  test("Disconnect ends the sign-in at the vendor and forgets it, also when the vendor does not answer", async () => {
    await signedIn();
    await w.plugins.disconnect(A, ID);
    expect(vendor.revoked).toEqual(["rt-1"]);
    expect(saved()).toBeUndefined();
    await w.plugins.callback(A, ID, vendor.approve((await connect()).authorizeUrl));
    vendor.intercept = () => {
      throw new TypeError("network down");
    };
    await w.plugins.disconnect(A, ID);
    expect(saved()).toBeUndefined();
  });

  test("a client that got a secret proves itself with it, at the exchange and at the revocation", async () => {
    vendor.metadata = { token_endpoint_auth_methods_supported: ["client_secret_basic"] };
    vendor.registration = { client_secret: "cs", token_endpoint_auth_method: undefined };
    await signedIn();
    await w.plugins.disconnect(A, ID);
    const basic = `Basic ${Buffer.from("client-1:cs").toString("base64")}`;
    expect(vendor.calls.find((c) => c.url.endsWith("/token"))!.authorization).toBe(basic);
    expect(vendor.calls.find((c) => c.url.endsWith("/revoke"))!.authorization).toBe(basic);
  });
});

describe("what the vendor says about itself is not trusted", () => {
  /** Metadata that is accepted when it comes the normal way. */
  const METADATA = {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    registration_endpoint: `${ISSUER}/register`,
    response_types_supported: ["code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  };
  const refused = async () => {
    await w.plugins.install(A, ID, {});
    const f = await failure(connect());
    expect(saved()).toBeUndefined();
    return f.code;
  };
  const cases: [string, () => void][] = [
    [
      "a private sign-in server",
      () => (vendor.resource = { authorization_servers: ["https://10.0.0.1"] }),
    ],
    [
      "a sign-in server on http",
      () => (vendor.resource = { authorization_servers: ["http://8.8.8.8"] }),
    ],
    ["a resource of another server", () => (vendor.resource = { resource: "https://9.9.9.9/mcp" })],
    ["another issuer in the metadata", () => (vendor.metadata = { issuer: "https://9.9.9.9" })],
    [
      "a consent page on http",
      () => (vendor.metadata = { authorization_endpoint: "http://8.8.8.8/authorize" }),
    ],
    [
      "a token address on http",
      () => (vendor.metadata = { token_endpoint: "http://8.8.8.8/token" }),
    ],
    [
      "a private registration address",
      () => (vendor.metadata = { registration_endpoint: "https://127.0.0.1/register" }),
    ],
    ["no S256", () => (vendor.metadata = { code_challenge_methods_supported: ["plain"] })],
    [
      "no list of PKCE methods",
      () => (vendor.metadata = { code_challenge_methods_supported: undefined }),
    ],
    [
      "a redirect, also to the same host",
      () => {
        vendor.intercept = (u, init) =>
          u.pathname.endsWith("oauth-authorization-server")
            ? init?.redirect === "manual"
              ? new Response(null, { status: 302, headers: { location: `${ISSUER}/elsewhere` } })
              : Response.json(METADATA) // what a fetch that follows it would get
            : undefined;
      },
    ],
    [
      "an answer that is too long",
      () => {
        vendor.intercept = (u) =>
          u.pathname.endsWith("oauth-authorization-server")
            ? Response.json({ ...METADATA, padding: "x".repeat(300 * 1024) })
            : undefined;
      },
    ],
  ];
  test.each(cases)("%s is refused", async (_name, arrange) => {
    arrange();
    expect(await refused()).toBe("SIGN_IN_UNSUPPORTED");
    expect(vendor.calls.some((c) => /10\.0\.0\.1|127\.0\.0\.1|^http:|elsewhere/.test(c.url))).toBe(
      false,
    );
  });

  test("a private token address is not called when the code comes back", async () => {
    vendor.metadata = { token_endpoint: "https://10.0.0.1/token" };
    await w.plugins.install(A, ID, {});
    const back = vendor.approve((await connect()).authorizeUrl);
    expect((await failure(w.plugins.callback(A, ID, back))).code).toBe("SIGN_IN_UNSUPPORTED");
    expect(vendor.calls.some((c) => c.url.includes("10.0.0.1"))).toBe(false);
  });
});

describe("the token a call uses", () => {
  /** The plugin's saved state as the server keeps it: replaced in place. */
  const store = (config: Record<string, string> | undefined, url = MCP_URL) => {
    const at = { config, writes: 0 };
    const s: SignInStore = {
      serverId: "s-1",
      url,
      read: async () => at.config,
      write: async (next) => {
        at.config = { ...next };
        at.writes++;
      },
    };
    return Object.assign(at, { s });
  };
  /** A finished sign-in whose access token has `seconds` to live. */
  const signedInFor = async (seconds: number | undefined) => {
    vendor.expiresIn = seconds;
    await signedIn();
    vendor.expiresIn = 3600;
    return store(saved());
  };

  test("a token with time left is used as it is", async () => {
    const at = await signedInFor(3600);
    expect(await usableToken(def, at.s)).toBe("at-1");
    expect(vendor.refreshes).toBe(0);
  });

  test("ten calls together with an expired token share one refresh, and the new one is saved", async () => {
    const at = await signedInFor(1);
    const tokens = await Promise.all(Array.from({ length: 10 }, () => usableToken(def, at.s)));
    expect(new Set(tokens)).toEqual(new Set(["at-2"]));
    expect(vendor.refreshes).toBe(1);
    expect(JSON.parse(at.config!.session!)).toMatchObject({ access: "at-2", refresh: "rt-2" });
  });

  test("a vendor that sends no new refresh token keeps the old one", async () => {
    const at = await signedInFor(1);
    vendor.intercept = (u) =>
      u.pathname === "/token"
        ? Response.json({ access_token: "at-x", token_type: "Bearer", expires_in: 3600 })
        : undefined;
    expect(await usableToken(def, at.s)).toBe("at-x");
    expect(JSON.parse(at.config!.session!)).toMatchObject({ refresh: "rt-1" });
  });

  test("a refresh waits for a change that is being made, and starts from what it saved", async () => {
    const at = await signedInFor(1);
    const fresh = JSON.stringify({
      ...JSON.parse(at.config!.session!),
      access: "at-new",
      expiresAt: Date.now() + 3_600_000,
    });
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const change = oneAtATime("s-1", async () => {
      await held;
      at.config = { session: fresh };
    });
    const token = usableToken(def, at.s);
    release();
    await change;
    expect(await token).toBe("at-new");
    expect(vendor.refreshes).toBe(0);
  });

  test("a sign-in that is waiting for the person survives a refresh", async () => {
    const at = await signedInFor(1);
    at.config = { ...at.config!, pending: "waiting" };
    await usableToken(def, at.s);
    expect(at.config!.pending).toBe("waiting");
  });

  test("a refused refresh ends the sign-in once, in fixed words, and is not tried again", async () => {
    const at = await signedInFor(1);
    vendor.live.clear();
    const f = await failure(usableToken(def, at.s));
    expect(f.code).toBe("NEEDS_AUTH");
    expect(f.text).toContain("The Vendor sign-in ended.");
    expect(f.text).not.toContain("secret-detail");
    expect((await failure(usableToken(def, at.s))).code).toBe("NEEDS_AUTH");
    expect(vendor.refreshes).toBe(1);
  });

  test("a vendor that does not answer costs nothing: the tokens stay for the next call", async () => {
    const at = await signedInFor(1);
    vendor.intercept = () => {
      throw new TypeError("network down");
    };
    expect((await failure(usableToken(def, at.s))).code).toBe("UNREACHABLE");
    vendor.intercept = undefined;
    expect(await usableToken(def, at.s)).toBe("at-2");
  });

  test("a long run gets a longer token; when that fails, the one it has while it is still good", async () => {
    const at = await signedInFor(300);
    expect(await usableToken(def, at.s)).toBe("at-1");
    vendor.intercept = () => {
      throw new TypeError("network down");
    };
    expect(await usableToken(def, at.s, 600_000)).toBe("at-1");
    vendor.intercept = undefined;
    expect(await usableToken(def, at.s, 600_000)).toBe("at-2");
  });

  test("a token without a lifetime is used until the vendor refuses it", async () => {
    const at = await signedInFor(undefined);
    expect(await usableToken(def, at.s, 600_000)).toBe("at-1");
  });

  test("a token is never handed out for another server than its own", async () => {
    const at = await signedInFor(3600);
    const elsewhere = store(at.config, "https://9.9.9.9/mcp");
    expect((await failure(usableToken(def, elsewhere.s))).code).toBe("NEEDS_AUTH");
  });

  test("a pasted key saved before sign-in existed keeps working, also while a sign-in waits", async () => {
    await w.plugins.install(A, KEYED, { token: "phx_old" });
    const connection = w.servers.find((s) => s.name === KEYED)!.connectionId!;
    expect(w.secrets.get(connection)!.secret).toBe("phx_old"); // stored raw, as before
    expect(await usableToken(keyed, store(saved(KEYED)).s)).toBe("phx_old");
    const { authorizeUrl } = await connect(KEYED);
    expect(await usableToken(keyed, store(saved(KEYED)).s)).toBe("phx_old");
    await w.plugins.callback(A, KEYED, vendor.approve(authorizeUrl));
    expect(await usableToken(keyed, store(saved(KEYED)).s)).toBe("at-1");
    expect(saved(KEYED)!.token).toBeUndefined();
  });
});

describe("a vendor that does not let Zetta register with a public address", () => {
  const DOCUMENT = "https://zetta.example.invalid/api/plugins/signin-fake/client.json";
  const refuse = () => {
    vendor.metadata = { client_id_metadata_document_supported: true };
    vendor.intercept = (u) =>
      u.pathname === "/register"
        ? Response.json(
            { error: "invalid_redirect_uri", error_description: "secret-detail" },
            { status: 400 },
          )
        : undefined;
  };

  test("the client document takes the place of the registration, through the whole sign-in", async () => {
    refuse();
    await signedIn();
    const authorize = new URL((await connect()).authorizeUrl).searchParams;
    expect(authorize.get("client_id")).toBe(DOCUMENT);
    const exchange = vendor.calls.find((c) => c.url.endsWith("/token"))!;
    expect(new URLSearchParams(exchange.body).get("client_id")).toBe(DOCUMENT);
    expect(clientDocument(def)).toEqual({
      client_id: DOCUMENT,
      client_name: "Zetta",
      redirect_uris: [authorize.get("redirect_uri")!],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });

  test("a new sign-in of that shared client does not end the old one at the vendor, which could end both", async () => {
    refuse();
    await signedIn();
    await w.plugins.callback(A, ID, vendor.approve((await connect()).authorizeUrl));
    expect(sessionNow()).toMatchObject({ access: "at-2" });
    expect(vendor.revoked).toEqual([]);
    await w.plugins.disconnect(A, ID);
    expect(vendor.revoked).toEqual(["rt-2"]);
  });

  test("on localhost no vendor could read the document, and a vendor may not take one: Connect says so", async () => {
    refuse();
    await w.plugins.install(A, ID, {});
    process.env.ZETTA_OAUTH_REDIRECT_BASE = "http://localhost:3000";
    const local = await failure(connect());
    expect(local.code).toBe("SIGN_IN_UNSUPPORTED");
    expect(local.text).not.toContain("secret-detail");
    process.env.ZETTA_OAUTH_REDIRECT_BASE = "https://zetta.example.invalid";
    vendor.metadata = {};
    expect((await failure(connect())).code).toBe("SIGN_IN_UNSUPPORTED");
  });

  test("a registration that got no answer is not taken for a refusal", async () => {
    refuse();
    vendor.intercept = (u) => {
      if (u.pathname === "/register") throw new TypeError("network down");
      return undefined;
    };
    await w.plugins.install(A, ID, {});
    expect((await failure(connect())).code).toBe("UNREACHABLE");
  });
});

describe("a key beside the sign-in", () => {
  test("the page is told which one is in use", async () => {
    await w.plugins.install(A, KEYED, { token: "phx_old" });
    expect((await w.plugins.test(A, KEYED)).status.info).toEqual({ via: "key" });
    await w.plugins.callback(A, KEYED, vendor.approve((await connect(KEYED)).authorizeUrl));
    expect((await w.plugins.test(A, KEYED)).status.info).toEqual({ via: "account" });
  });

  test("a key pasted later takes the place of the sign-in, which is ended; a blank field changes nothing", async () => {
    await w.plugins.install(A, KEYED, {});
    await w.plugins.callback(A, KEYED, vendor.approve((await connect(KEYED)).authorizeUrl));
    expect(await w.plugins.configure(A, KEYED, { token: "" })).toMatchObject({ changed: false });
    expect(saved(KEYED)!.session).toBeDefined();
    expect(vendor.revoked).toEqual([]);
    expect(await w.plugins.configure(A, KEYED, { token: "phx_new" })).toMatchObject({
      changed: true,
    });
    expect(saved(KEYED)).toEqual({ token: "phx_new" });
    expect(vendor.revoked).toEqual(["rt-1"]);
  });
});

test("a vendor with its own way to end a sign-in gets it as JSON, with the client's secret", async () => {
  vendor.metadata = {
    token_endpoint_auth_methods_supported: ["client_secret_basic"],
    revocation_endpoint: undefined,
  };
  vendor.registration = { client_secret: "cs", token_endpoint_auth_method: undefined };
  await w.plugins.install(A, JSON_REVOKE, {});
  await w.plugins.callback(
    A,
    JSON_REVOKE,
    vendor.approve((await connect(JSON_REVOKE)).authorizeUrl),
  );
  await w.plugins.disconnect(A, JSON_REVOKE);
  const ended = vendor.calls.find((c) => c.url === "https://8.8.8.8/own-revoke")!;
  expect(JSON.parse(ended.body)).toEqual({
    client_id: "client-1",
    client_secret: "cs",
    refresh_token: "rt-1",
  });
  expect(saved(JSON_REVOKE)).toBeUndefined();
});

describe("the catalog", () => {
  const entry = (id: string) => CATALOG.find((d) => d.id === id)!;

  test("the Supabase server only reads, and asks for no secrets", () => {
    expect(entry("supabase-mcp").mcp).toMatchObject({
      url: "https://mcp.supabase.com/mcp?read_only=true",
      signIn: {
        scopes: [
          "organizations:read",
          "projects:read",
          "database:read",
          "analytics:read",
          "edge_functions:read",
          "environment:read",
          "storage:read",
        ],
      },
    });
  });

  test("a PostHog key is saved as it always was, and is no longer required", async () => {
    await w.plugins.install(A, "posthog", { token: "phx_old" });
    const connection = w.servers.find((s) => s.name === "posthog")!.connectionId!;
    expect(w.secrets.get(connection)!.secret).toBe("phx_old");
    await w.plugins.install(actor("b"), "posthog", {});
  });
});
