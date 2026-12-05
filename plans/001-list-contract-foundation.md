# Plan 001: Add the shared cursor-pagination contract, helpers and guard test

> **Executor instructions**: Follow the steps in order and run each check. On a STOP condition, stop and report. When done, update the status row in `plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 76449dd0..HEAD -- apps/server/src/modules apps/web/src/lib apps/web/src/features/shared apps/web/src/features/mail packages/core/src`
> Many files were uncommitted when this plan was written. Compare each excerpt below with the live code; on a mismatch, STOP.

## Done, with these differences from the text below

- The guard is a static test, `src/modules/list-contract.test.ts`: it reads every `.get("/…")` in the route files and needs each in `LISTS`, `EXEMPT` (`list-contract-routes.ts`) or `LEGACY` (`list-contract-legacy.ts`). It does not boot the app.
- The shape, `limit=101` and walk checks are `expectPage` in `src/test-support/expect-page.ts`, called by each route's integration test.
- `afterKey` and `tsKey` became one `keyset()` in `pagination.ts`.

## Status

- **Priority**: P1. **Effort**: M. **Risk**: LOW. **Depends on**: none. **Category**: tech-debt
- **Planned at**: commit `76449dd0`, 2026-12-05

## Why this matters

About 110 GET routes return lists, most with no usable pagination, each under its own key, with three different cursor styles. This plan adds one contract and the tools later plans use. It changes no route.

## Current state

- `apps/server/src/modules/http-response.ts`: shared responses. `createGuardedRoute` passes `query: Record<string, string | undefined>` to the handler and sends thrown errors to `mapError`. The file has no imports on purpose.
- Route files turn `z.ZodError` into 400 `INVALID_REQUEST` (see `modules/tasks/routes.ts`, `mapError`).
- `apps/server/src/modules/connections/store.ts`, `listOwned`: the pattern to copy.

```ts
.orderBy(asc(connection.id))
.limit(parsed.limit + 1);
const items = rows.slice(0, parsed.limit).map(metadata);
const last = items.at(-1);
return { items, nextCursor: rows.length > parsed.limit && last ? keys.cursor(owner, last.id) : null };
```

- `apps/web/src/features/chat/chat-client.ts`: `export async function call<T>(path, method = "GET", body?)` is the fetch helper.
- `apps/web/src/features/shared/ui.tsx`: `useList<T>(path, key, onError)`. Leave it unchanged in this plan.
- `apps/web/src/features/mail/mail-inbox-page.tsx`: `useNearEnd` and `EndOfList` (about lines 335-385) are the only "load more" UI. Read them fully before moving them.
- `packages/core` exports `./*` from `./src/*.ts`; the web imports `@zetta/core/<name>`.
- Web text goes through i18n (`@/i18n`, `src/i18n/locales/{en,pt-BR}/shell.ts`). A function returning JSX is a top-level PascalCase component.

## Scope

**In scope**

- `packages/core/src/page.ts` (create)
- `apps/server/src/modules/pagination.ts`, `pagination.test.ts`, `pagination.integration.test.ts` (create)
- `apps/server/src/modules/list-contract.integration.test.ts`, `list-contract-legacy.ts` (create)
- `apps/web/src/lib/page.ts`, `page.test.ts` (create)
- `apps/web/src/components/load-more.tsx` (create)
- `apps/web/src/features/mail/mail-inbox-page.tsx` and the `shell`/`mail` locale files

**Out of scope**: every route and store; `useList`; MCP and chief tools.

## Steps

### 1. Shared type: `packages/core/src/page.ts`

```ts
export type Page<T> = { items: T[]; nextCursor: string | null };
export const PAGE_LIMIT_DEFAULT = 50;
export const PAGE_LIMIT_MAX = 100;
```

**Verify**: `cd packages/core && timeout 300 bunx tsc --noEmit` exits 0.

### 2. Server helper: `apps/server/src/modules/pagination.ts`

Imports allowed: `zod`, `drizzle-orm`, `@zetta/core/page`. Export:

