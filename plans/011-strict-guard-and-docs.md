# Plan 011: Make the list contract strict and document it

> **Executor instructions**: Follow the steps in order. On a STOP condition, stop and report. Update the row in `plans/README.md` when done.

## Status

- **Priority**: P2. **Effort**: S. **Risk**: LOW. **Depends on**: 002-010. **Category**: tech-debt
- **Planned at**: commit `76449dd0`, 2026-12-05

## Why this matters

Without a strict guard, the next new route can ignore the contract.

## Scope

`apps/server/src/modules/list-contract.test.ts`, `list-contract-legacy.ts`, `TECH.md`, `scripts/e2e/*`.

## Steps

1. Confirm `LEGACY` is empty. If not, STOP and list what is left. Delete the file and its use in the test; keep `LISTS` and `EXEMPT`.
2. Check that every key in `LISTS` has an `expectPage` call in a test (`rg -n 'expectPage' apps/server/src`). Add the missing ones.
3. Search for list routes added after 2026-12-05: `rg -nU '\.get\(\s*"/' apps/server/src/modules -g '!*.test.ts'`.
4. Add a "List endpoints" section to `TECH.md`: the shape, `cursor` and `limit`, default 50 and maximum 100, the keyset rules, `listPage` beside `list`, and the web helpers.
5. Sweep `scripts/e2e` for old keys (`rg -n '\.(bots|conversations|messages|tasks|routines|discussions|members|workspaces)\b' scripts/e2e`). Run e2e scripts only with the operator's approval: some start real sign-ins.

**Verify**: `cd apps/server && timeout 300 bun test src/modules/list-contract.test.ts` passes, and `timeout 600 bash scripts/verify.sh` exits 0.

## Done criteria

- [ ] `list-contract-legacy.ts` is gone
- [ ] The guard passes
- [ ] `TECH.md` documents the contract
- [ ] `plans/README.md` updated

## STOP conditions

- Any list route still answers an old shape.
