# Plan 010: Convert memory, learning, skill, app, file, project, agenda and mail lists

> **Executor instructions**: Follow the steps in order and run each check. On a STOP condition, stop and report; do not improvise. When done, update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git status --short -- apps/server/src/modules/{memory,learning,knowledge,search,artifacts,bot-quality,skills,apps,playground,projects,agenda,mail} apps/web/src/features` and `git log --oneline 76449dd0..HEAD -- apps/server/src/modules/{memory,learning,knowledge,search,artifacts,bot-quality,skills,apps,playground,projects,agenda,mail} apps/web/src/features`.
> This plan was read from a working tree with uncommitted work that another session was still editing. Line numbers are approximate: find each symbol by name and compare it with "Current state". If a route's response shape differs from the table, STOP.

## Status

- **Priority**: P2. **Effort**: L. **Risk**: MED. **Depends on**: 001. **Category**: tech-debt
- **Planned at**: commit `76449dd0` plus uncommitted changes, 2026-12-05

## Why this matters

The remaining lists, several with large silent caps (memory 2000, skills 500, lessons 300).

## Current state: routes

Server paths are under `apps/server/src/modules/`. Every URL has the `/api` prefix.

| GET                                  | Handler                        | Answers today                                         | Must answer                                                        |
| ------------------------------------ | ------------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------ |
| `/memory` (and `/wiki`)              | `memory/routes.ts:219`         | `{ pages, shared }`, or with `q` `{ pages, meaning }` | `items` = pages (keep `meaning`); shared moves to `/memory/shared` |
| `/memory-suggestions` (and `/wiki-`) | `memory/routes.ts:326`         | `{ incoming, outgoing }`                              | items, `?direction=`                                               |
| `/lessons`                           | `learning/lesson-routes.ts:54` | `{ lessons }`                                         | items                                                              |
| `/bots/:id/learning`                 | `learning/lesson-routes.ts:86` | `{ bot, runs, runNowAfter }`                          | `items` = runs, other keys stay                                    |
| `/learning/findings`                 | `learning/lesson-routes.ts:98` | `{ findings }`                                        | items                                                              |
| `/learning/usefulness`               | `learning/routes.ts:33`        | totals and `rows`                                     | `rows` becomes `items`                                             |
| `/messages/:id/sources`              | `knowledge/routes.ts:62`       | `{ sources }`                                         | items                                                              |
| `/search`                            | `search/routes.ts`             | `{ hits }`, limit max 50                              | items (ranked: `pageArray`)                                        |
| `/artifacts`                         | `artifacts/routes.ts:84`       | `{ artifacts }`                                       | items (`pinnedAt` is nullable: `coalesce`)                         |
| `/bots/:id/drive`                    | `bot-quality/routes.ts:87`     | `{ bot, limit, prompts }`                             | `prompts` becomes `items`; rename the `limit` key to `promptLimit` |
| `/bots/:id/revisions`                | `bot-quality/routes.ts:135`    | `{ bot, revisions }`                                  | `revisions` becomes `items`                                        |
| `/skills`                            | `skills/routes.ts:143`         | `{ skills }`, filtered and sorted in memory           | items                                                              |
| `/apps`                              | `apps/routes.ts:50`            | `{ apps }`                                            | items                                                              |
| `/apps/:ref/calls`                   | `apps/routes.ts:154`           | `{ calls }`                                           | items                                                              |
| `/playgrounds`                       | `playground/routes.ts:56`      | `{ playgrounds }`                                     | items                                                              |
| `/playgrounds/:id/runs`              | `playground/routes.ts:113`     | `{ runs }`                                            | items                                                              |
| `/projects`                          | `projects/routes.ts:80`        | `{ projects, unfiled }`                               | `items` = projects, `unfiled` stays                                |
| `/projects/candidates`               | `projects/routes.ts:90`        | `{ bots, people, rooms }`                             | items, `?kind=bot\|person\|room`, `?q=`                            |
| `/projects/:id`                      | `projects/routes.ts:110`       | detail with `tasks`, `rooms` inside                   | detail; add `/projects/:id/tasks` and `/rooms`                     |
| `/agenda`                            | `agenda/routes.ts:80`          | `{ items, external }`                                 | add `nextCursor`; `external` stays                                 |
| `/mailboxes`                         | `mail/routes.ts:224`           | `{ mailboxes }`                                       | items                                                              |
| `/mailboxes/:id/conversations`       | `mail/routes.ts:318`           | `{ conversations, nextCursor? }`, pages of 30         | items, `nextCursor` null when done                                 |

`EXEMPT` (single resources, aggregates or graphs): `/memory/:slug`, `/memory-graph`, `/memory/:slug/graph`, `/memory-checks`, `/messages/:id/knowledge` (one message's cited notes and items: it has an `items` key, so the guard must skip it), `/skills/:id/*`, `/skills/market/search` and `/repo` if their shape is a search result object (check and convert if the guard flags them), `/apps/:ref`, `/apps/:ref/ui`, `/apps/:ref/data`, `/bots/:id/stats`, `/activity`, `/learning/progress`.

## Current state: web readers and cache writers

Paths are under `apps/web/src/`.

- `features/memory/memory-api.ts:288,294,316`; also `features/memory/use-memory-index.ts` (merges, filters and sorts in the browser) and `features/chat/composer.tsx`
- `features/learning/learning-api.ts:154,159,166,181`; `lessons-section.tsx` (groups with counts), `lessons-page.tsx` (tab count, bulk select)
- `features/chat/chat-client.ts` (sources, near `:745`), `features/search/search-api.ts:27`
- `features/artifacts/artifacts-api.ts:56`, `artifacts-page.tsx` (`groupVersions`, cache writes)
- `features/bot-quality/bot-quality-api.ts:153,158`
- `features/skills/skills-api.ts:185`, `my-skills.tsx` (count, select all), `features/chat/bot-skills.tsx`
- `features/apps/apps-api.ts:140,158`, `features/playground/playground-api.ts:105`
- `features/projects/projects-api.ts:138,140`, `features/agenda/agenda-api.ts` (range read)
- `features/mail/mail-api.ts:139` and `mailQueries.conversations` (about `:143-153`), `mail-inbox-page.tsx`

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

1. One module per commit.
2. Move browser-side filtering, grouping and counting to server parameters and a summary route (lessons by status, memory index filters, artifact version groups). Page artifact groups, not rows.
3. "Select all" selects loaded rows and says how many, or sends the filter to a bulk route that already accepts it; never pretend it selected everything.
4. `fetchAllPages` is allowed for: the agenda calendar (one date range), mailboxes (a switcher).
5. Mail: keep the driver's page size of 30 as the effective maximum unless every driver in `mail/drivers/` accepts a limit.

For every route above, finish all of these before the next: server query and route, server tests, web readers and cache writers, web test fakes, `scripts/e2e` readers (`rg -n '<path>' scripts`), and move its key from `LEGACY` (`apps/server/src/modules/list-contract-legacy.ts`) to `LISTS` (`list-contract-routes.ts`). A new GET goes in `LISTS` or `EXEMPT`. Call `expectPage(get, path)` from `apps/server/src/test-support/expect-page.ts` in the route's integration test, with rows seeded.

**Verify after each route**: the guard test and that area's suites pass.

## Test plan

Per list: two pages and `limit=101`. For memory: `/wiki` aliases answer the same. For artifacts: versions of one file stay together across pages.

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
- A screen's grouping cannot be done on the server without changing what the person sees.

## Maintenance notes

This plan is large. If it is too big for one run, split by module and add rows to `plans/README.md`.
