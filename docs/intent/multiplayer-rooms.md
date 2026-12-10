# Multiplayer rooms

Status: confirmed intent. Authority: the user confirmed the statement of intent in the product interview. This intent changes one rule in [zetta-v1](zetta-v1.md) and [ownership](../decisions/ownership.md): a published snapshot is no longer the only way to share a conversation. Everything else in those documents stays.

## Intent

- **Outcome:** rooms become multiplayer. A team holds humans as well as bots. Every human in a team reads all rooms of that team with the full history, posts in them, and mentions bots. A private chat can be forked into a team room so people can continue it together.
- **Users:** teammates on the same Zetta installation who work together with bots.
- **Why now:** a snapshot is read-only. A teammate cannot continue a useful chat.
- **Membership:** on the team. The team owner adds and removes people. A multiplayer room is always a team room. A room without a team stays single-owner.
- **Personal bot in a room:** it runs with its owner's accounts. A request from another member waits for the owner's approval. The owner can approve once, or "always allow this person in this room". Trust is per teammate and per room.
- **Team Bot:** a bot set up for shared use. It runs with the team's shared accounts and uses team memory that members can read and correct. No member's private memory goes in. No approval is needed.
- **Nudge:** when a room has a personal bot and more than one human, Zetta tells the bot owner to set the bot up as a Team Bot.
- **Success:** Y joins X's team and mentions X's personal bot in a room. X gets an approval item and chooses "always allow". Later requests from Y run with X's accounts without a new question. A Team Bot answers anyone in the room with team accounts. Y never uses X's accounts without X's approval.
- **Constraint:** the server enforces every rule above. Credentials stay out of bot definitions and model context. Team accounts are a new kind of connection, because a connection belongs to one user today.
- **Out of scope:**
  - multiplayer 1:1 chats
  - live presence and typing indicators
  - co-editing artifacts or the memory
  - cross-user bot calls outside rooms
  - push or email notifications
  - per-tool-call approval

## Phases

Each phase ships alone and leaves the app working. The RFC defines the phases; child files are written when a phase starts.

| Phase                              | RFC      | Gate                                 |
| ---------------------------------- | -------- | ------------------------------------ |
| Team human members (done)          | RFC-089a | schema change needs approval         |
| Authored messages and acting user  | RFC-089b | schema change needs approval         |
| Cross-user approval and room trust | RFC-089c | schema change needs approval         |
| Team accounts and Team Bots        | RFC-089d | schema and credential model approval |
| Team memory                        | RFC-089e | memory-scope decision recorded       |
| Fork a chat into a room, and nudge | RFC-089f | none                                 |

## Risks

- Once an owner approves a request, the personal bot's answer is visible to the whole room. That answer can include content that comes from the owner's memory or accounts. The approval card must say this.
- A shared room needs team-scoped unique indexes (room name, open key). Today they are per owner.
- Team accounts widen the credential boundary. The secret must stay sealed, and a Team Bot must never fall back to a personal connection.
- Existing rooms and messages have no author. A migration sets the author to the owner and loses no data.
- A removed member must lose access to the team, its rooms and the grants they gave or received.

## Build status (2026-12-09)

The intent above is unchanged. This section records what the code does today.

