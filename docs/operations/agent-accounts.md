# Agent accounts: each person's own subscription or key

A bot answers through an engine: Claude Code, Codex, Pi, OMP and others. An engine needs an account, which is a subscription or an API key. Each person connects their own in **Studio > Accounts**, and their bots run on it. Nobody else's bot does, unless its owner shares it (see "Who pays").

## Installing an engine

When the server does not have an engine, Studio > Accounts says so under its row, and the first-run and new-bot steps say so next to the engine you pick. A failed reply links there too.

- **Claude Code, Codex and Pi.** The administrator who set the server up presses Install. Zetta downloads the official program at the version this release pins, checks it against the SHA-256 the vendor publishes, and keeps it in its own data folder (`bin/engines/`). No root, no Node, and nothing outside that folder. Pi has no download for Alpine Linux.
- **Everyone else** presses "Ask the administrator to install it". The administrator gets a card in Catch up with an Install button, and the person who asked is told when the engine is there.
- **A program already on the server's `PATH` wins** over the downloaded one. The desktop app builds that `PATH` from your login shell, so a `claude` or `codex` you installed in a terminal is found.
- **Where bot runs happen in containers**, the engine belongs in the image. The page shows the command that rebuilds it.
- **Other engines** (OMP, OpenCode, Cursor, Hermes, DeepSeek) are installed on the server by whoever runs it.

A downloaded Claude Code does not update itself: it changes with Zetta. After an upgrade the earlier download keeps working until the new version is installed.

## Connecting an account

In **Studio > Accounts**, under the engine, choose **Connect my account**. Each engine offers its own ways:

| Engine           | Ways to connect                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| Claude Code      | Sign in with your Claude subscription; paste a token from `claude setup-token`; paste an Anthropic key  |
| Codex            | Sign in with your ChatGPT plan; paste an OpenAI key                                                     |
| OMP              | Sign in with your Claude subscription or your ChatGPT plan; paste a provider key                        |
| Pi               | Sign in with your ChatGPT plan, GitHub Copilot, SuperGrok or X Premium, Kimi Code or Meta; paste a key  |
| OpenCode, Hermes | Paste a key of the provider whose models the bot uses (Anthropic, OpenAI, Google, OpenRouter, DeepSeek) |
| DeepSeek, Cursor | Paste that service's key                                                                                |

**Signing in.** Zetta runs the engine's own sign-in on the server and shows you its link. You approve in your browser. Claude Code and OMP then show a code, which you paste back into Zetta. Codex and Pi show a one-time code that you enter on the provider's page, and Zetta notices by itself when you are done. A sign-in that nobody finishes ends after ten minutes and leaves nothing behind.

**Pi and its models.** A Pi model's name starts with its provider (`xai/grok-4.7`). With more than one Pi account, a bot runs on the one of its model's provider, unless the bot names an account. Claude models in Pi need an Anthropic key: Pi has no Claude subscription sign-in. A guided Pi sign-in needs Pi 1.8 or later. Meta's sign-in cannot be renewed: when it ends, sign in again.

**Pasting.** A token or a key is sealed in your browser before it is sent, stored encrypted, and never shown again.

You can connect several accounts to one engine. One is **in use**: the one your bots take. An account you connect becomes the one in use, and **Use this one** changes it, and **Disconnect** removes an account and what Zetta stored for it.

**A key for one bot.** In the bot's settings, **Accounts this bot needs** takes a provider key of yours from Studio > Accounts, and the field shows the one you chose. An Anthropic key on a Claude Code bot, or an OpenAI key on a Codex bot, pays for that bot's answers, and you need no other account for it. On an engine that speaks to several providers, the key pays when you have no account for the engine.

**When a sign-in ends.** A subscription sign-in can end on the provider's side. When a run is refused, Zetta asks whether the account still holds: the engine itself for a Codex, OMP or Pi sign-in, the provider for a token or a key. If it does not, the account shows **Signed out**, and your bots for that engine wait until you sign in again or choose **Try again**: they do not move to the server's own sign-in in the meantime. When nobody can say, for example because the provider cannot be reached, the account stays as it is and only that run fails.

## Who pays

| You talk to                                              | The run uses                                      |
| -------------------------------------------------------- | ------------------------------------------------- |
| Your own bot                                             | Your account                                      |
| A bot someone made visible to the team, in your own chat | Your account, on the bot's engine and model       |
| A Chief that was shared with you                         | Its owner's account, in every chat                |
| A bot its owner set to **everyone**                      | The account its owner chose for it, in every chat |
| A bot in a room, set to run on its owner's account       | Its owner's account                               |
| Any other bot in a room                                  | The account of the person the room belongs to     |

Two settings decide the lines above:

- **For you, on someone else's bot.** In the chat's details, **How this bot runs** shows its engine, model and thinking level, which only its owner changes. When what you send counts against your account, you choose there which of your accounts for that engine. Left alone, it is your account in use.
- **For your own bot.** In the bot's settings, **Your account for this bot** chooses which account runs it: one of yours, or one of the workspace's. **This account is used** says who else runs on it: only you, in your chats; also everyone in your rooms; or everyone who talks to the bot. With either of the last two, those people need no account of their own and their messages count against the account you chose. A bot with code access can read the sign-in it runs on, so whoever can chat with it may get at that account.

