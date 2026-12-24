# Application integrations decision (RFC-042)

Status: accepted for v1 (implementation: `apps/server/src/modules/integrations`, `connections`). Owner approval for external providers is recorded below as **per-user opt-in**, not as an installation-wide grant.

## Decision

1. **MCP is the only generic tool-integration path.** Official TypeScript SDK `@modelcontextprotocol/sdk` 1.32.1 (MIT). Two transports:
   - **Streamable HTTP**: public HTTPS addresses only (same SSRF policy as browser use: no localhost, private, link-local or `.local/.internal` targets, DNS-resolved check). Optional bearer token from the owner's sealed connection (`connectionId`), resolved at call time.
   - **stdio**: only commands the installation administrator listed in the setting `mcpAllowlist` (Studio > Server settings) (exact path match). Minimal environment (`PATH`, `HOME`), no secrets inherited. This is the _local-process containment_ rule: a user can never make the server run an arbitrary command.
2. **Per-user binding.** MCP servers belong to one user (`mcp_server`). A bot may use a server only through that same user's `bot_integration` row. Sharing a bot never shares servers, connections, chats or memory; another user must add and bind their own server.
3. **Sessions are short-lived.** A standalone call opens a session, applies a 20 s deadline and always closes it; within one chat turn a _scope_ keeps a server's session open across the bot's tool calls (stateful servers like a browser need that) and closes it when the turn ends (tests count open/close). Stdio servers run in a neutral temporary working directory. Results are text-only and capped at 8 KB.
4. **Secrets.** Never stored in `mcp_server`; injected as an `Authorization` header from the sealed store. Revoked/missing connection means the call is not made and no other credential is tried.
   - **Sign-in to an MCP server** (`plugins/mcp-oauth.ts`, plan 038): a catalog entry made with `signIn(...)` needs no key. Zetta registers itself with the vendor and the person approves there. The tokens are sealed in the plugin's connection and refreshed at use; calls that run together share one refresh.
   - Every address the vendor names is public https at each request, whatever `allowPrivateNetwork` says. The issuer is checked, redirects are refused, and a token is used only for the server it was issued for.
   - The single-use `state` names the workspace the sign-in started in, because the vendor's redirect cannot. The callback runs there only for a member of it. Each workspace has its own registration, tokens and refresh.
   - A vendor that refuses to register a public address (Vercel) reads `GET /api/plugins/<id>/client.json` instead. It is public, reads no database, and says the same for every workspace.
5. **Revocation.** Removing a server deletes its bindings; revoking the connection fails calls closed.

## Source coverage for v1 acceptance

| Source                                                          | Path                                                                                                                                                                                                                     | Status                                                                                                                                                                                                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Blogs / public pages                                            | `source` kind `web`, read through the user's isolated browser profile; or `/browse` in chat                                                                                                                              | Implemented, browser tested; live public-site run done manually                                                                                                                                                                                     |
| RSS/Atom (blogs, Reddit `.rss`, many newsletters' public feeds) | `source` kind `rss`, SSRF-guarded fetch, no redirects, bounded                                                                                                                                                           | Implemented, fake-feed tests                                                                                                                                                                                                                        |
| Email newsletters (private inbox)                               | Needs the user's mailbox access (IMAP/OAuth or an MCP mail server)                                                                                                                                                       | **BLOCKED-EXTERNAL**: needs a user-approved mailbox and OAuth scopes; use a mail MCP server bound by the user, or forward newsletters to a public RSS bridge                                                                                        |
| X timelines                                                     | X's API is paid and login-walled; the browser path needs a signed-in profile and human takeover for login                                                                                                                | **BLOCKED-EXTERNAL** for unattended runs; interactive takeover works                                                                                                                                                                                |
| Reddit                                                          | Public `.rss` feeds via RSS source; authenticated access through the native `reddit` plugin (the user's own Reddit app, OAuth2, read tools by default; NSFW and account actions opt-in; see `docs/operations/reddit.md`) | Implemented; needs a Reddit-approved app                                                                                                                                                                                                            |
| Chrome DevTools (browser debugging/automation)                  | MCP stdio server `chrome-devtools-mcp` bound by the user                                                                                                                                                                 | **Verified live**: real server and real headless Chrome driven through Zetta's MCP layer (list tools, `new_page`, `take_snapshot`) by a test (removed 2026-11-04 with the other opt-in real-model tests; it needed the `npx` path on the allowlist) |
| Repository research                                             | MCP server for the host (e.g. GitHub MCP) bound by the user                                                                                                                                                              | Supported by design; no server is bundled                                                                                                                                                                                                           |

Manual import does **not** satisfy the browser/computer requirement; browser sessions with takeover are implemented separately (RFC-074–078).

## Search and ads

Google Search Console, Analytics and Ads are part of the Google plugin (`docs/operations/google-marketing.md`). Ahrefs, Semrush and Meta Ads are catalog entries (`docs/operations/ahrefs.md`, `semrush.md`, `meta-ads.md`). All of them only read, and who enforces it differs:

- Search Console and Analytics: Google, by the scope.
- Google Ads: our code. Google has one scope, `adwords`, which also allows changes. `google-ads.ts` calls only `listAccessibleCustomers` and `googleAds:search`.
- Semrush: Semrush, when the person makes a read-only key.
- Ahrefs: the address in the catalog leaves out the group of tools that changes projects.
- Meta Ads: our code and Meta. Its server mixes tools that read and tools that change or activate ads. The entry's `onlyTools` names the ones Zetta uses, and `mcp.ts` refuses, hides and leaves out every other one, for a bot with "all tools" too. The token the guide asks for has no permission to change ads.

Meta Ads takes a pasted token, not the MCP sign-in of plan 038. Meta refuses to register an unknown client ("Dynamic registration is not available for this client", checked on 2026-12-23) and wants the client ID of the person's own app instead. A system user's token needs no registration and no sign-in.

## Explicit non-goals

No marketplace, no bespoke connector per README app, no OAuth scope grant by implication, no unapproved network egress from stdio servers (administrator's responsibility: run allowlisted commands in an environment with the egress policy they need).

## Known limits

- Allowlisted stdio commands run as the server's OS user (not in a container). Allowlist only commands you trust.
- DNS rebinding between the address check and the connection is not closed for HTTP servers.
