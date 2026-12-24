# 038. One-click sign-in for MCP plugins

Status: approved on 2026-12-23. All three phases are built and tested against a faked vendor. Still open: a real sign-in, tool call, refresh and disconnect with each of the six vendors, and Vercel reading the client document from a public address.

Decisions: `vercel-mcp` and `supabase-mcp` stand beside the native plugins; the approval rules stay as they are; the public client document is allowed, and nothing in it may depend on a workspace.

**Goal:** a person clicks Connect, signs in at the vendor, and the bot can use the vendor's MCP server. No app to create, no key to paste. First for Railway, Neon, Stripe, PostHog, Supabase and Vercel. Each later vendor (Linear, Notion, Sentry, Meta Ads...) is one catalog entry.

## What was checked (2026-12-23, live, without an account)

A test client named "Zetta (probe)" was registered with each vendor, once per kind of return address. Then its authorize page was opened, signed out.

| Vendor   | Localhost return address | Public https return address                            | Client     | Refresh token                                                  | Revoke                                                     |
| -------- | ------------------------ | ------------------------------------------------------ | ---------- | -------------------------------------------------------------- | ---------------------------------------------------------- |
| Railway  | accepted                 | accepted                                               | public     | needs `offline_access` and `prompt=consent`; rotates           | no endpoint in its metadata; the person does it in Railway |
| Neon     | accepted                 | accepted                                               | public     | grant listed; lifetime not documented                          | standard endpoint                                          |
| Stripe   | accepted                 | accepted                                               | public     | **the session ends 14 days after sign-in, always**             | standard endpoint                                          |
| PostHog  | accepted                 | accepted                                               | public     | grant listed; lifetime not documented                          | standard endpoint                                          |
| Supabase | accepted                 | accepted                                               | has secret | grant listed; lifetime not documented                          | documented, but its own JSON format (`/v1/oauth/revoke`)   |
| Vercel   | accepted                 | **refused** ("redirect URIs are not approved for use") | public     | its general sign-in docs: `offline_access`, used once, 30 days | standard endpoint                                          |

- Railway cancels the **whole authorization** when an old refresh token is used again. A shared refresh is therefore a requirement, not an optimization.
- Vercel's documented way in for an unreviewed client is a Client ID Metadata Document (CIMD): the `client_id` is an https address that Vercel reads. Railway, Neon and PostHog support it too.
- Not known until a real sign-in: that the vendor returns to Zetta, that the token works, and each token's lifetime.

## The flow

1. **Connect.** Read the MCP server's resource metadata, then the authorization server's metadata. Register a client. Save the pending sign-in, sealed. Send the browser to the vendor.
2. **Callback.** The existing `/api/plugins/:id/callback`. Check and consume the state, check `iss`, exchange the code with PKCE and `resource`, save the tokens.
3. **Use.** `serverSecret` in `mcp.ts` returns a usable access token and refreshes it first when needed. Its three callers (tool calls, `runConfig`, `tokenOf`) do not change shape.
4. **Disconnect.** Revoke at the vendor (best effort), then delete the tokens.

**Which client.** Register first. If the vendor refuses the return address, supports CIMD, and Zetta has a public https address, use a CIMD served by Zetta. So Vercel needs no special case. A new client is registered at each Connect: no stale client to detect or repair.

**Return address.** `redirectBase()`, as today. An installation on a plain `http://` LAN address cannot use this sign-in; Connect says so and names the setting. Pasted keys still work there.

**SDK.** Use its small functions (`discover...`, `registerClient`, `startAuthorization`, `exchangeAuthorization`, `refreshAuthorization`) with our own guarded `fetch`. Do not use its `auth()` or `authProvider`: they can register or start a sign-in in the middle of a tool call, do not share a refresh, do not check the issuer in the metadata, and put raw server answers in error messages.

## Where each secret is kept

**No schema change.** All of it is in the plugin's existing sealed connection. The browser and the bot's prompt never get any of it.

| Value                                                           | Kept                                   |
| --------------------------------------------------------------- | -------------------------------------- |
| State (hash only), PKCE verifier, pending client and addresses  | sealed, one use, 10 minutes            |
| Client id, client secret (Supabase), token and revoke addresses | sealed, until disconnect               |
| Access token, refresh token, expiry, `resource`                 | sealed; replaced in place at a refresh |

A Claude Code run gets the access token in its environment, as pasted keys do today. It never gets the refresh token.

A pasted key stays stored as raw text, as today. The JSON form is read only for a catalog entry that offers sign-in, and a pasted key that looks like JSON is refused.

## Files

- New `plugins/mcp-oauth.ts` (flow, guarded fetch, shared refresh) and its test.
- `plugins/catalog.ts`: a `signIn` helper and the entries. An entry can set scopes and an unusual revoke address; most set neither.
- `mcp.ts`: `serverSecret` and a `NEEDS_AUTH` code. `plugins/service.ts`: `seal`, `load` and `test` for these entries.
- `routes.ts`: one public `GET /api/plugins/:id/client.json` (phase 3).
- Web: the existing Connect panel, also shown in the chat setup card; icons; texts in English and pt-BR.
- `rest.ts` and `oauth2.ts` do not change.

## People already connected

- **PostHog:** nothing changes for a saved key. Connect is offered beside it. The key works until the sign-in completes, then the tokens replace it. The key field stays, optional.
- **Vercel and Supabase:** the MCP servers stand **beside** the native plugins, as `vercel-mcp` and `supabase-mcp`.
  - Replacing them would hide existing installations: a saved native row does not match an MCP definition with the same id.
  - The native tools have guards the MCP servers lack: Vercel variable names without values, Supabase SQL that is read-only by default. The bots' allowed-tool lists also use their names.
  - The MCP servers add sign-in without a token, plus runtime logs and errors (Vercel), and logs and advisors (Supabase).
  - `supabase-mcp` uses `?read_only=true` and asks only for `:read` scopes. A person who wants writes uses the native plugin's existing switch.
