# Plan 009: Convert activity, routine, workflow, catch-up and room lists

> **Executor instructions**: Follow the steps in order and run each check. On a STOP condition, stop and report; do not improvise. When done, update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git status --short -- apps/server/src/modules/{features,catch-up,discussions} apps/web/src/features` and `git log --oneline 76449dd0..HEAD -- apps/server/src/modules/{features,catch-up,discussions} apps/web/src/features`.
> This plan was read from a working tree with uncommitted work that another session was still editing. Line numbers are approximate: find each symbol by name and compare it with "Current state". If a route's response shape differs from the table, STOP.

## Status

- **Priority**: P2. **Effort**: L. **Risk**: MED. **Depends on**: 001. **Category**: tech-debt
- **Planned at**: commit `76449dd0` plus uncommitted changes, 2026-12-05

## Why this matters

Three cursor styles already exist here, and several lists have silent caps or no limit.

## Current state: routes

Server paths are under `apps/server/src/modules/`. Every URL has the `/api` prefix.

| GET                                              | Handler                     | Answers today                                             | Must answer                                             |
| ------------------------------------------------ | --------------------------- | --------------------------------------------------------- | ------------------------------------------------------- |
| `/activity`                                      | `features/routes.ts:451`    | `{ events, nextBefore }`, `before`, `kind`, limit max 100 | items, cursor                                           |
| `/routines/:id/runs`                             | `features/routes.ts:443`    | `{ runs, nextBefore }`, `before`                          | items, cursor                                           |
| `/attention`                                     | `features/routes.ts:461`    | `{ items }`, `before`, limit default and max 200          | items, `nextCursor`, max 100                            |
| `/routines`                                      | `features/routes.ts:272`    | `{ routines }`, `state`                                   | items                                                   |
| `/workflows`                                     | `features/routes.ts:501`    | `{ workflows }`                                           | items                                                   |
| `/workflows/:id/runs`                            | `features/routes.ts:533`    | `{ runs }` (20)                                           | items                                                   |
| `/snapshots`                                     | `features/routes.ts:541`    | `{ snapshots }` (100)                                     | items                                                   |
| `/catch-up`                                      | `catch-up/routes.ts:78`     | `{ items }` merged in memory                              | add `nextCursor` (`pageArray`)                          |
| `/discussions`                                   | `discussions/routes.ts:130` | `{ discussions }`, `status` (100)                         | items                                                   |
| `/discussions/:id`                               | `discussions/routes.ts:156` | detail with `turns` inside                                | detail without `turns`                                  |
| `/discussions/:id/turns` (new)                   | none                        | none                                                      | items                                                   |
| `/discussions/:id/steps`                         | `discussions/routes.ts:160` | `{ turns, tasks }`                                        | `items` = turns; tasks move to `/discussions/:id/tasks` |
| `/discussions/:id/messages/:messageId/revisions` | `discussions/routes.ts:209` | `{ revisions }`                                           | items                                                   |

The two timestamp cursors today have no tie-breaker; add `id`. `/routines/unread`, `/attention/summary`, `/catch-up/summary`, `/discussions/running` and `/routines/:id/summary` are aggregates: `EXEMPT`.

## Current state: web readers and cache writers

Paths are under `apps/web/src/`.

- `features/studio/activity.tsx:73,202` (already `useInfiniteQuery`), `features/studio/overview.tsx:45,49,52`
- `features/attention/summary.ts:163,167,175` (badge uses the queue length)
- `features/attention/background-notifications.ts:50`
- `features/routines/routines.tsx:267,576`, `routine-page.tsx:123-135`, `new-routine-page.tsx:23`, `features/chat/bot-routines.tsx:28`
- `features/studio/workflows.tsx:168,541`, `features/studio/snapshots.tsx:36`
- `features/catch-up/catch-up-api.ts`, `catch-up-page.tsx`
- `features/discussions/discussions-api.ts:105,107,112`, and `lib/live-events.ts` (`:27` reads a discussion detail)
- ETag list in `apps/server/src/response-encoding.ts`: add the new discussion paths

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

1. Switch the existing infinite queries to `cursor` first.
2. Badges take totals from `/catch-up/summary`, not from list length.
3. Add `?botId=` to `/routines`; add `GET /routines/summary` for the total and needs-attention counts; routine page reads one routine by id (add `GET /routines/:id`).
4. `fetchAllPages` is allowed for: workflows in the routine form select.

For every route above, finish all of these before the next: server query and route, server tests, web readers and cache writers, web test fakes, `scripts/e2e` readers (`rg -n '<path>' scripts`), and move its key from `LEGACY` (`apps/server/src/modules/list-contract-legacy.ts`) to `LISTS` (`list-contract-routes.ts`). A new GET goes in `LISTS` or `EXEMPT`. Call `expectPage(get, path)` from `apps/server/src/test-support/expect-page.ts` in the route's integration test, with rows seeded.

**Verify after each route**: the guard test and that area's suites pass.

## Test plan

Paging with equal timestamps; the attention badge with more than 100 entries; a room with more than 100 turns; catch-up queue past one page.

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
- Desktop notifications cannot work from the first page.
