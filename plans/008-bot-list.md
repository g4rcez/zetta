# Plan 008: Page the bot list and its consumers

> **Executor instructions**: Follow the steps in order and run each check. On a STOP condition, stop and report; do not improvise. When done, update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git status --short -- apps/server/src/modules/chat apps/web/src` and `git log --oneline 76449dd0..HEAD -- apps/server/src/modules/chat apps/web/src`.
> This plan was read from a working tree with uncommitted work that another session was still editing. Line numbers are approximate: find each symbol by name and compare it with "Current state". If a route's response shape differs from the table, STOP.

## Status

- **Priority**: P1. **Effort**: L. **Risk**: HIGH. **Depends on**: 001, 006, 007. **Category**: tech-debt
- **Planned at**: commit `76449dd0` plus uncommitted changes, 2026-12-05

## Why this matters

About 60 files read the bot list and assume it is complete, so a page limit needs search, by-id reads and server counts.

## Current state: routes

Server paths are under `apps/server/src/modules/`. Every URL has the `/api` prefix.

| GET               | Handler              | Answers today                                                                     | Must answer                                 |
| ----------------- | -------------------- | --------------------------------------------------------------------------------- | ------------------------------------------- |
| `/bots`           | `chat/routes.ts:726` | `{ bots }`; creates the chief when missing; each row through `editable(actor, b)` | items, `?q=` on name; keep both behaviors   |
| `/bots/:id` (new) | none exists          | none                                                                              | `{ bot }`, same access and `editable` rules |
| `/bots/status`    | `chat/routes.ts:738` | `{ statuses }`                                                                    | items; `?ids=` (max 100)                    |

`chat.listBots` (`chat/service.ts`) orders by creation time ascending (confirm).

## Current state: web readers and cache writers

Paths are under `apps/web/src/`.

Run `rg -n 'chatQueries\.(bots|botStatuses)\(|chatClient\.(bots|botStatuses)\(|useSidebarData\(\)|setBots\(' apps/web/src -g '!*.test.*'` and handle every result. Known groups:

- Source: `features/chat/chat-client.ts:571,578`, `features/chat/chat-queries.ts:11,14`, `features/chat/sidebar-data.tsx:61-80`, `features/bots/status.ts:21`
- Cache writers: `features/bots/bot-onboarding.tsx:263,296,340`, `features/bots/bots-page.tsx:28`, `features/chat/bot-settings.tsx:473,866`, `features/chat/sidebar-bots.tsx:363`
- Find by id after a write: `bot-onboarding.tsx:293`, `features/bot-quality/sections.tsx:200`, `features/onboarding/install-onboarding.tsx:282`
- Sidebar and ordering: `components/app-sidebar.tsx:100,244`, `features/chat/sidebar.tsx:68`, `sidebar-bots.tsx`, `sidebar-pin-actions.ts:12`
- Pickers, mentions and name lookups: tasks, projects, memory, routines, skills, plugins, mail, org, teams, studio, discussions, artifacts, catch-up, command palette
- Totals: `features/bots/bots-page.tsx`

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

1. Server: add `listBotsPage`, `GET /bots/:id` and `?ids=` on statuses. Add `counts` for the bots page through `GET /bots/summary` (register before `/bots/:id`).
2. Web: `useBots()` (loaded pages), `useBot(id)` (cache, else by-id read), `useBotSearch(q)` in one new module under `features/chat/`.
3. Classify every consumer as list (scroll), picker (search), lookup (`useBot`) or count (summary), then convert group by group. Mention popups search the server.
4. Find the chief with `?kind=chief` instead of scanning.
5. Pinned sidebar bots are read by id.
6. No `fetchAllPages` in this plan except `teams-canvas.tsx` (whole graph).

For every route above, finish all of these before the next: server query and route, server tests, web readers and cache writers, web test fakes, `scripts/e2e` readers (`rg -n '<path>' scripts`), and move its key from `LEGACY` (`apps/server/src/modules/list-contract-legacy.ts`) to `LISTS` (`list-contract-routes.ts`). A new GET goes in `LISTS` or `EXEMPT`. Call `expectPage(get, path)` from `apps/server/src/test-support/expect-page.ts` in the route's integration test, with rows seeded.

**Verify after each route**: the guard test and that area's suites pass.

## Test plan

Server: two pages, `q`, by-id access rules (another user's private bot is 404), status `ids` above 100 is 400. Web: with 150 seeded bots, find number 150 in a picker and by `@`, open it by URL, delete one from page two. Check in a real browser (Helium).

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
- The sidebar order depends on data from all bots and cannot be sorted on the server.