- **Railway, Neon, Stripe:** new, sign-in only. No key field, so Stripe's change on 2027-01-11 does not affect them.

## Team and per-person

Both work with the existing rows. A team configuration's token is read and refreshed as its owner, as `serverSecret` does today. Only an administrator connects or disconnects it. If the owner leaves the workspace, calls fail closed, as today.

## Workspaces and organizations

One server holds unrelated organizations, and one person may be in several.

- **Callback.** The vendor's redirect names no workspace, and the server would then use the person's first one. The `state` carries the workspace the sign-in started in. The identity check accepts it only for an active member, the whole state is compared with its saved hash, and the browser returns to that workspace.
- **Separate by construction.** Registration, pending sign-in, tokens and refresh belong to one configuration row, which the workspace wall keeps in one workspace. The same person can use a different vendor account in each.
- **Client document.** It is one public file for the whole installation: the name "Zetta" and the return address. It names no workspace, person or plugin state. All workspaces then share one `client_id` at Vercel, so what Vercel does to another workspace's sign-in of the **same Vercel user** when one is revoked must be tried with a real account. For the same reason, a new sign-in with the shared client does not revoke the old one.

## Approval rules: unchanged, and what that means

- Through Zetta's own tool blocks, the "ask first" kinds are read from the tool's name. `send_money`, `create_refund` and `delete_project` are recognized. `stripe_api_write`, `accept-deploy`, `run_sql` and `apply_migration` are **not**.
- Inside a Claude Code run, every tool of a bound MCP server runs **without a card**, unless the bot's tool list or a workspace rule stops it.

This is true for every MCP plugin today, but these servers can spend money and change production. Limits that exist: the bot's tool list, workspace rules, what the person grants on the consent page (Stripe: permissions per account or sandbox; Neon: read only, one project; Railway: workspaces), and Stripe's own confirmation page for refunds and money movement. The Connect panel says this, on the plugin page and in the setup card. See decision 2.

## Threats and answers

| Threat                                       | Answer                                                                                                                                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Metadata points Zetta at an internal address | Every address: https only, `assertPublicUrl` before each request, also at refresh and revoke. No redirects, 20 s, 256 KB. DNS rebinding stays a known limit, as in `app-integrations.md` |
| A false authorization server (mix-up)        | The metadata's `issuer` must equal the address it was read from. `iss` on the callback must match, and must be present when the vendor says it sends it                                  |
| A token goes to another server               | `resource` must cover the catalog's address, and is sent at authorize, exchange and refresh. It is checked again against the row's address before each use                               |
| Someone else's callback, or a repeated one   | State is hashed, single use, 10 minutes, and tied to the signed-in person's own configuration. PKCE S256 is required                                                                     |
| Two calls refresh together                   | One refresh per configuration. It reads the saved token again first. Connect, callback, refresh and disconnect of one configuration run one at a time                                    |
| A refresh fails halfway                      | Never repeated automatically. "Refused" shows "connect again"; a network fault keeps the tokens                                                                                          |
| Secrets or vendor text in logs and errors    | Fixed texts and codes only. No vendor text, address query or token                                                                                                                       |
| The public client document leaks something   | It holds the name "Zetta" and the return address. It reads no database and no session                                                                                                    |

**Known limits.** A Claude Code run longer than the token's life gets a refusal from that server until the next turn; a run starts with at least 10 minutes left when the vendor allows it. The shared refresh works inside one server process, like the one for `oauth2.ts`.

## Tests

Faked vendor, through the public plugin API. Each guard is broken once to see its test fail.

- Connect, callback, tool call, refresh, disconnect: for a public client and for a client with a secret.
- Ten calls together with an expired token: one refresh, ten successes. Also with a team configuration used by two people.
- A connect that starts during a refresh does not lose the new token.
- Refused: private or `http` address in each metadata field, redirect, wrong issuer, wrong or missing `iss`, wrong `resource`, missing S256, wrong, old or repeated state.
- PostHog: a raw saved key still works, also while a sign-in is pending or after it is cancelled.
- Refused return address: the CIMD is used on public https, and a clear error is shown on LAN.
- `runConfig` leaves out a configuration that is not signed in. No token or secret appears in any error.
- Web: Connect, connected and "connect again" states, on the plugin page and in the setup card.

Then `bun run verify`. A real account is needed for the last proof: one sign-in, one read tool, one refresh and one disconnect per vendor.

## Phases

1. The flow, with **Neon, Railway and Stripe**. Then you try one real sign-in, before more is built on it.
2. **PostHog** (key and sign-in together) and **Supabase** (client secret, own revoke format).
3. **Vercel**, with the client document. Then docs and the full check.

## Decisions for you

1. **Vercel and Supabase beside the native plugins.** Recommended: yes, as above.
2. **Approval.** Recommended: keep today's rules, as the task says, with the warning in the Connect panel. The stricter choice: do not hand Stripe, Railway and Neon to Claude Code directly, so each call passes through Zetta's blocks. That also needs the missing tool names added to the "ask first" list, and it makes these plugins slower to use.
3. **Vercel on a public address** needs one new public route, and Vercel must be able to reach your Zetta. Recommended: yes. Without it, Vercel sign-in works on localhost only.

## Left out

Signing in to an MCP server the person typed in themselves, one client shared by the whole installation, and moving saved keys to sign-in automatically.
