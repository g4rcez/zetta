# Plan 005: Page the task board on the server

> **Executor instructions**: Follow the steps in order and run each check. On a STOP condition, stop and report; do not improvise. When done, update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git status --short -- apps/server/src/modules/tasks apps/web/src/features/tasks apps/web/src/features/dashboard` and `git log --oneline 76449dd0..HEAD -- apps/server/src/modules/tasks apps/web/src/features/tasks apps/web/src/features/dashboard`.
> This plan was read from a working tree with uncommitted work that another session was still editing. Line numbers are approximate: find each symbol by name and compare it with "Current state". If a route's response shape differs from the table, STOP.

## Status

- **Priority**: P1. **Effort**: L. **Risk**: MED. **Depends on**: 001. **Category**: tech-debt
- **Planned at**: commit `76449dd0` plus uncommitted changes, 2026-12-05

## Why this matters

`/api/tasks` returns every task and step ever made; the list only grows. The board filters, groups and counts in the browser, so a page limit needs those jobs on the server.

## Current state: routes

Server paths are under `apps/server/src/modules/`. Every URL has the `/api` prefix.

| GET                    | Handler                          | Answers today                                                                             | Must answer                                                        |
| ---------------------- | -------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `/tasks`               | `tasks/routes.ts:72`             | `{ tasks }`: `tasks.listSummaries` (excerpts, `updatedAt` desc, no limit), steps mixed in | items: top-level summaries with `subtaskCount`, filtered and paged |
| `/tasks/summary` (new) | register **before** `/tasks/:id` | none                                                                                      | counts, see Steps                                                  |

## Current state: web readers and cache writers

Paths are under `apps/web/src/`.

- `features/tasks/tasks-api.ts`: `tasksApi.list`, `tasksQueries.list` (key `["tasks"]`, `select: topLevel`), `TaskSummary`, `toSummary`
- `features/tasks/task-filters.ts`: `applyFilters` and `groupTasks` define the filter meanings the server must repeat
- `features/tasks/tasks-page.tsx` (about lines 82-170): visible tasks, step counts, labels, "shown of total", optimistic `move`, `remove`, `replace`, `add`
- `features/tasks/task-page.tsx` (about line 235): steps come from the board cache with `stepsOf`
- `features/tasks/task-plan.tsx` (about lines 22-65): optimistic writes to the board cache
- `features/tasks/task-steps.ts`: `topLevel`, `stepsOf`, `stepCounts`
- `features/tasks/task-peek.tsx`: "N of M" and previous/next over the visible tasks
- `features/dashboard/dashboard-page.tsx:59`: open task count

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

1. Server query parameters, matching `applyFilters` exactly: `q` (title and description), `botIds` (including `none`, `me`, `bots`), `statuses`, `stage`, `priorities`, `labels` (any of), `thread`, `project` (id or `none`), `updated`, `created` (day, week, month), `sort` (`default` and `updated` = `updatedAt` desc; `created` = `createdAt` desc; `title` ascending), `parentTaskId`. Repeated values are comma separated, except labels, which are repeated parameters. Without `parentTaskId`, list only top-level tasks. The cursor includes the sort, and a cursor from another sort is 400.
2. Each top-level item has `subtaskCount: { done, total }`.
3. `GET /tasks/summary` takes the same filters and returns `{ total, matching, open, byStatus, byOwner, labels }`. `byStatus` and `byOwner` are maps (owner keys as `groupTasks` makes them).
4. Steps: `?parentTaskId=<id>&limit=100` (a task has at most `MAX_SUBTASKS` = 30), ordered by `createdAt`, `id` ascending.
5. Web: one infinite query per visible column (status, or owner when grouped by assignee), keys `["tasks","list",filters,group]`. Steps use `["tasks","steps",id]`. Optimistic writes use `mapItems`, `removeItem`, `prependItem`.
6. Counts, labels and the dashboard's open count come from the summary. The peek counts "N of M" over loaded tasks and shows the summary total as M.
7. Leave `tasks.list` and `listSummaries` for other callers (`rg -n 'listSummaries|tasks\.list' apps/server/src`). Remove only what nothing calls.

For every route above, finish all of these before the next: server query and route, server tests, web readers and cache writers, web test fakes, `scripts/e2e` readers (`rg -n '<path>' scripts`), and move its key from `LEGACY` (`apps/server/src/modules/list-contract-legacy.ts`) to `LISTS` (`list-contract-routes.ts`). A new GET goes in `LISTS` or `EXEMPT`. Call `expectPage(get, path)` from `apps/server/src/test-support/expect-page.ts` in the route's integration test, with rows seeded.

**Verify after each route**: the guard test and that area's suites pass.

## Test plan

Server: each filter against the same cases as the web filter tests; two pages per sort; a person assigned a task still sees it and nobody else's. Web: columns load more; moving a card updates both columns; steps show on the task page; test with more than 100 tasks. Check in a real browser (Helium).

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
- A filter in `task-filters.ts` cannot be expressed in SQL with the same result (report the difference, for example mention text in `q`).
