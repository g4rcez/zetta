# 030. Client portal

**Goal:** a person with no Zetta account opens a link, sees the items shared with them, leaves notes, and approves or asks for changes. The owner sees one board per client.

**Depends on:** plan 029 (the items are reviews, and external authors are already modelled there).

## What exists today

- Nothing public. Only `login`, `oauth.consent`, `onboarding` and `pair` routes sit outside `_auth` (`apps/web/src/routes`). Snapshots are behind the session. `/share` is the phone share target, not a link.
- Tenant isolation is in the database: each connection sets `app.workspace_id` (`packages/db/src/tenant.ts`), and `requireActive` claims the tenant (`apps/server/src/modules/identity/access.ts:120`).
- Invitation tokens are the pattern to copy (`packages/db/src/schema/identity.ts:70`: `tokenHash`, expiry, revoke, single use).
- Projects (`schema/projects.ts`) and tasks (`schema/tasks.ts`) exist. The task `review` status has no logic.

## Implementation

1. **Schema.**
   - `portal`: workspaceId, ownerUserId, name, projectId?, status enum `active|paused|revoked`.
   - `portal_access`: portalId, tokenHash (unique), label, role enum `viewer|approver`, expiresAt (default 30 days), revokedAt, lastSeenAt.
   - `portal_item`: portalId, kind enum `review|task`, refId, state enum `shown|approved|changes_requested`.
2. **Public API `/api/portal/*`** as its own router that does not use `requireActive`.
   - Resolve the token by hash, then call `tenant.claim(workspaceId)` explicitly, then run only portal-scoped queries.
   - A bad, expired or revoked token returns one generic 404.
   - Responses carry `Cache-Control: no-store` and `X-Robots-Tag: noindex`.
   - Media streams through a portal-scoped content route (Range supported, artifact CSP sandbox from `@zetta/core/artifact-csp`), never through the general artifact routes.
   - POSTs check Origin and are rate limited per token and per IP. Notes are plain text.
3. **External actions** create the same `review_note` rows (authorKind `external`; the name is asked once and kept in localStorage). A decision creates an `attention_item` for the owner. Every external action is audited with the access label.
4. **Owner UI.** `_auth/portals.tsx` and `_auth/portals_.$portalId.tsx`: client list with stage counters (Needs you, In production, With the client), items, link management (create, copy once, rotate, revoke, expiry), activity. It mirrors projects.
5. **Setting.** Typed setting `portals` (choice `off|on`, default `off`, `combine: "narrow"`) so a root can disable it.
6. **Public page** `routes/p.$token.tsx` outside `_auth`: mobile first, one-tap Approve and Ask for changes, version switcher, notes, no Zetta chrome.
7. **Reachability.** The link only works with a public address. Use `apps/server/src/modules/server-reach.ts` to warn when the instance is LAN-only or private-network-only.
8. **Docs.** `docs/operations/portal.md`, and a threat model section in `docs/security/plan.md`.

## Tests

- Token matrix in `isolation-matrix.integration.test.ts`: token A cannot read portal B, another workspace, a revoked or expired link, or an item outside its portal.
- Rate limit.
- XSS in notes and names.
- Range requests on media.
- Setting `off` returns 404.

## Verify

Run the stack, open the link in a private window in Helium at phone size, approve an item, and see the Catch up card.
