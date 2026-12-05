# Plan 007: Cursor pagination for messages and chat sub-lists

> **Executor instructions**: Follow the steps in order and run each check. On a STOP condition, stop and report; do not improvise. When done, update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git status --short -- apps/server/src/modules/{chat,features} apps/web/src/features` and `git log --oneline 76449dd0..HEAD -- apps/server/src/modules/{chat,features} apps/web/src/features`.
> This plan was read from a working tree with uncommitted work that another session was still editing. Line numbers are approximate: find each symbol by name and compare it with "Current state". If a route's response shape differs from the table, STOP.

## Status

- **Priority**: P1. **Effort**: L. **Risk**: HIGH. **Depends on**: 001. **Category**: tech-debt
- **Planned at**: commit `76449dd0` plus uncommitted changes, 2026-12-05

## Why this matters

The chat loads up to 200 messages with no way to see older ones, and the route allows 500.

## Current state: routes

Server paths are under `apps/server/src/modules/`. Every URL has the `/api` prefix.

| GET                                                | Handler                  | Answers today                                                    | Must answer                                                  |
| -------------------------------------------------- | ------------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------ |
| `/conversations/:id/messages`                      | `chat/routes.ts:1039`    | `{ messages }`, `before`, `around`, `limit` max 500, default 200 | items oldest first; `nextCursor` = older page; `around` kept |
| `/conversations/:id/messages/:messageId/revisions` | `chat/routes.ts:1064`    | `{ revisions }`                                                  | items                                                        |
| `/conversations/:id/pins`                          | `chat/routes.ts:1096`    | `{ pins }` (max `MAX_PINS` = 50)                                 | items                                                        |
| `/conversations/:id/loops`                         | `chat/routes.ts:677`     | `{ loops }`                                                      | items                                                        |
| `/conversations/:id/delegations`                   | `features/routes.ts:537` | `{ delegations }`                                                | items                                                        |
| `/proposals`                                       | `chat/routes.ts:808`     | `{ proposals }`, filters `botId`, `chatId`, `roomId`, `newChat`  | items                                                        |

`chat.listMessages` (`chat/service.ts`, near `:7712`) takes `{ beforeSeq, limit, messageId, aroundMessageId }`, orders by `seq`, and puts `hasMore` on each row. `/conversations/:id/turn` is a status object: `EXEMPT`.

## Current state: web readers and cache writers

Paths are under `apps/web/src/`.

- `features/chat/chat-client.ts:619` (messages; `messagesAround` near it), `:733-739` (pins GET, POST, DELETE), `:800` (loops), `:632` revisions, `:676` proposals
- `features/chat/chat-queries.ts:25`
- Message readers: `features/chat/chat-page.tsx:245,259`, `features/chat/embedded-chat.tsx:112`, `features/discussions/discussions-page.tsx:524`, `features/tasks/task-page.tsx:255`, `features/memory/ask-box.tsx:57` (takes the last one), `features/attention/background-notifications.ts:66`, `features/chat/use-quoted-page.ts:46`
- Message cache writers: `features/chat/use-edit-message.ts:38`, `use-poll-actions.ts:21`, `use-reactions.ts:12`
- Pins: `features/chat/use-pins.ts`; loops: `features/chat/loop-banner.tsx`
- Proposals: `features/chat/chat-page.tsx`, `embedded-chat.tsx`, `discussions-page.tsx`
- No web code reads the per-row `hasMore` (checked with `rg`); check again.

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

1. Add `listMessagesPage` over `listMessages`: cursor encodes the oldest `seq` of the page. The route strips `hasMore`. Keep `listMessages` for other callers.
2. `before` is replaced by `cursor`. Update the quote jump (`around`) in the web at the same time.
3. Web: messages become an infinite query where the "next" page is older; join pages oldest first. Add "load older" at the top and keep the scroll position when rows are added above.
4. Cache writers edit rows in every loaded page.
5. Pins POST and DELETE also answer the page shape.
6. `fetchAllPages` is allowed for pins (max 50) and pending proposals (every pending card must show).

For every route above, finish all of these before the next: server query and route, server tests, web readers and cache writers, web test fakes, `scripts/e2e` readers (`rg -n '<path>' scripts`), and move its key from `LEGACY` (`apps/server/src/modules/list-contract-legacy.ts`) to `LISTS` (`list-contract-routes.ts`). A new GET goes in `LISTS` or `EXEMPT`. Call `expectPage(get, path)` from `apps/server/src/test-support/expect-page.ts` in the route's integration test, with rows seeded.

**Verify after each route**: the guard test and that area's suites pass.

## Test plan

Server: walk a 250-message chat with no gap or repeat; `around` an old message; `limit=101` is 400. Web: load older keeps position; edit, react and poll on a message from page two; live updates while two pages are loaded. Check in a real browser (Helium).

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
- Refetching all loaded pages on each live event makes the chat visibly slow: report it with timings before choosing another design.

## Maintenance notes

Do not run this plan at the same time as 008: both change `chat-page.tsx`.
