# Plans

Self-contained task plans, one file each. Implement in this order, one at a time.

| #   | Plan                                                              | Depends on                             |
| --- | ----------------------------------------------------------------- | -------------------------------------- |
| 028 | [Governance and audit](028-governance-and-audit.md)               | none                                   |
| 029 | [Video and design review](029-video-and-design-review.md)         | none (028 seals its audit rows)        |
| 030 | [Client portal](030-client-portal.md)                             | 029                                    |
| 031 | [Phone simulator](031-phone-simulator.md)                         | none                                   |
| 032 | [Budgets and spend caps](032-budgets-and-spend-caps.md)           | none                                   |
| 033 | [Account fallback](033-account-fallback.md)                       | 032 (same files)                       |
| 034 | [Connected apps catalog](034-connected-apps-catalog.md)           | none                                   |
| 035 | [Files and documents](035-files-and-documents.md)                 | 029 (upload route)                     |
| 036 | [Brazilian income tax](036-brazilian-income-tax.md)               | none                                   |
| 037 | [Improvement plan for the repository](037-improve-repo.md)        | none                                   |
| 038 | [Performance and reliability](038-performance-and-reliability.md) | none (C1 and C2 after R7 to R9 of 037) |
| 038 | [MCP sign-in](038-mcp-oauth-sign-in.md)                           | none                                   |

## Rules every plan follows

- UUID v7 only. String enums, never boolean flags, for new columns, props and settings.
- Schema change: `bun run db:generate` in `packages/db`, apply to dev, forward-only (`docs/decisions/migration-policy.md`), no permanent triggers or functions, every new foreign key indexed, workspace tables use `inWorkspace()`.
- Product settings go in the typed `SETTINGS` registry (`packages/core/src/settings.ts`), never env vars.
- Lists return `{items,nextCursor}`, max 100.
- Web: filters and free text in the URL, icon buttons use `ActionHint`, no components defined inside components.
- Every user-facing string in English and pt-BR.
- Before finishing: `bun run verify`, tests under `timeout`, `bunx oxfmt --write <changed files>`, and the hygiene grep from `CLAUDE.md` on the staged paths.
