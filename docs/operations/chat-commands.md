# Chat commands

A line that starts with a command runs at once, and **no model reads it**. Your line and the bot's reply are saved in the chat like any
other messages, marked "command", so the bot sees them the next time you talk to it.

Typing it is the approval: no Approve card appears.

| Command                                     | Example                                          | What it does                                                    |
| ------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------- |
| `/task <title>`                             | `/task Review the PR`                            | a task of yours                                                 |
| `/delegate <title>`                         | `/delegate Draft the release notes`              | a task of the bot, which is then called back until it is done   |
| `/tasks`                                    |                                                  | open tasks                                                      |
| `/done <title>`                             | `/done Review the PR`                            | marks the matching task done                                    |
| `/remind <when> <what>`                     | `/remind tomorrow 9am Call Ana`                  | a reminder, on your clock                                       |
| `/agenda`                                   |                                                  | the next 7 days                                                 |
| `/routine <when> \| <prompt>`               | `/routine every day 8am \| Summarize my mail`    | a routine of the bot; each run uses the model                   |
| `/routines`                                 |                                                  | the bot's routines                                              |
| `/memory add <text>`                        | `/memory add Deploys are on Fridays`             | a note of this bot                                              |
| `/memory search <words>`                    | `/memory search deploys`                         | what memory holds                                               |
| `/poll <question> \| <a> \| <b>`            | `/poll Lunch? \| Pizza \| Sushi`                 | a poll                                                          |
| `/goal <goal> \| <done when>`, `/goal stop` |                                                  | the bot works until the goal is met                             |
| `/tool <plugin>.<tool> {json}`              | `/tool github.list_issues {"repo":"acme/app"}`   | a tool of a plugin the bot has                                  |
| `/newbot <name> \| <what it does>`          | `/newbot Scout \| Researches competitors`        | a private bot on the same engine and model as the one you asked |
| `/newroom <title> \| @bot @bot \| <goal>`   | `/newroom Launch \| @Dev @Ops \| Ship version 2` | a room with those bots; it waits for your first post            |
| `/stop`, `/wrap-up`, `/wait`                |                                                  | act on the reply that is being written                          |

- Commands work in a chat with a bot, in its threads and in rooms. In a room, name the bot right after the command:
  `/task @Dev Ship the release`. Nobody in the room is woken. `/goal` is for chats only.
- `/newbot` writes no instructions (that would take a model): add them in the bot's settings. It refuses a name you already use.
- Any other `/word` is an ordinary message.
- A command is text only: no attachments or picked skills.
- `/tool` can send mail or place a call right away. A plugin that asks for a secret or a value still shows its form.
- While your agents are paused, `/goal`, `/delegate` and `/tool` are refused.
- With a bot someone else owns, commands that would change things through it are refused.

Code: `packages/core/src/chat-commands.ts` (the list) and `apps/server/src/modules/chat/commands/`.
