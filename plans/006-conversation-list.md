# Plan 006: Page the conversation list

> **Executor instructions**: Follow the steps in order and run each check. On a STOP condition, stop and report; do not improvise. When done, update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git status --short -- apps/server/src/modules/chat apps/web/src` and `git log --oneline 76449dd0..HEAD -- apps/server/src/modules/chat apps/web/src`.
> This plan was read from a working tree with uncommitted work that another session was still editing. Line numbers are approximate: find each symbol by name and compare it with "Current state". If a route's response shape differs from the table, STOP.

## Status

- **Priority**: P1. **Effort**: L. **Risk**: HIGH. **Depends on**: 001. **Category**: tech-debt
- **Planned at**: commit `76449dd0` plus uncommitted changes, 2026-12-05

## Why this matters

The list stops at 200 chats with no way to reach older ones, and many screens treat it as complete.

## Current state: routes

Server paths are under `apps/server/src/modules/`. Every URL has the `/api` prefix.

| GET              | Handler              | Answers today                                                              | Must answer                   |
| ---------------- | -------------------- | -------------------------------------------------------------------------- | ----------------------------- |
| `/conversations` | `chat/routes.ts:995` | `{ conversations }` with `preview`; `botId`, `kind`, `archived`; limit 200 | items; add `?q=` on the title |

`chat.listConversations` (`chat/service.ts`) orders by `pinned`, `favorite`, `updatedAt`, `id`, all descending, and excludes routine, memory-review and saved-test chats. Keep all of that. `withPreviews` runs on the page only.

## Current state: web readers and cache writers

Paths are under `apps/web/src/`.

- `features/chat/chat-client.ts` (`conversations`, near `:600`), `features/chat/chat-queries.ts:18,58`
- `features/chat/sidebar-data.tsx:62-140`: query, `setChats`, update and delete with undo
- `features/chat/chat-page.tsx`: find by id, `setChats` at `:400,516,527,543,553,566,573`
- `features/chat/sidebar.tsx:68,87`, `components/app-sidebar.tsx:244`, `features/chat/sidebar-bots.tsx:345`
- `features/chat/bot-need.tsx:24-50` (need marks computed over all chats; writes the cache)
- `features/chat/thread-tabs.tsx` (archived search), `features/command-palette/app-command-palette.tsx:119`
- `features/dashboard/dashboard-page.tsx:81`, `features/bots/bots-page.tsx:157`
- `features/attention/background-notifications.ts:46` (compares `updatedAt` across the list)
- `features/memory/ask-box.tsx:77`, `features/chat/embedded-chat.tsx:129` (invalidation only)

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

1. First write down, in the commit message or a note, every value the web derives from the whole list (per-bot latest chat, need marks, sidebar order, counts). Each one needs a server field, a server filter or a summary route. If any has none in this plan, STOP and report it.
2. Add `listConversationsPage`; keep `listConversations`.
3. Web cache becomes `InfiniteData<Page<Conversation>>`; move every writer to the `lib/page.ts` helpers.
4. Find by id: when the chat is not in the loaded pages, use `GET /conversations/:id`.
5. Search boxes and the command palette send `q`. Background notifications read the first page only (newest changes).

For every route above, finish all of these before the next: server query and route, server tests, web readers and cache writers, web test fakes, `scripts/e2e` readers (`rg -n '<path>' scripts`), and move its key from `LEGACY` (`apps/server/src/modules/list-contract-legacy.ts`) to `LISTS` (`list-contract-routes.ts`). A new GET goes in `LISTS` or `EXEMPT`. Call `expectPage(get, path)` from `apps/server/src/test-support/expect-page.ts` in the route's integration test, with rows seeded.

**Verify after each route**: the guard test and that area's suites pass.

## Test plan

Server: more than 200 chats can all be reached; pinned and favorite rows come first across page edges; rows with equal `updatedAt` are not lost. Web: open a chat beyond page one by URL; rename, pin and delete with undo. Check in a real browser (Helium).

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
- Per-bot sidebar state cannot be derived from the first page.
