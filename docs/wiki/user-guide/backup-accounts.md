# Keep a bot working when its account reaches a limit

[Wiki home](../README.md) · [Glossary](../glossary.md)

## What it does

A subscription runs out for a few hours at a time. If you have another account for the same engine, the bot can use it: open the bot's settings, find **Backup accounts** in its account choice, and add the accounts in the order you want them tried. Save.

When the bot's account reaches its limit, the same message runs again on the first backup that is not resting. You see one line in the bot's steps: "Switched to Personal: Work hit its limit". The account that gave out rests until the time its engine gave, or for half an hour when it gave none, and the **AI limits** page shows when it is back.

## What to know

- Only your own accounts of that engine can be listed, and the workspace's too when the bot is yours. Nobody else's account is ever used.
- If the first account gave out after the bot had already started to answer, nothing switches in the middle of the answer: the next message uses the next account.
- The backup account starts a new conversation with the bot: it does not read the saved session of the first account. The history Zetta keeps is still sent.
- With every account resting, the bot says the limit was reached and when the first one is back. A bot with no backups keeps trying its own account.
- If the bot also has a backup engine, that comes after the backup accounts.
