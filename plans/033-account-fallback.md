# 033. Account fallback

**Goal:** when a bot's account hits its limit, the next account in an ordered list takes over, and the person is told.

**Order:** implement after plan 032 (both touch `harness.ts` and `chat/fallback.ts`).

## What exists today

- Each run gets exactly one account from `forRun()` (`apps/server/src/modules/engine-accounts/service.ts:960`): `bot_engine.accountId`, then a model fit, then the default, then the workspace account. `payerOf` (line 312) decides who pays.
- Limits are detected by `QUOTA_PATTERN` (`modules/chat/harness.ts:943`) and by `parseLimitNotice` and `limitFromEvent` (`modules/chat/limit-notice.ts`), which read the reset time.
- Nothing marks an account as exhausted. `accountRefused` fires only for `auth_required`.
- `chat/fallback.ts` switches engine and model once, only before reply text. `chat/retry.ts` retries `quota` after 15 min, 30 min, then 60 min, up to 24 h.

## Implementation

1. **Schema.**
   - `bot_engine_fallback`: botId, userId, accountId, position; unique botId + userId + position.
   - `engine_account_cooldown`: accountId (primary key), untilAt, reason enum `quota|rate_limit|auth`, windowKind, createdAt. It is read by time (`untilAt > now`), so it clears itself.
2. **Mark exhausted.** On a `quota` failure (`harness.ts` about line 1893) record a cooldown with the parsed reset time, or 30 minutes when none is given.
3. **Resolve.** `forRun()` builds the candidate list: the result of `accountOf`, then the ordered fallbacks, skipping cooling accounts. If all are cooling, throw the existing `quota` error carrying the earliest reset time.
4. **Retry on another account.** In `chat/fallback.ts` add an account step before the engine step. If the run failed with `quota` before any reply text went out, run once on the next account, and only then try the engine fallback. After text has gone out, do not switch mid-reply; the cooldown makes the next run use the next account.
5. **Security rule.** A fallback list may hold only accounts the payer may use: the payer's own accounts and workspace accounts (`docs/decisions/bot-account-use.md`). Never another person's account. Validate on save and again at run time.
6. **Session caveat, to confirm first.** CLI sessions live in a per-account folder (`docs/decisions/engine-accounts.md`), so switching account starts a new CLI session. Check how the conversation context is rebuilt in that case. If it is lost, add a summary step or limit switching to the start of a run.
7. **Web.** In the bot's engine settings, a sortable "Backup accounts" list (reuse the engine picker), with a cooling badge showing the reset time. The AI limits page shows cooling accounts. A chat receipt says "Switched to <label>: <account> hit its limit", with no secrets. `audit_event.accountId` already records which account ran.
8. **Docs.** `docs/decisions/engine-accounts.md` and the user guide.

## Tests

- Ordering and skipping of cooling accounts.
- Cooldown expiry.
- When all are cooling, the error carries the earliest reset time.
- Payer isolation matrix: no cross-person accounts (extend `isolation-matrix.integration.test.ts`).
- The account step runs before the engine fallback.
- No switch after reply text was sent.

## Verify

With two accounts on one engine, force a quota error on the first (a fake CLI), and confirm the second finishes the run and the receipt shows.
