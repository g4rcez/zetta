# 028. Governance and audit

**Goal:** an admin can export tamper-evident evidence of what people, bots and approvals did, and anyone can verify it offline.

## What exists today

- `audit_event` (`packages/db/src/schema/features.ts:1039`): kinds `harness_run`, `tool_call`, `approval`, `setting`, `workspace`, `connection` and more. Written best-effort by `audit()` in `apps/server/src/modules/features/audit.ts:19`. `detail` must match `/^[a-z0-9_:.-]{1,40}$/`.
- Approvals: `config_proposal` and `approval_rule` (`features.ts:714`, `:780`). The decision is logged at `modules/chat/service.ts:8032`.
- `identity_audit` (`schema/identity.ts:109`) has no workspace column.
- The only export is the usage CSV (`modules/usage/routes.ts:59`).
- No hash chain, no signing, no evidence export.

## Implementation

1. **Seals, not a chain on the hot table.** New table `audit_seal` (workspaceId, seq, periodStart, periodEnd, firstEventId, lastEventId, eventCount, prevHash, hash, signature, keyId, createdAt; unique workspaceId + seq). A ticker unit `audit:seal` (`apps/server/src/ticker/units.ts`; `work` condition = unsealed events exist) hashes the canonical JSON of each closed day's events, sorted by id, together with the previous seal's hash.
2. **Signing key.** One Ed25519 key per installation, created on first use. The private half is sealed the way connection secrets are (AES-256-GCM, `schema/connections.ts`). The public half is served at `GET /api/audit/key`. Rotation adds a `keyId`.
3. **Coverage.** Make sure these write audit rows:
   - approval decisions (exists; add `decidedBy` user|auto|rule to the detail);
   - role and membership changes;
   - bot share changes;
   - plugin connect and disconnect;
   - settings changes (exists);
   - identity events (join `identity_audit` for root exports).
4. **Export.** `GET /api/audit/export?from&to&format=json|csv`, admin only (`administers(role)` from `packages/core/src/workspace.ts`). The pack holds events, seals, approval decisions joined with who proposed and who decided, the public key, and a manifest with counts and hashes. CSV cells starting with `=`, `+`, `-` or `@` are escaped. A root can export the installation scope.
5. **Verify.** `zetta audit verify <file>` in `apps/cli` recomputes hashes, checks signatures and the seal chain. The web shows "last sealed", chain status and a Verify control for a downloaded pack.
6. **Retention.** Typed setting `auditRetention` (choice: 1y | 2y | 5y | forever) in `packages/core/src/settings.ts`. Pruning events keeps the seals, so the chain still shows earlier ranges existed. Document that raw events older than the retention can no longer be re-verified.
7. **Web.** A Governance view in Studio next to Activity (`apps/web/src/features/studio/activity.tsx`): date range, scope, Export, Verify, seal status, public key. Range and tab live in the URL.
8. **Docs.** `docs/operations/governance.md`: what is recorded, how to verify, what the export holds. Describe it as audit evidence and make no certification claim.

## Tests

- A seal is deterministic.
- Editing, deleting or reordering an event breaks verification.
- A workspace admin cannot export another workspace (extend `apps/server/src/modules/isolation-matrix.integration.test.ts`).
- A non-admin gets 403.
- CSV injection is escaped.
- CLI verify passes a good pack and fails a tampered one.

## Verify

Run a bot, approve a card, export a pack, edit one JSON field, and confirm `zetta audit verify` fails on it.
