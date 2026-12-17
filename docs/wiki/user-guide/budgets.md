# Give a bot a monthly budget

[Wiki home](../README.md) · [Glossary](../glossary.md)

## What it does

A budget is the most a bot may spend in a month, in US dollars. Open the bot's settings and find **Budget**: set the amount, the percent at which you want a warning (80 by default), and what happens when it is spent: **Pause the bot until next month**, or **Only warn me**.

The page shows how much of the month is spent. When it reaches the warning percent you get a card. When it is spent, the bot stops (if you chose to pause it), you get a card, and the bot shows as paused. It runs again next month, or as soon as you raise the budget. The card's **Raise the limit by half** does that in one click; **Keep paused** leaves it.

## What is counted

The cost of a run is what the engine says it cost, and today only Claude Code says. A bot on another engine has runs but no cost: the budget cannot count or stop it, and its page says so. On a subscription account the cost is what the same run would cost with an API key; the budget still limits how much the bot works.

For a Claude Code bot, what is left of the month also limits each run, so one long run cannot go far past the budget.

## Where to see the spending

The **Usage** page shows cost next to tokens: a total, a column for each bot, model or person, and it comes with the CSV export. A dash means the engine reported no cost, which is not the same as zero.

You can also ask the Chief to set or remove a budget; it shows what changes and waits for your approval.
