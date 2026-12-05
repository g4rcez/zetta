# Plan 003: Paginate plugin, connection, computer, device and phone lists

> **Executor instructions**: Follow the steps in order and run each check. On a STOP condition, stop and report; do not improvise. When done, update this plan's row in `plans/README.md`.
>
> **Drift check (run first)**: `git status --short -- apps/server/src/modules/{integrations,connections,inbound,computer,devices,phone} apps/web/src` and `git log --oneline 76449dd0..HEAD -- apps/server/src/modules/{integrations,connections,inbound,computer,devices,phone} apps/web/src`.
> This plan was read from a working tree with uncommitted work that another session was still editing. Line numbers are approximate: find each symbol by name and compare it with "Current state". If a route's response shape differs from the table, STOP.

## Status

- **Priority**: P2. **Effort**: L. **Risk**: MED. **Depends on**: 001. **Category**: tech-debt
- **Planned at**: commit `76449dd0` plus uncommitted changes, 2026-12-05

## Why this matters

Integration and machine lists use many shapes. Phone opt-outs have no limit at all.

## Current state: routes

Server paths are under `apps/server/src/modules/`. Every URL has the `/api` prefix.

| GET                                      | Handler                      | Answers today                                      | Must answer                                      |
| ---------------------------------------- | ---------------------------- | -------------------------------------------------- | ------------------------------------------------ |
| `/mcp/servers`                           | `integrations/routes.ts:129` | `{ servers }`                                      | items                                            |
| `/mcp/servers/:id/tools`                 | `integrations/routes.ts:158` | `{ tools }` (remote call)                          | items (`pageArray`)                              |
| `/bots/:id/integrations`                 | `integrations/routes.ts:162` | `{ servers }`                                      | items                                            |
| `/bots/:id/integrations/:serverId/tools` | `integrations/routes.ts:172` | `toolAccess`: `{ tools, toolsMode, allowedTools }` | `{ items, nextCursor, toolsMode, allowedTools }` |
| `/plugins/catalog`                       | `integrations/routes.ts:204` | `{ plugins }` (registry)                           | items, each with `installed`                     |
| `/plugins`                               | `integrations/routes.ts:208` | `{ plugins }`                                      | items                                            |
| `/bots/:id/plugins`                      | `integrations/routes.ts:321` | `{ plugins: ids, configs }`                        | `items` = configs; the web derives the ids       |
| `/sources`                               | `integrations/routes.ts:357` | `{ sources }`                                      | items                                            |
| `/connections`                           | `connections/routes.ts:124`  | `{ configured, providers, connections }`           | `{ configured, providers, items, nextCursor }`   |
| `/bots/:id/connections`                  | `connections/routes.ts:336`  | `{ requirements }`                                 | items                                            |
| `/inbound/routes`                        | `inbound/routes.ts:61`       | `{ routes }`                                       | items                                            |
| `/bots/:id/inbound`                      | `inbound/routes.ts:69`       | `{ available }`                                    | items                                            |
| `/computer/sessions`                     | `computer/routes.ts:174`     | `{ sessions }` (memory)                            | items (`pageArray`)                              |
| `/computer/vms`                          | `computer/routes.ts:230`     | `{ vms }`                                          | items                                            |
| `/computer/profiles`                     | `computer/routes.ts:384`     | `{ profiles }`                                     | items                                            |
| `/computer/machines`                     | `computer/routes.ts:412`     | `{ machines }`                                     | items                                            |
| `/devices`                               | `devices/routes.ts:90`       | `{ devices }`                                      | items                                            |
| `/phone/calls/live`                      | `phone/routes.ts:120`        | `{ calls }`                                        | items                                            |
| `/phone/numbers`                         | `phone/routes.ts:132`        | `{ numbers }`, requested first                     | items (`pageArray` keeps that order)             |
| `/phone/bots`                            | `phone/routes.ts:174`        | `{ bots }`                                         | items, `?q=`                                     |
| `/phone/optouts`                         | `phone/routes.ts:189`        | `{ optouts }`, no limit                            | items (keyset)                                   |

`/plugins/bindings` (`integrations/routes.ts:329`) answers a map keyed by bot id, and `/computer/capabilities`, `/phone/offer`, `/bots/:id/phone` are status objects: `EXEMPT`.

## Current state: web readers and cache writers

Paths are under `apps/web/src/`.

- `features/plugins/plugins-api.ts:88,89,119,124` and the cache write near `:182` (`["plugins","bots",id]`)
- `features/plugins/plugin-page.tsx` (one query per bot), `features/agenda/agenda-sync.tsx`, `features/agenda/agenda-empty.tsx`
- `features/inbound/inbound-api.ts:28`
- `features/chat/chat-client.ts:759` (connections, two query factories share the key) and `:761`
- `features/studio/sources.tsx:71` (`useList`)
- `features/studio/studio-queries.ts:103,109,114,122,128`
- `features/computer/computer-activity.tsx:39`, `features/computer/desktop-button.tsx:28` (finds a VM by name or id)
- Cache writes: `features/studio/vm-viewer.tsx` (`["computer","vms"]`), `features/studio/computer.tsx` (`["computer","sessions"]`)
- `features/phone/phone-api.ts:93,96,107,108`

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

1. `/connections`: use the existing `listOwned` in `connections/store.ts` (it already returns `{ items, nextCursor }`). Move the `MANAGED` provider filter into the query, or pages come back short.
2. Add `installed` to catalog items so the page no longer joins two whole lists.
3. Convert the rest in table order.
4. `fetchAllPages` is allowed for: the tool allow list of one server (saved as a whole set), the plugin catalog and installed plugins (grouped on one page, a static registry), and VMs and computer sessions (matched by name, a few per person).

For every route above, finish all of these before the next: server query and route, server tests, web readers and cache writers, web test fakes, `scripts/e2e` readers (`rg -n '<path>' scripts`), and move its key from `LEGACY` (`apps/server/src/modules/list-contract-legacy.ts`) to `LISTS` (`list-contract-routes.ts`). A new GET goes in `LISTS` or `EXEMPT`. Call `expectPage(get, path)` from `apps/server/src/test-support/expect-page.ts` in the route's integration test, with rows seeded.

**Verify after each route**: the guard test and that area's suites pass.

## Test plan

Per route: two pages and `limit=101`. For connections: managed providers never appear and pages stay full. For `toolAccess`: saving after loading all pages keeps every allowed tool.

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
- Saving a tool allow list could drop tools that were not loaded.
