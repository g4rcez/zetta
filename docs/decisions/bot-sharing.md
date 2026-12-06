# Sharing a bot with chosen people

A bot has three visibilities. The owner picks one when the bot is made and can change it later.

| Value     | Who sees and uses the bot                                 |
| --------- | --------------------------------------------------------- |
| `private` | The owner.                                                |
| `people`  | The owner and the people on the bot's list (`bot_share`). |
| `team`    | Every active member of the workspace.                     |

`people` is the middle choice: a bot for a small group, such as the support desk or two people who work together, without opening it to the whole workspace. A Chief is always `private`; giving someone a Chief is `chief_share` ([workspaces](workspaces.md)).

## What a listed person can do

The same as a member of the team can do with a `team` bot, and no more: chat with it, mention it, add it to a room, bind it to their routines and workflows, see its apps. The rules for a bot someone else owns apply unchanged ([ownership](ownership.md), `chat/shared-bot-policy.ts`): the bot runs with less authority, lasting writes become cards, and `shared_account` decides whose agent account pays.

A listed person never edits the bot, never reads its instructions, personality or model (the public card is the same one a `team` bot gives), and never changes who it is shared with. This is a list of people who **use** a bot, not an editor list; [bot configuration](bot-configuration.md) still says only the owner edits.

## Who changes the list

The owner, and the administrators of the workspace for a bot that is not private. An administrator changes only the visibility and the list, nothing else on someone else's bot, and does not see a `people` bot they are not on: managing who it is shared with is not using it (they could add themselves to the list, and the change is audited). A `private` bot is closed to administrators like to everyone else, and a Chief is never shared this way.

Every change is a new version of the bot, with a bot revision and an audit entry (`workspace` kind, `bot-share:<visibility>` as detail).

- `GET /api/bots/:id/sharing` reads the visibility and a page of the list. `PUT /api/bots/:id/sharing` sets both at once: `{ expectedVersion, visibility, userIds? }`, at most 100 people, replaced as a whole (people who stay keep their row). Every person must be an active member of the bot's workspace.
- `PATCH /api/bots/:id` still takes only `private` or `team`; `people` always comes with a list, so it goes through `/sharing`.
- `GET /api/workspace/people?q=` lists the workspace's people (name, picture, title; no e-mail address) for any member, to pick from. `GET /api/workspace/members` stays for administrators.
- Bots in a response carry `canShare`: true for the owner, and for an administrator on a bot they can open that is not private.

## The rule lives in one place

`apps/server/src/modules/chat/bot-visibility.ts` is the only definition of who sees a bot: `botVisibleTo` for a query, `canSeeBot` and `filterVisibleBots` for bots already loaded. Anything that lists, loads, mentions, binds or schedules a bot goes through it. A new way to share a bot is added there and reaches every place at once. A Chief shared with someone (`chief_share`) stays a separate path that the callers needing it add themselves.

`org` seats stay `team` only (`org/store.ts`, `org/escalation.ts`, `org/draft.ts`): a seat holder must be a specialist the whole workspace can reach ([organization](organization.md)). A `people` bot is offered the same "share with the team" step as a private one.

The Chief shares a bot with `zetta:bot share{bot, visibility, with?}`. People are named, a name that matches two people or nobody is refused instead of guessed, and the result is a card that lists who gains and who loses the bot. Applying it goes through the same service as the screen, so a bot that changed since the card was made marks the card stale. The MCP server has no tool that writes a bot's visibility, so there is nothing to add there.

## Rows exist only while they mean something

- The list is written only for a `people` bot. Narrowing the bot to `private` or `team` deletes the rows in the same transaction, so access ends at once and widening it back later does not bring an old list back.
- A person who leaves the workspace loses their rows, so being invited again does not restore access. The read also ignores a row of someone with a `removed` workspace membership, as a second guard (a person with no workspace rows at all, old data, keeps theirs).
- Deleting the bot deletes the list (cascade). `bot_share` carries the workspace row rule like every tenant table.
- Restoring an old version of a bot never changes who it is shared with: a snapshot taken while the bot was `people` cannot say with whom, so the restore leaves the visibility as it is.

## Not done on purpose

- No roles inside the list (viewer, editor). One kind of access.
- No groups: people are listed one by one.
- No link or invitation to someone outside the workspace.
