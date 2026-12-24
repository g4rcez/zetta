import { signInHooks } from "./mcp-oauth";
import { registerPlugin, type PluginDef, type PluginField } from "./registry";

/**
 * Catalog of installable MCP servers (data). Endpoints and commands were checked against each vendor's official documentation;
 * `verified: false` shows the entry's note as a warning on the plugin's page. Stdio entries are the ONLY local commands that may ever be started:
 * `catalogStdio()` feeds the MCP allowlist, so the browser can pick an entry but never supply a command or arguments.
 */
const token = (
  label: string,
  help: string,
  placeholder?: string,
  optional?: boolean,
): PluginField[] => [
  { key: "token", label, secret: true, kind: "password", help, placeholder, optional },
];
const remote = (
  d: Omit<PluginDef, "kind" | "mcp" | "auth" | "fields"> & {
    url: string;
    fields?: PluginField[];
    auth?: PluginDef["auth"];
  },
): PluginDef => {
  const { url, fields = [], auth = fields.length ? "api-key" : "none", ...rest } = d;
  return {
    ...rest,
    kind: "mcp",
    auth,
    fields,
    mcp: { transport: "http", url, secretField: fields.find((f) => f.secret)?.key },
  };
};
/** A remote server the person signs in to at the vendor: no app of their own, and no key unless they prefer one (mcp-oauth.ts). */
const signIn = (
  d: Omit<PluginDef, "kind" | "mcp" | "auth" | "fields"> & {
    url: string;
    scopes?: string[];
    revokeJson?: string;
    /** A key the person may paste instead. It keeps working for those who already did. */
    fields?: PluginField[];
  },
): PluginDef => {
  const { url, scopes, revokeJson, fields = [], ...rest } = d;
  const def: PluginDef = {
    ...rest,
    kind: "mcp",
    auth: "oauth",
    fields,
    mcp: {
      transport: "http",
      url,
      secretField: fields.find((f) => f.secret)?.key,
      signIn: { ...(scopes && { scopes }), ...(revokeJson && { revokeJson }) },
    },
    ...signInHooks(() => def),
  };
  return def;
};
const local = (
  d: Omit<PluginDef, "kind" | "mcp" | "auth" | "fields"> & { command: string; args: string[] },
): PluginDef => {
  const { command, args, ...rest } = d;
  return {
    ...rest,
    kind: "mcp",
    auth: "none",
    fields: [],
    mcp: { transport: "stdio", command, args },
  };
};

