# Plan 004: Move small configuration lists to the contract

> **Executor instructions**: Follow the steps in order and run each check. On a STOP condition, stop and report; do not improvise. When done, update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git status --short -- apps/server/src/modules/{chat,features,discussions,playground,output-styles,skills,bot-import,apps} apps/web/src` and `git log --oneline 76449dd0..HEAD -- apps/server/src/modules/{chat,features,discussions,playground,output-styles,skills,bot-import,apps} apps/web/src`.
> This plan was read from a working tree with uncommitted work that another session was still editing. Line numbers are approximate: find each symbol by name and compare it with "Current state". If a route's response shape differs from the table, STOP.

## Status

- **Priority**: P2. **Effort**: M. **Risk**: LOW. **Depends on**: 001. **Category**: tech-debt
- **Planned at**: commit `76449dd0` plus uncommitted changes, 2026-12-05

## Why this matters

These lists are small today, but one rule for every list lets the guard test enforce it.

## Current state: routes

Server paths are under `apps/server/src/modules/`. Every URL has the `/api` prefix.

| GET                                  | Handler                      | Answers today                        | Must answer                               |
| ------------------------------------ | ---------------------------- | ------------------------------------ | ----------------------------------------- |
| `/harnesses`                         | `chat/routes.ts:884`         | `{ harnesses }`                      | items                                     |
| `/folders`                           | `chat/routes.ts:888`         | `{ folders }`                        | items                                     |
| `/workspaces` (old alias of folders) | `chat/routes.ts:912`         | `{ workspaces }`                     | items                                     |
| `/bots/:id/approval-rules`           | `chat/routes.ts:842`         | `{ rules }`                          | items                                     |
| `/bots/:id/skills`                   | `chat/routes.ts:852`         | `{ skills }`                         | items, `?q=`                              |
| `/files`                             | `chat/routes.ts:711`         | `{ entries }`, first 200 of a folder | items (`pageArray` on names sorted first) |
| `/bots/:id/hooks`                    | `features/routes.ts:241`     | `{ hooks }`                          | items                                     |
| `/routines/:id/triggers`             | `features/routes.ts:331`     | `{ triggers }`                       | items                                     |
| `/bots/:id/peers`                    | `discussions/routes.ts:281`  | `{ peers }` (max 20)                 | items                                     |
| `/playgrounds/languages`             | `playground/routes.ts:52`    | `{ languages }`                      | items                                     |
| `/output-styles`                     | `output-styles/routes.ts:95` | `{ builtins, styles }`               | `{ builtins, items, nextCursor }`         |
| `/skills/updates`                    | `skills/routes.ts:258`       | `{ updates }`                        | items                                     |
| `/skills/market/suggestions`         | `skills/routes.ts:331`       | `{ suggestions }`                    | items                                     |
| `/bot-import/grok`                   | `bot-import/routes.ts:80`    | `{ bots }` (external)                | items                                     |
| `/apps/tools`                        | `apps/routes.ts:54`          | `{ tools }`                          | items                                     |
| `/apps/:ref/bots`                    | `apps/routes.ts:158`         | `{ botIds }`                         | `items: string[]`                         |
| `/bots/:id/apps`                     | `apps/routes.ts:174`         | `{ appIds }`                         | `items: string[]`                         |

## Current state: web readers and cache writers

Paths are under `apps/web/src/`.

- `features/studio/studio-queries.ts:159`
- `features/chat/chat-client.ts:574` (also `features/chat/composer.tsx`, the `/` picker), `:659`, `:698`, `:702`
- `features/chat/bot-hooks.tsx` (writes `["bots",id,"hooks"]`; reorder rewrites every position)
- `features/discussions/discussions-api.ts:183`; `features/discussions/bot-peers-section.tsx` (saves the whole set)
- `features/routines/routine-triggers.tsx`
- `features/playground/playground-api.ts:81`
- `features/output-styles/output-styles-api.ts:65`
- `features/skills/skills-api.ts:197,251`
- `features/bots/grok-api.ts:86`
- `features/apps/apps-api.ts:143,174` and the app-bot reader near it
- The `/files` picker (`rg -n 'api/files' features`)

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

1. Convert in table order. `/folders` and `/workspaces` share one handler function.
2. `fetchAllPages` is allowed for: peers and app-bot ids (saved as whole sets, so unseen rows would be deleted), hooks (reorder), folders (the sidebar tree), harnesses and languages (static registries), output styles (a select).
3. Everything else shows the first page with "load more".

For every route above, finish all of these before the next: server query and route, server tests, web readers and cache writers, web test fakes, `scripts/e2e` readers (`rg -n '<path>' scripts`), and move its key from `LEGACY` (`apps/server/src/modules/list-contract-legacy.ts`) to `LISTS` (`list-contract-routes.ts`). A new GET goes in `LISTS` or `EXEMPT`. Call `expectPage(get, path)` from `apps/server/src/test-support/expect-page.ts` in the route's integration test, with rows seeded.

**Verify after each route**: the guard test and that area's suites pass.

## Test plan

For every set saved as a whole (peers, hooks, app-bot ids): with `limit=1` pages, load all, save, and assert nothing was removed.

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
- A client saves a list as a whole set and you cannot load all of it first.
