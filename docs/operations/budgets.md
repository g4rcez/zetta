# Budgets for bots

A bot can have a monthly budget in US dollars (bot settings, **Budget**). When it has spent it, its runs stop until the next month, and its owner is told before that. How to use it is in [the user guide](../wiki/user-guide/budgets.md). This page is for whoever runs the server.

## Where the money comes from

Only Claude Code reports what a run cost: its `result` event carries `total_cost_usd`. Zetta stores it, in millionths of a dollar, on the run's row in the activity trail (`audit_event.cost_micro_usd`, with `cost_source` `reported`, or `unknown` for a run whose engine reports none). **A cost is never guessed**: the other engines' runs are counted as runs and add no money, so a budget cannot count or stop them. The bot's settings and the usage page say so.

Claude Code's total is for the whole conversation of one process, so a run that answers twice (messages sent while it works) is counted once, by its last total; separate processes of one reply add up. This is taken from Claude Code's documentation, not measured here.

On a subscription account the number is notional: it is what the same run would cost with an API key. The budget still bounds how much the bot works.

## What is stored

- `bot_budget`: one row per bot with a limit (`monthly_limit_micro_usd`), the percent at which the owner is warned (`warn_at_percent`, 80 by default) and `on_limit`: `pause` stops the bot's runs at the limit; `warn` only tells the owner.
- `bot_spend`: what the bot spent in a month (`period`, `YYYY-MM`, UTC), added to by one atomic upsert after each run that reported a cost. A month starts at its first instant in UTC; nothing is reset, a new month is a new row.

Both carry the workspace wall.

## What stops a run

Before a run starts, `modules/budget` is asked for the bot. A bot over its limit with `pause` gets `budget_exceeded`: the run does not start, its reply says so, and the activity trail records the outcome `budget`. The error is its own, never `quota`: **it is not retried and the engine fallback does not take over**, because another engine or another try would spend more. It ends by itself at the next month, or when the owner raises the limit.

For Claude Code, what is left of the month is also given to the run as `--max-budget-usd` (or the bot's own per-run ceiling when that is lower), so one run cannot go far past the budget. The other engines are stopped at the start only. A run that ends at its ceiling is paused the way an unwatched run that reached its own limit is.

A run on a computer of the person (`device-engine`) reports its tokens but is not counted against a budget.

## Cards and status

- At the warning percent, one card per bot and month (kind `budget_warning`, Activity > Updates).
- At the limit, one card per bot and month (kind `budget_reached`, in Catch up). **Raise the limit by half** adds half again (to a whole dollar) and the bot runs again; **Keep paused** closes it. A card the owner answered is not raised again in the same month.
- A paused bot shows as in error in its status line and on the sidebar: "Paused: it has spent its budget for this month".

## Who may change it

The bot's owner, or an administrator of the workspace, in the bot's settings or through the Chief (`zetta:claude`, action `budget`, each change on an Approve card). Not done: setting a budget through the MCP server.

## Reporting

The usage page shows cost as a tile and a column (by bot, model and person), and the CSV has `runs_with_cost` and `cost_usd`. Rows that reported no cost show a dash, not zero.