- `pageQuery`: zod object `{ cursor: z.string().max(1024).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }`.
- `encodeCursor(values: (string | number | boolean)[])`: base64url of `{ v: 1, k: values }`.
- `decodeCursor(raw, schema)`: throws a `ZodError` for bad base64, bad JSON, wrong version or wrong shape.
- `tsKey(column)`: ``sql<string>`${column}::text` ``. Cursors keep timestamps as text because a JS `Date` drops microseconds and skips rows at page edges.
- `afterKey(columns, values, direction)`: row comparison, `(a, b) < (x, y)` for `desc`, `>` for `asc`; returns `undefined` when there are no values. Timestamp values need a `::timestamptz` cast.
- `toPage(rows, limit, keyOf)`: rows were queried with `limit + 1`.
- `pageArray(all, { cursor, limit })`: offset cursor, for in-memory lists.

Rules to write in the doc comment: the ORDER BY ends with `id`; all key columns sort in one direction; key columns are NOT NULL or wrapped in `coalesce` in both ORDER BY and comparison.

**Verify**: `pagination.test.ts` covers round-trip, bad cursor, `limit` 0 and 101 rejected, default 50, `toPage` and `pageArray` at the boundaries. `cd apps/server && timeout 300 bun test src/modules/pagination.test.ts` passes.

### 3. Database proof: `pagination.integration.test.ts`

Follow the setup of `modules/tasks/tasks.integration.test.ts`. Insert 3 tasks whose `updated_at` differ only in microseconds, plus 2 with an identical value. Walk with `limit: 1`: every id appears once.

**Verify**: `cd apps/server && ZETTA_TEST_DB=embedded timeout 900 bun test --timeout 30000 src/modules/pagination.integration.test.ts` passes.

### 4. Guard test

Read `apps/server/src/test-support/fixtures.ts` and `modules/isolation-matrix.integration.test.ts` first, and reuse their app boot and sign-in. Walk the app's registered `GET /api/*` routes.

For each JSON 200 answer, fail when a top-level value is an array under a key other than `items`, or when `items` exists without `nextCursor`. For converted routes, also expect 400 for `?limit=101`.

`list-contract-legacy.ts` exports two lists, each entry with a reason: `LEGACY` (not converted yet) and `EXEMPT` (not a list; see `plans/README.md`). Fail when a `LEGACY` entry already complies, so the list can only shrink. Print the routes that could not be called, so gaps are visible.

**Verify**: the test passes with every current list route in `LEGACY`.

### 5. Web helper: `apps/web/src/lib/page.ts`

`callPage<T>(path, params)` (skips empty params), `pageInfiniteOptions(queryKey, path, params)` with `getNextPageParam: (p) => p.nextCursor ?? undefined`, `flatItems(data)`, `mapItems`, `removeItem`, `prependItem` for `InfiniteData<Page<T>>` (all accept `undefined`), and `fetchAllPages(path, params)` with a doc comment: only where a plan names the screen.

**Verify**: `cd apps/web && timeout 300 bun test --timeout 30000 ./src/lib/page.test.ts` passes.

### 6. Shared "load more": `apps/web/src/components/load-more.tsx`

Move `useNearEnd` and `EndOfList` from the mail page without changing behavior, with props generic enough for any list. Generic words move to the `shell` namespace in `en` and `pt-BR` (`pt-BR` plurals need `_many`).

**Verify**: `cd apps/web && timeout 300 bun test --timeout 30000 ./src/features/mail ./src/i18n` passes.

## Done criteria

- [ ] `timeout 600 bunx oxlint` exits 0
- [ ] `NODE_OPTIONS=--max-old-space-size=8192 timeout 900 bunx tsc --noEmit` exits 0 in `apps/server` and `apps/web`
- [ ] The new tests pass
- [ ] `timeout 600 bun test --timeout 30000 tools scripts` passes
- [ ] `git status` shows only in-scope files; format only those with `oxfmt` (never `bun run check`, never prettier)
- [ ] `plans/README.md` updated

## STOP conditions

- The app's routes cannot be listed at runtime: report, do not hand-write a route list.
- `app.test.ts` fails because `pagination.ts` pulls in secrets.
- Moving the mail "load more" changes a mail test's expectations.

## Git workflow

Commit on the current branch (do not create or switch branches unless the operator did), for example `feat(api): add the cursor pagination contract`. Do not push.

## Maintenance notes

Later plans delete their `LEGACY` entries. Plan 011 deletes `LEGACY` entirely and keeps `EXEMPT`.
