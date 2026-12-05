# Plan 002: Paginate people, team and workspace lists

> **Executor instructions**: Follow the steps in order and run each check. On a STOP condition, stop and report; do not improvise. When done, update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git status --short -- apps/server/src/modules/{teams,profile,workspaces,identity,org,engine-accounts,settings} apps/web/src` and `git log --oneline 76449dd0..HEAD -- apps/server/src/modules/{teams,profile,workspaces,identity,org,engine-accounts,settings} apps/web/src`.
> This plan was read from a working tree with uncommitted work that another session was still editing. Line numbers are approximate: find each symbol by name and compare it with "Current state". If a route's response shape differs from the table, STOP.

## Status

- **Priority**: P2. **Effort**: M. **Risk**: LOW. **Depends on**: 001. **Category**: tech-debt
- **Planned at**: commit `76449dd0` plus uncommitted changes, 2026-12-05

## Why this matters

These lists grow with the number of people and are loaded whole. They are also a low-risk first use of the contract.

## Current state: routes

Server paths are under `apps/server/src/modules/`. Every URL has the `/api` prefix.

| GET                       | Handler                         | Answers today                                                | Must answer                                          |
| ------------------------- | ------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------- |
| `/team-roles`             | `teams/routes.ts:90`            | `{ roles }`                                                  | items                                                |
| `/teams`                  | `teams/routes.ts:111`           | `{ teams }`                                                  | items                                                |
| `/teams/:id/people`       | `teams/routes.ts:137`           | `{ people }`                                                 | items                                                |
| `/teams/:id/candidates`   | `teams/routes.ts:141`           | `{ candidates }`                                             | items, `?q=`                                         |
| `/people`                 | `profile/routes.ts:101`         | `{ people }`, `q` filtered in memory                         | items (`pageArray` after the filter), add `?userId=` |
| `/profile/sessions`       | `profile/routes.ts:114`         | `{ sessions }`                                               | items                                                |
| `/workspace/all`          | `workspaces/routes.ts:65`       | `{ workspaces, mayCreate }`                                  | `{ items, nextCursor, mayCreate }`                   |
| `/workspace/operator`     | `workspaces/routes.ts:103`      | `{ workspaces }`                                             | items                                                |
| `/workspace/members`      | `workspaces/routes.ts:182`      | `{ members }`                                                | items, `?q=`                                         |
| `/workspace/invitations`  | `workspaces/routes.ts:189`      | `{ invitations }`                                            | items                                                |
| `/identity/invitations`   | `identity/routes.ts:102`        | `{ invitations }`                                            | items                                                |
| `/org/links`              | `org/routes.ts:70`              | `{ links }` (computed)                                       | items (`pageArray`)                                  |
| `/engine-accounts`        | `engine-accounts/routes.ts:124` | `accounts` plus `workspace`, `methods` and other status keys | `accounts` becomes `items`; the other keys stay      |
| `/engine-accounts/people` | `engine-accounts/routes.ts:175` | `{ accounts }`                                               | items                                                |
| `/settings`               | `settings/routes.ts:47`         | `{ groups, settings }` (24 settings)                         | `{ groups, items, nextCursor }`                      |

`/org`, `/org/draft` and `/teams/:id` are single resources: check they are in `EXEMPT`. `/workspace` (`workspaces.mine`) and `/profile`: check their shape; a single resource is exempt.

## Current state: web readers and cache writers

Paths are under `apps/web/src/`.

- `features/teams/teams-api.ts:91,97,108,110`
- `features/people/people-api.ts:23`
- `features/workspace/workspace-api.ts:77,78,85,95`
- `features/preferences/profile-api.ts:25`
- `features/org/org-api.ts:149`
- `features/engine-accounts/engine-accounts-api.ts:82` (`base`) and every caller of its list functions
- `features/studio/settings-api.ts:38`
- `lib/identity-client.ts:34` (`pendingInvitationsSchema` is a **strict** zod schema: change it to `items` and `nextCursor`) and `:180`
- Uses that need more than a page (confirm with `rg`): team lookup by id in `features/memory/*` and `features/discussions/discussions-page.tsx`; teams filtered by member in `features/teams/bot-teams-section.tsx`; the graph in `features/teams/teams-canvas.tsx`; person lookup in `features/people/person-card.tsx`; member and owner counts in `features/workspace/people-panel.tsx`.

## How to convert a route (plan 001 created these tools)

- Contract: `{ items: T[], nextCursor: string | null }`, request `?cursor=&limit=`, default 50, maximum 100. Type `Page<T>` in `packages/core/src/page.ts`.
- Keep other keys beside `items` only if the route returns them today.
- Server: `apps/server/src/modules/pagination.ts` has `pageQuery` (zod; merge it into the route's filter schema), `encodeCursor`, `decodeCursor`, `tsKey`, `afterKey`, `toPage` and `pageArray`. A bad cursor or `limit=101` must answer 400 through the route's existing `ZodError` mapping.
- Database lists use a keyset: query `limit + 1` rows, ORDER BY ends with `id`, all keys in one direction, nullable keys wrapped in `coalesce`, timestamps carried as text. Lists built in memory use `pageArray` on a stable order.
- Open the store function and confirm its ORDER BY before writing the cursor.
- Add `listPage(...)` beside the store's `list(...)`. Do not change `list(...)`: `zetta-mcp/server.ts`, `chat/chief/*` and chat tools call it.
- Web: `apps/web/src/lib/page.ts` has `callPage`, `pageInfiniteOptions`, `flatItems`, `mapItems`, `removeItem`, `prependItem`, `fetchAllPages`. `components/load-more.tsx` has the "load more" end of list.
- A screen that needs more than one page: lists scroll to load more; pickers search with `?q=`; counts come from a server summary; a lookup by id uses a by-id GET. Use `fetchAllPages` only where "Steps" names it.
- Writes (POST/PATCH/DELETE) keep their answers unless "Steps" says otherwise. If a write's answer is put into a list cache, adapt that cache write.
- Server and web change in the same commit.

## Steps

1. Convert the routes in table order.
2. Counts: add `GET /workspace/members/summary` returning `{ total, owners }` and use it in `people-panel.tsx`.
3. Lookups: team by id uses `GET /teams/:id`; person card uses `/people?userId=`.
4. `fetchAllPages` is allowed for: `teams-canvas.tsx` (draws the whole graph), the settings page (a form grouped by key), and team roles (a short select).
5. Engine accounts on screen: `engine-accounts` list filtered by engine needs a server `?engine=` filter or `fetchAllPages` (accounts are few: use `fetchAllPages`).

For every route above, finish all of these before the next: server query and route, server tests, web readers and cache writers, web test fakes, `scripts/e2e` readers (`rg -n '<path>' scripts`), and move its key from `LEGACY` (`apps/server/src/modules/list-contract-legacy.ts`) to `LISTS` (`list-contract-routes.ts`). A new GET goes in `LISTS` or `EXEMPT`. Call `expectPage(get, path)` from `apps/server/src/test-support/expect-page.ts` in the route's integration test, with rows seeded.

**Verify after each route**: the guard test and that area's suites pass.

## Test plan

Per route: first page, second page through `nextCursor`, `limit=101` is 400, and another user's rows never appear. For `/people`: `q` together with a cursor.

Model server tests on the area's `*.integration.test.ts`, and web tests on the area's existing `*.test.tsx` (each fakes `globalThis.fetch`).

## Commands and done criteria

All must hold:

- [ ] `timeout 600 bunx oxlint` exits 0
- [ ] `cd apps/server && NODE_OPTIONS=--max-old-space-size=14336 timeout 900 bunx tsc --noEmit` shows no error besides the two that predate this work (`regex-worker.ts`, also seen under `zzorig-src/`)
- [ ] `cd apps/web && NODE_OPTIONS=--max-old-space-size=8192 timeout 900 bunx tsc --noEmit` exits 0
- [ ] `cd apps/server && timeout 300 bun test src/modules/list-contract.test.ts` passes
- [ ] The server suites of every touched module pass (same command with the module folder)
- [ ] Each touched web test file passes alone: `cd apps/web && timeout 300 bun test --timeout 30000 ./<file>`
- [ ] `timeout 600 bun test --timeout 30000 tools scripts` passes
- [ ] No entry of this plan's routes remains in `list-contract-legacy.ts`
- [ ] Only touched files are formatted, with `oxfmt` (never `bun run check`, never prettier)

Record any test that already failed before your change, with its output.

## Conventions

Visible text goes through `@/i18n` in `en` and `pt-BR` (plurals need `_many`). Filters live in the URL. No function returning JSX inside a component. Icon-only controls use `ActionHint`. IDs are UUID v7. Read `apps/web/CLAUDE.md` first. No absolute home paths or personal data (public repository). Commit on the current branch, conventional style (`feat(api): ...`); do not create branches and do not push.

## STOP conditions

- A route's shape or a reader differs from this plan.
- A screen needs the whole list and "Steps" does not name it.
- A cursor key is nullable and cannot be wrapped in `coalesce`.
- A check fails twice after a reasonable fix.
- The settings registry has more than 100 entries.
