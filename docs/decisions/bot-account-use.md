# Whose account a shared bot uses

A bot reaches apps through plugins, and a plugin is connected with an account: a person's own ("mine") or the workspace's shared one ("team"). When a bot is shared ([bot-sharing](bot-sharing.md)), its owner chooses, for each app the bot uses, whose account it uses when someone else talks to it.

| Value         | Whose account a teammate's turn uses                                                             |
| ------------- | ------------------------------------------------------------------------------------------------ |
| `each_person` | The account the person talking connected to the bot. The owner's is never used for anybody else. |
| `owner`       | The owner's own account, for everyone who can use the bot.                                       |
| `team`        | The workspace's shared account of that app.                                                      |

The owner always uses what they connected themselves; the choice is about everyone else.

`each_person` is the default. It is what a bot did before the choice existed: a connection of a plugin to a bot belongs to the person who made it (`bot_integration.owner_user_id`), and a turn only ever read the rows of the person talking. So a teammate who talked to someone's mail bot used their own mail account when they had connected one, and no account when they had not. The two other values are a decision of the owner, made per app.

## Where it is set

Under the bot's plugins, on the page that creates a bot and on the one that edits it: one group of choices per app, with only the choices that exist (the owner's account when the owner connected their own, the team's when the workspace has one). The bot's sharing section lists, per app, whose account the people it is shared with use. Anyone who sees the bot reads the choice; only its owner sets it. An administrator who manages who a bot is shared with does not decide whose account it lends.

The choice is kept on the owner's connection of the app to the bot (`bot_integration.account_use`) and read on every call, in the same query that resolves the call (`integrations/mcp.ts` `usable`, `integrations/account-use.ts`).

## Which apps take a choice

The apps Zetta runs itself with an account the person connected. Three kinds stay with what each person connected, whatever the row says:

- a built-in plugin, which has no account;
- a remote MCP server, which is handed to the engine's own process (and is not handed to a bot someone else owns at all);
- a password manager: its logins are one person's.

## A person who has not connected the app

With `each_person`, a call for a person who has no connection of that app to the bot is refused (`ACCOUNT_NOT_CONNECTED`). Nobody else's account stands in. The person gets the setup card of the app in the chat, which connects their account and switches it on for this bot, and the bot is told that the app is not connected for this person. With `team` and no shared account in the workspace the call is refused too (`TEAM_ACCOUNT_MISSING`), and the bot tells the person to ask an administrator.

## The first use of a person's own account

A bot someone else owns follows its owner's instructions. Before it uses a person's own account, that person is asked on a card:

- **Allow once**: this call runs, the next one asks again.
- **Always for this bot**: this bot no longer asks this person.
- **Always for all shared bots**: no bot someone else owns asks this person again.
- **Skip**: nothing runs.

The two "always" answers are kept per person as rows of `approval_rule` with the kind `own_account` (`chat/account-consent.ts`); the row that covers every bot has no bot. They are listed under Approvals in the person's preferences, where each one can be forgotten. The owner's account for everyone and the team's account do not ask: they are not the person's.

A write by a bot someone else owns already waits on its own card ([ownership](ownership.md)); approving that card is the answer for that call. A call the person typed as a command is their own act and does not ask.

## Unattended runs

A routine or a trigger of a shared bot runs as the person who owns the routine. `each_person` is then that person's account, and the first-use card waits in their Catch up like any other card.

## Audit

Every plugin call writes an `audit_event` row with the person who asked (`owner_user_id`) and whose account it used (`account_owner`): a person's id, or `team:<server id>` for the workspace's account. A refused call has no account. A change of the choice is a `connection` row with the app in `subject_id` and `account-use:<value>` in `detail`.

## Limits

- A tool step of a workflow calls the plugin directly as the workflow's owner; it resolves the account by the same rule and does not show the first-use card.
- The Chief and the bot tools read and change a bot's sharing but not this choice. It is set on the bot's page.
