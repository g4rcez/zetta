import type { createAuthOptions } from "@zetta/auth";

/** They read their own tables as soon as the auth starts, and the frozen schema of the identity proofs has none of them. */
const OAUTH = ["oauth-provider", "cimd"];

/** The app's auth for the identity proofs, without the OAuth server for MCP clients: sign-up, sign-in and sessions are what they prove. */
export function withoutMcp<T extends Pick<ReturnType<typeof createAuthOptions>, "plugins">>(
  options: T,
): T {
  return { ...options, plugins: options.plugins.filter((p) => !OAUTH.includes(p.id)) } as T;
}