| Phase                              | RFC      | Status                       | What exists and where                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | -------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Team human members                 | RFC-089a | built, read-only for members | `team_person` (`packages/db/src/schema/teams.ts`) has an `owner` or `member` role and an `activation_revision`. A person counts only while their installation membership is active under the same revision (`apps/server/src/modules/teams/people.ts`). A person of the team reads the team's rooms (`loadReadable` in `apps/server/src/modules/discussions/store.ts`); every write still goes through `loadOwned` and `postAsOwner`. `requireTeamMember` (`apps/server/src/modules/identity/access.ts`) says writes stay with the owner until a phase opens them, and the web room view is read-only for a person who is not the owner. The test "a member can read but not write" in `apps/server/src/modules/teams/people.integration.test.ts` covers it, and `docs/decisions/ownership.md` records the rule in the row "Team room transcript". |
| Authored messages and acting user  | RFC-089b | not built                    | `message` (`packages/db/src/schema/chat.ts`) has `owner_user_id` and `author_bot_id`; no column names a human author, and `discussion` and `team_person` have none either. A room's user messages show the room owner as their author.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Cross-user approval and room trust | RFC-089c | built differently            | No per-room, per-person grant exists. "Always allow" rules are per person and bot (`apps/server/src/modules/chat/approval-rules.ts`). Other people reach a bot through its visibility `private`, `people` or `team` and the `bot_share` list (`docs/decisions/bot-sharing.md`, `apps/server/src/modules/chat/bot-visibility.ts`), and a bot someone else owns runs with less authority (`apps/server/src/modules/chat/shared-bot-policy.ts`: desktop, machine, browser, credential and MCP calls are refused). The owner does not approve a member's request.                                                                                                                                                                                                                                                                                      |
| Team accounts and Team Bots        | RFC-089d | partly built                 | `bot.visibility = team` exists, and it means every active member of the workspace (`docs/decisions/bot-sharing.md`), not the people of a `team` row. `bot.shared_account` is `asker`, `owner_in_rooms` or `everyone` (`packages/core/src/engine-accounts.ts`), and `payerOf` in `apps/server/src/modules/engine-accounts/service.ts` picks whose agent account pays. Workspace-level agent accounts exist (`use = 'workspace'`, `docs/decisions/engine-accounts.md`). `connection` (`packages/db/src/schema/connections.ts`) belongs to one owner and has no team scope.                                                                                                                                                                                                                                                                           |
| Team memory                        | RFC-089e | partly built                 | A memory item of type `teams` is linked to teams through `memory_item_team` (`packages/db/src/schema/memory.ts`). `visibleTo` (`apps/server/src/modules/memory/service.ts`) shows it only to the owner's bots that are members of one of those teams, not to people. Only the owner writes it. An item of type `all` is read by the bots of every active member, who may only send a suggestion that the owner accepts or rejects (`docs/decisions/ownership.md`, row "Memory items"). The memory-scope decision that gates this phase is not recorded as a document.                                                                                                                                                                                                                                                                              |
| Fork a chat into a room, and nudge | RFC-089f | not built                    | A room can start from a chat and keeps a link to it (`origin_conversation_id`; `redirectMention` in `apps/server/src/modules/discussions/store.ts` opens the room with one message), but no history of the chat is copied into it. `fork` exists only for the playground (`apps/server/src/modules/playground/routes.ts`). No code tells an owner to set a personal bot up as a Team Bot.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Status of the risks above:

- The approval card that says the answer is visible to the room does not exist, because no cross-user approval card exists.
- The unique indexes for room name and open key are still per owner (`discussion_room_name_unique` and `discussion_open_key` in `packages/db/src/schema/discussions.ts`). That holds while only the owner posts in and owns rooms.
- There is no team connection, so no fallback to a personal connection can happen. The nearest rule is that a bot someone else owns gets no `desktop`, `machine`, `browser`, `credential` or `mcp` call (`apps/server/src/modules/chat/shared-bot-policy.ts`).
- Existing messages have no human author, and nothing needs migrating while only the owner posts.
- A removed member loses read access through the live-revision check; the tests "removing a member closes the room" and "enrolling again does not give the team back" in `apps/server/src/modules/teams/people.integration.test.ts` cover it. Grants do not exist yet.

## Open questions for the owner

1. Is a Team Bot now a bot with `visibility = team` and a `shared_account` choice, or a separate bot kind with its own team-owned credential?
2. Should teammates post in a team room, as the intent says, while `docs/decisions/ownership.md` says they only read?
3. Is "a private bot is closed to others" final, or may an owner approve another member's use of a private bot, in which case RFC-089c as written is obsolete?
4. Should rooms stay owned by one person, as `docs/decisions/rooms-are-the-users.md` says, or become owned by the team, which needs team-scoped unique indexes?
5. Does `memory_item_team`, which only the owner's team bots read, satisfy "team memory that members can read and correct"?

Each answer decides whether a phase above is still wanted as written.