## The workspace's accounts

An owner or an administrator can connect accounts for the whole workspace: under the engine in **Studio > Accounts**, **Connect one for the workspace**, then **Connect another for the workspace**. Everyone in the workspace sees them. One is **in use**: a person with no account of their own for that engine runs on it, and what they send counts against it. A person's own account always comes first. The others wait until an owner or administrator picks **Use this one**, or the owner of a bot names one for that bot. For Pi, a workspace account of the model's provider is preferred.

Only an owner or an administrator disconnects one; the secret stays sealed under the person who connected it. Disconnecting the one in use hands its place to the oldest other one that works. A sign-in that ends is not replaced: nobody's messages move to another account on their own, and a bot set to that account is refused (its fallback engine can take over). Connecting a new account then puts the new one in use.

## People without an account

The setting **People without an agent account run on the server's own sign-in** (Studio > Server settings, security policy) decides what happens to a person who has no account of their own and no workspace account for an engine:

- **Allowed** (the default): they run on the sign-in of the server's own user, which everyone then shares. Where each person has a CLI folder of their own (the container setup of the `zetta` program), there is no such shared sign-in, and a person connects an account. This is how a server worked before accounts, and how a one-person install keeps working with nothing to set up. That sign-in is the one `bun run infra login` makes on a server of your own.
- **Off**: a bot answers only on an account. A person with none for the engine is told to connect one, and a bot with a fallback engine uses that one.

A server for many organizations (`ZETTA_MODE=app`) never runs anyone on its own sign-in, whatever the setting says: each organization brings its own accounts.

## What an administrator sees

**Studio > People** lists, under each person, the engines they connected an account to and whether it is a sign-in, a token or a key. It never shows what an account is called, whose key it is or anything of the secret. An owner or an administrator can disconnect an account of a person of their workspace. Only the person can connect it again.

## Keeping accounts apart

Bots can run two ways: directly on the computer that runs Zetta, or each run in its own throwaway container. Directly on the computer every run is the same operating-system user, so a bot with a shell can read what another person's account keeps there. For that reason:

- **One person on the server** (the desktop app, a home server): accounts work either way.
- **More than one person:** accounts work only with containers. Without them, **Connect my account** is closed, and a run that would use an account connected earlier is refused, with the bot's fallback engine taking over when it has one. Runs on the server's own sign-in are not affected.

To turn containers on, set `ZETTA_HARNESS_RUNTIME=docker` with an image built from `docker/harness`, which holds Claude Code, Codex and Pi (`docker build -t zetta-harness:latest docker/harness`). A server installed with the `zetta` program has them on from the start: see [VPS](vps.md#where-bot-runs-happen). The image holds no other engine, so an account of another engine works only where one person uses the server, until the engine is added to the image.

Give each run a network of its own too. On one shared container network a run can open a port that another run is listening on. With rootless Podman set `ZETTA_HARNESS_NETWORK=pasta` (the `zetta` program does). With Docker, make a network whose containers cannot talk to each other and name it: `docker network create -o com.docker.network.bridge.enable_icc=false zetta-runs`, then `ZETTA_HARNESS_NETWORK=zetta-runs`.

A run on an account reads none of the setup of the server's own user: not its Claude Code or Codex settings, MCP servers, plugins or skills. A bot gets what Zetta gives it, including a host skill picked with `/`.

## What is stored, and where

- A token or a key is a sealed secret of its owner, like every other key in Zetta. It is opened only to start a run on that account, as its owner, and passed to the engine in the variable the engine reads. It is never written to a command line or to a log.
- Each account has a folder on the server, and only runs on that account see anything in it:
  - Claude Code keeps its sessions and memory there, apart for each bot. No bot reads what another one left.
  - A Codex run gets a home of its own that is deleted when it ends. It shares one file with the account, the sign-in, so a renewed sign-in is kept.
  - A Pi run works the same way as a Codex run: a home of its own that shares only the sign-in.
  - OMP keeps its sign-in and its own files in the account's folder, which every bot on the account uses. Its runs save no session.
- The activity trail records, for a run on an account, which account it was and whose, when that is not the person who asked.
- When the owner of a shared account leaves the server, nothing runs on it any more.

## Limits

- Claude Code's folder is a bot's, not a person's: everyone who talks to a shared bot leaves sessions and memory in the same folder, and a run of that bot with code access can read them.
- Bots with no account of their payer run on the server's own sign-in, and all share that user's CLI folder.

- Where runs happen in containers, two runs of one Codex or Pi account that renew the sign-in at the same moment do not see each other's lock. If the account then reads signed out, sign in again.
- A bot that runs on an account can reach that account's own sign-in inside its run: the program that answers needs it. This is why another person's bot never runs on your account, unless you share it.
- A sign-in belongs to the server process that started it. On a server with several processes, start it again if the page loses it.
- Where bot runs happen in containers, a guided sign-in runs in the same image, so the engine must be in that image.
- There is no cap per person on a shared account: an owner who shares it pays for what the others send.
