# Your first useful bot

[Wiki home](../README.md) · [Glossary](../glossary.md)

## Start with the job

For example: “Prepare a daily briefing from these sources. Link the sources and tell me what is missing.” Begin with a small task whose result you can judge. A useful response matters more than filling every advanced setting.

Each user has one personal chief for coordination. You can start there or configure a specialist directly. Folders organize bots; moving a bot does not change who can use it.

## Find your way around the sidebar

The sidebar lists your bots, each with its last message. The **Rooms** tab lists your rooms. The bell opens your Inbox, `+` starts a chat, bot or room, and **All pages** holds everything else: Tasks, Projects, Routines, Calendar, Memory, Skills, Plugins and the rest. The button beside **All pages** collapses the sidebar to a rail of bot pictures and opens it again. Pause your agents from the account menu at the bottom.

## Put bots and rooms in order

Drag a bot or a room to where you want it. With a keyboard, focus its row and press `Alt+↑` or `Alt+↓`, or use **Move up** and **Move down** in its `⋯` menu. Your chief stays first, and pinned bots keep their own order above the others. Until you move a bot, the list follows your latest chats; after that it keeps your order. The order is yours alone.

## Keep a bot at the top

The sidebar lists every bot: your chief first, then the ones you chatted with most recently. To keep a bot near the top, open its `⋯` menu in the sidebar and choose **Pin to top**, or press the pin on its card under **Bots**. Pinned bots sit under your chief, in the order you pinned them. The choice is yours alone: it changes only your sidebar, and you can pin a bot someone else owns.

## Configure by form or conversation

1. Describe the bot's job, choose its name, and supply relevant instructions. Advanced model, skill, and hook controls remain accessible without being the first burden.
2. Choose a supported execution tool and model. Zetta explains missing setup in plain language instead of treating a detected executable as ready.
3. Connect your required accounts in their secure setup views. Do not put passwords, tokens, or login codes into chat.
4. Review the draft. A bot-proposed creation or edit shows a summary or exact diff and requires your explicit approval. A stale proposal never overwrites a newer change.
5. Return from account setup to the same draft without losing progress.

You may ask any authorized bot for configuration help, not only the chief. Forms and chat use the same validation and permissions. A bot that is not ready may help refine its own setup in a bounded setup conversation; this is not permission to delegate or schedule ordinary work before onboarding.

## Try, refine, then confirm

```text
Configure → real conversation → satisfaction question → explicit Yes → ready
                                  ↓ No
                              refine and retest
```

The selected tool, account, and model produce a real response. The bot then asks whether you are satisfied. Say yes explicitly only when the setup works for your intended job. A negative answer keeps setup open and returns to adjustment and another test.

Saving a form, clicking a reaction, staying silent, or the bot claiming you are satisfied does not finish onboarding. Confirmation belongs to you, that bot, and the tested setup. Another user's successful setup of a shared bot does not complete yours.

## If setup stops

| Situation                                 | Expected path                                                                                   |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Login is missing or expired               | Follow secure account setup and return to the draft or conversation.                            |
| Tool or model is unsupported              | See the missing capability and choose a supported setup; no fake success response.              |
| The answer is not useful                  | Refine the job/instructions and retest before confirming.                                       |
| The page reloads                          | Recover the draft and current question; do not accept stale confirmation for a different setup. |
| Relevant configuration or accounts change | Revalidate readiness. A past confirmation does not override revoked access.                     |

Once ready, [give the bot work and manage attention](work-and-attention.md). Read [privacy and sharing](privacy-and-sharing.md) before connecting sensitive accounts or publishing a conversation.