export const CATALOG: PluginDef[] = [
  signIn({
    id: "railway",
    name: "Railway",
    description: "Deploy and inspect your Railway projects, services, logs and variables.",
    icon: "cloud",
    category: "cloud",
    url: "https://mcp.railway.com",
    scopes: ["workspace:member"],
    docsUrl: "https://docs.railway.com/ai/mcp-server",
    guide: () => [
      "Click Connect and sign in to Railway.",
      "Choose only the workspaces the bot needs. It can deploy and change what is in them.",
      "Disconnect makes Zetta forget the sign-in. To end it at Railway too, revoke Zetta in your Railway account settings.",
    ],
  }),
  signIn({
    id: "neon",
    name: "Neon",
    description: "Work with your Neon Postgres projects: branches, schema, queries and migrations.",
    icon: "database",
    category: "cloud",
    url: "https://mcp.neon.tech/mcp",
    docsUrl: "https://neon.com/docs/ai/neon-mcp-server",
    guide: () => [
      "Click Connect. Neon asks what Zetta may do.",
      "Choose Read only unless a bot must change data, and One project when that is enough.",
    ],
  }),
  signIn({
    id: "stripe",
    name: "Stripe",
    description: "Look up and manage customers, payments, subscriptions and invoices in Stripe.",
    icon: "credit-card",
    category: "other",
    url: "https://mcp.stripe.com",
    docsUrl: "https://docs.stripe.com/mcp",
    guide: () => [
      "Click Connect and sign in to Stripe.",
      "Choose the accounts or sandboxes and the permissions. Start with a sandbox, or with read permissions.",
      "Stripe ends every sign-in after 14 days. Connect again when the plugin says so.",
    ],
  }),
  // Beside the native `vercel` and `supabase` plugins, which keep their own tools and guards (plans/038-mcp-oauth-sign-in.md).
  signIn({
    id: "vercel-mcp",
    name: "Vercel (sign-in)",
    description:
      "Projects, deployments, runtime logs and errors through Vercel's own server, with a sign-in and no token.",
    icon: "triangle",
    category: "cloud",
    url: "https://mcp.vercel.com",
    docsUrl: "https://vercel.com/docs/mcp/vercel-mcp",
    guide: () => [
      "Click Connect and sign in to Vercel.",
      "The Vercel plugin with an access token is a separate one. Use one of them for a bot, not both.",
    ],
  }),
  signIn({
    id: "supabase-mcp",
    name: "Supabase (sign-in)",
    description:
      "Read your Supabase projects: tables, read-only SQL, logs and advisors, with a sign-in and no token.",
    icon: "database",
    category: "cloud",
    url: "https://mcp.supabase.com/mcp?read_only=true",
    // What the read-only tools use. Not `secrets:read`: bots get no API keys, so the tool that lists them is refused by Supabase.
    scopes: [
      "organizations:read",
      "projects:read",
      "database:read",
      "analytics:read",
      "edge_functions:read",
      "environment:read",
      "storage:read",
    ],
    revokeJson: "https://api.supabase.com/v1/oauth/revoke",
    docsUrl: "https://supabase.com/docs/guides/ai-tools/mcp",
    guide: () => [
      "Click Connect, sign in to Supabase and choose the organization.",
      "It only reads. For a bot that must change data, use the Supabase plugin with an access token and turn on SQL writes there.",
    ],
  }),
  remote({
    id: "sentry",
    name: "Sentry",
    description: "Search issues, events and releases in your Sentry organisation.",
    icon: "bug",
    category: "monitoring",
    url: "https://mcp.sentry.dev/mcp",
    docsUrl: "https://mcp.sentry.dev/",
    verified: false,
    notes:
      "Sentry documents OAuth for this endpoint. This connection sends a user auth token as a bearer token instead, and Sentry may refuse it.",
    fields: token(
      "Sentry user auth token",
      "Create a token at sentry.io/settings/account/api/auth-tokens with read scopes.",
      "sntryu_...",
    ),
  }),
  signIn({
    id: "posthog",
    name: "PostHog",
    description: "Query product analytics, flags and experiments.",
    icon: "chart-line",
    category: "analytics",
    url: "https://mcp.posthog.com/mcp",
    docsUrl: "https://posthog.com/docs/model-context-protocol",
    fields: token(
      "Personal API key (instead of signing in)",
      "Create one with the MCP Server preset at app.posthog.com/settings/user-api-keys.",
      "phx_...",
      true,
    ),
    guide: () => [
      "Install the plugin, then click Connect and sign in to PostHog.",
      "Choose only the projects the bot needs.",
      "A personal API key works too: paste it in the settings instead of signing in.",
    ],
  }),
  remote({
    id: "cloudflare",
    name: "Cloudflare API",
    description: "Manage Cloudflare accounts, Workers, DNS and more through the API MCP server.",
    icon: "cloud",
    category: "cloud",
    url: "https://mcp.cloudflare.com/mcp",
    docsUrl:
      "https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/",
    fields: token(
      "API token",
      "Create a user or account API token with only the permissions the bot needs.",
    ),
  }),
  remote({
    id: "cloudflare-docs",
    name: "Cloudflare Docs",
    description: "Search the Cloudflare documentation.",
    icon: "book-open",
    category: "docs",
    url: "https://docs.mcp.cloudflare.com/mcp",
    docsUrl:
      "https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/",
    verified: false,
    notes:
      "Cloudflare lists this server as OAuth. This connection signs in with no account, and Cloudflare may refuse it.",
  }),
  remote({
    id: "github",
    name: "GitHub",
    description: "Read repositories, issues, pull requests and code search.",
    icon: "github",
    category: "dev",
    url: "https://api.githubcopilot.com/mcp/",
    docsUrl: "https://github.com/github/github-mcp-server",
    // Drops the saved token so bots use only the server's gh login (the GitHub tools need a token and go away with it).
    disconnect: (ctx) => ctx.setConfig({}),
    guide: () => [
      "Prefer the GitHub CLI. If the server has it logged in (run gh auth login on the server), pick the GitHub CLI box and install: bots use it for git and gh, and no token is needed. Do not ask for a token in that case.",
      "Pick the Access token box only when the server has no CLI login, or when the bot needs the GitHub tools (search, issues, pull requests). Then:",
      "Open https://github.com/settings/personal-access-tokens/new to create a fine-grained token.",
      "Pick only the repositories the bot may touch.",
      "Grant read access to Contents, Issues and Pull requests (add write access only if the bot must change things).",
      "Generate the token, copy it, and paste it in the field of the setup card. Do not paste it in the chat.",
    ],
    fields: token(
      "Personal access token",
      "Needed only without a GitHub CLI login on the server. Use a fine-grained token scoped to the repositories the bot may touch.",
      "github_pat_...",
      true,
    ),
  }),
  remote({
    id: "linear",
    name: "Linear",
    description: "Find and update Linear issues, projects and cycles.",
    icon: "list-checks",
    category: "productivity",
    url: "https://mcp.linear.app/mcp",
    docsUrl: "https://linear.app/docs/mcp",
    fields: token(
      "API key",
      "Create a personal API key in Linear settings (Read-only permission is enough for browsing).",
      "lin_api_...",
    ),
  }),
  remote({
    id: "notion",
    name: "Notion",
    description: "Search and edit Notion pages and databases.",
    icon: "notebook",
    category: "productivity",
    url: "https://mcp.notion.com/mcp",
    docsUrl: "https://developers.notion.com/guides/mcp/get-started-with-mcp",
    notes:
      "Bearer MCP tokens are available on Business and Enterprise plans (Developer portal > New MCP token).",
    fields: token("MCP token", "Workspace owners create it in the Notion Developer portal."),
  }),
  remote({
    id: "context7",
    name: "Context7",
    description: "Up-to-date library documentation for coding bots.",
    icon: "library",
    category: "docs",
    url: "https://mcp.context7.com/mcp",
    docsUrl: "https://github.com/upstash/context7",
    fields: token(
      "API key (optional)",
      "A free key from context7.com/dashboard raises rate limits.",
      "ctx7sk-...",
      true,
    ),
  }),
  local({
    id: "playwright",
    name: "Playwright",
    description: "A headless browser the bot can drive (runs on the Zetta server).",
    icon: "globe",
    category: "browser",
    command: "npx",
    args: ["-y", "@playwright/mcp@0.0.83", "--headless"],
    docsUrl: "https://github.com/microsoft/playwright-mcp",
    notes: "Runs locally through npx on the server; the first call downloads the package.",
  }),
  local({
    id: "chrome-devtools",
    name: "Chrome DevTools",
    description: "Inspect pages, performance and the console with a headless Chrome.",
    icon: "bug-play",
    category: "browser",
    command: "npx",
    args: ["-y", "chrome-devtools-mcp@1.12.0", "--headless"],
    docsUrl: "https://github.com/ChromeDevTools/chrome-devtools-mcp",
    verified: false,
    notes: "Runs Chrome headless on the server through npx; the first call downloads the package.",
  }),
];

/** Complete argv of every local command a catalog entry may run (merged into the MCP stdio allowlist). */
export const catalogStdio = () =>
  CATALOG.flatMap((d) =>
    d.mcp?.transport === "stdio" ? [{ command: d.mcp.command, args: d.mcp.args }] : [],
  );
for (const d of CATALOG) registerPlugin(d);
