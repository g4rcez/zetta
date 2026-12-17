# 032. Budgets and spend caps

**Goal:** an owner sets a monthly USD cap per bot. The bot pauses when the cap is reached, the owner is warned before that, and spend is shown next to the cap.

## What exists today

- No USD anywhere. `audit_event` has token columns only, and only Claude Code reports tokens (`apps/server/src/modules/chat/claude-stream.ts:253`). Its `result` event carries `total_cost_usd`, which is ignored.
- Run gates live in `runOnComputer` (`modules/chat/harness.ts`, about lines 1378 to 1396): `runMeter.admit` at 1387, `runMeter.record` at 1919.
- Workspace quotas count runs and seconds (`modules/workspaces/quotas.ts`, table `usage_counter`).
- A per-run `maxBudgetCents` already flows to `--max-budget-usd` (`modules/bot-claude/profile.ts:88`, `harness.ts:260`).
- The usage page (`apps/web/src/routes/_auth/usage.tsx`, `modules/usage/service.ts`) sums tokens by bot, model and person.

## Implementation

1. **Capture cost.** Read `total_cost_usd` in `claude-stream.ts` and extend `onUsage` with `costMicroUsd`. Add `cost_micro_usd` and `cost_source` (enum `reported|estimated|unknown`) to `audit_event`. Other engines report no cost: store `unknown` instead of guessing.
2. **Counter.** `bot_spend` (workspaceId, botId, period `YYYY-MM`, spentMicroUsd), updated by one atomic upsert in the post-run hook.
3. **Limits.** `bot_budget` (botId, monthlyLimitMicroUsd, warnAtPercent, onLimit enum `pause|warn`). Owners and admins edit it in a new Budget section of `apps/web/src/routes/_auth/bots.$botId.settings.tsx`.
4. **Gate.** `budgetGate.admit(botId)` next to `runMeter.admit`. Over the limit with `pause` throws a new `HarnessError("budget_exceeded")`: add it to `HarnessErrorCode`, `harnessMessage` and `outcomeOf` (`modules/features/audit.ts:117`), with a new audit outcome `budget`. It must not count as `quota` for `chat/fallback.ts` (`BLOCKED`) or `chat/retry.ts`, because switching engine or retrying would spend more. It resumes at the next period.
5. **Inside a run.** For Claude Code pass `--max-budget-usd = min(per-run cap, remaining)`, so the cap holds mid-run. Other engines are enforced at admission only, and the UI says so.
6. **Attention.** At the warn threshold and at the limit, create one `attention_item` per bot and period (`sourceKey` = bot + period + kind), with actions Raise limit / Keep paused. A reached cap shows in bot status (`bot-status.ts`) and as a chat notice.
7. **Reporting.** The usage page gets cost per bot, model and person, a spent-versus-cap bar, and cost columns in the CSV export.
8. **Chief and MCP parity.** Setting a budget through the Chief or MCP goes through an Approve card, like the other setup tools.
9. **Subscription accounts.** The cost is notional there. The cap still bounds usage, and the UI text says so.

## Tests

- Upsert and month rollover.
- The gate pauses and resumes.
- The budget error is not retried and does not trigger engine fallback.
- The warn card fires once per period.
- The per-run cap is computed from what remains.
- Workspace isolation.

## Verify

Set a tiny cap, run the bot twice, and confirm the second run is refused with the right message and a Catch up card.

## Ordering

This plan and plan 033 both touch `harness.ts` and `chat/fallback.ts`. Implement this one first.
