# Agent accounts per person

Date: 2026-11-26.

## Context

One server had one sign-in per agent CLI: the server user's own. Every person's bot ran on that subscription. A per-person folder existed (`harnessHome`, `chat/harness.ts`) but only when the host set `ZETTA_HARNESS_HOME_ROOT`, nobody could sign in to it from the web app, and whether an engine was signed in was guessed from past runs. Sealed API keys existed only as bot requirements (`bot_connection`).

## Decisions

1. **An account belongs to a person and an engine** (`engine_account`). It is a sealed token, a sealed key, or the CLI's own sign-in in a folder of that account. One per person and engine is the default.
2. **A bot has one configuration** (2026-12-04): engine, model, thinking level and account, set by its owner (the bot's own columns, `bot_claude_config.effort`, and the owner's `bot_engine.account_id`). Everyone who talks to it runs on them. Someone else chooses only which of their own accounts pays, when they are the one who pays. Until then each person could pick another engine and model; `bot_engine.harness` and `bot_engine.model` are no longer read or written, and can be dropped later.
3. **Who pays** is the asker, except a shared Chief (its owner, everywhere) and a bot set to `owner_in_rooms` (its owner, in rooms). `payerOf` in `modules/engine-accounts/service.ts` is the one place that says so.
4. **Sign-in is guided in the browser, with pasting as the second way.** The server runs only the CLI's dedicated sign-in command, never a shell, and reads the link and the code from its output.
5. **The server's own sign-in stays as a fallback** behind the setting `serverLogin` (`allowed` by default, so existing servers keep working; `off` forces accounts).

## How a run gets its account

The runner asks before it starts any CLI: `setRunAccounts` in `chat/harness.ts`, registered once at start-up with `engineAccounts.forRun`. Every caller goes through it, the turn pipeline and the single-shot helpers alike, so no path can start a CLI on the wrong sign-in. The answer is the account's variables, `undefined` for the server's own sign-in, or `HarnessError("auth_required")`, which the existing fallback-engine logic already handles.

The turn pipeline (`TurnEngines` in `chat/pipeline.ts`) passes on who pays. The chat service marks room turns and records the engine, the account and the payer in `audit_event`.

## Keeping accounts apart (2026-12-03)

An account changed only the credential. A Claude run still read the server user's `~/.claude`, and on the host every run was one operating-system user, so a bot with a shell could read another account's sign-in files.

- **A folder per account and bot.** Claude Code gets `CLAUDE_CONFIG_DIR`, one folder per account and bot (`bots/<bot>`): the token or key is never a file, so nothing has to be shared between them. It was per account and person until 2026-12-04, which put all of one person's bots on one set of sessions and memory. Everyone who talks to a bot now shares its folder, a shared Chief's too. A run of no bot gets a folder thrown away with it. A session cut off before the change is copied from the old `people/<person>` folder when it is resumed; nothing else is moved, because it mixed bots together. Codex gets a `CODEX_HOME` made for the run, with `auth.json` linked (a symbolic link on the host, a file mount in a container) to the account's. Codex writes logs and memory into its home even with `--ephemeral`, and renews `auth.json` in place after reading it again, which a link carries back with no copy to merge.
- **The host user's setup is left out** of account runs. Passing it through would give every person the operator's own tools.
- **Containers for more than one person.** `accountRuntime` (`@zetta/core/engine-accounts`) refuses accounts on the host when the server has two active members or more (`membership`, which is outside the wall between workspaces). The refusal is `account_needs_container`: it never falls back to the server's own sign-in, and a bot's fallback engine can take over. An OS sandbox per run on the host was the other way, and was not taken: two platform-specific implementations, none for Windows.
- **A network per run on the VPS** (`ZETTA_HARNESS_NETWORK=pasta`). On the default `bridge`, one run opened a server another run was listening on; with `pasta` it could not. Neither reached the server's own loopback ports.
- **A sign-in's container is named and removed.** Ending the `podman run` client leaves the container up, so a cancelled sign-in removes it by name, and the name has the prefix the boot cleanup looks for.
- **The VPS sandbox is `podman` by default**, so a server installed with the `zetta` program keeps accounts apart with nothing to configure.
- **Not used:** `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`. It needs bubblewrap, and Claude Code does not start without it in the run image. Claude Code already keeps its OAuth token out of the environment of commands. An API key is visible there, and either is readable from the parent process: a run can reach its own account's credential.
- **A file mount depends on Codex writing `auth.json` in place.** It does at 0.163.0 (`login/src/auth/storage.rs`). Check this when raising the pinned version.

## What each engine needs (checked on 2026-11-26: claude 2.1.332, codex 0.163.0, omp 18.6.1; Pi 1.8.0 on 2026-12-03)

| Engine      | Guided sign-in                                                         | A run uses it through                                  |
| ----------- | ---------------------------------------------------------------------- | ------------------------------------------------------ |
| Claude Code | `claude setup-token` in a terminal the server gives it; yields a token | `CLAUDE_CODE_OAUTH_TOKEN` (or `ANTHROPIC_API_KEY`)     |
| Codex       | `codex login --device-auth`: a link and a one-time code, nothing typed | `CODEX_HOME` pointing at the account's folder          |
| OMP         | `omp login <provider>` with its input kept open; takes a pasted code   | `PI_CODING_AGENT_DIR` pointing at the account's folder |
| Pi          | `pi auth login <provider> --no-browser` in a terminal: a link and code | `PI_CODING_AGENT_DIR`, or the provider's key variable  |

**Pi (2026-12-03).** Pi 1.8 added `pi auth login` and `pi auth check`, so it signs in like Codex. Providers: `openai-codex`, `github-copilot`, `xai`, `kimi-coding`, `meta`, all by device code; Copilot first asks for an Enterprise domain, answered blank. `openai` ("Sign in with ChatGPT") is not offered: it wants the final redirect address pasted back, and `openai-codex` reaches the same plan without that. An older Pi reads `auth login` as a message to the model, so the version is checked first. A run gets a folder of its own that shares `auth.json`, which Pi writes in place and locks at the file the link points to (`coding-agent/src/core/auth-storage.ts`); check this when raising the version. The account is picked by the model's `provider/` prefix.

**Typing the code (2026-12-03).** The code and its Return are typed apart. Written together, a code of its real length (about 90 characters) is taken as one paste and never submitted; a code of 57 characters submits, which is why a short made-up one does not show the fault. A refused code ends the sign-in with a message, because the CLI then waits for a key nobody can press.

`claude setup-token` prints nothing without a terminal; `claude auth login` does, but it leaves a sign-in in a folder and, on macOS, in the keychain. The token is the form that travels to a run without sharing any folder, so it is the one used. A CLI that keeps a sign-in in a folder is always pointed at the account's own folder, also for a key: left at the server user's folder it would find that user's sign-in and could run on it.

## Installing a missing engine (2026-12-03)

The server downloads Claude Code, Codex and Pi itself instead of asking for an image rebuild or a shell. Code: `apps/server/src/modules/engines/`.

- **Source.** Claude Code: `downloads.claude.ai/claude-code-releases/<version>/manifest.json` (a SHA-256 per platform) and the program, or its `.zst` copy. Codex: the `rust-v<version>` GitHub release, `codex-package-<target>.tar.gz` with `codex-package_SHA256SUMS`. Pi: the `v<version>` release of `earendil-works/pi`, `pi-<platform>.tar.gz` with `SHA256SUMS` (a `pi/` folder: a standalone program and its files). A download with no matching checksum is thrown away.
- **Versions** are the ones the images pin; `packages/core/src/engine-install.ts` repeats them and a test keeps both equal.
- **Order.** `PATH` first, then the download. Runs, the version probe and guided sign-in all use the same lookup (`resolveEngineExe`).
- **Who.** Only root, because it changes what runs for every workspace. A member's request is a card in root's own workspace, one per person, workspace and engine.
- **Through the Zetta bot (2026-12-07).** Root can also ask the Chief: `zetta:engine` has `list` and `install{engine}`. `install` is a card (never remembered); the click runs the same `install` as the button, so the version, the checksum and the "not offered" rules below are the same. Only the Chief has it (not the administrator's other bots), only for root (an administrator who is not root is refused), and only on a turn that is the person's own message in a direct chat: a routine, a goal loop, a room (where another bot's escalation arrives), a chat with outside people and a chat beside someone else's bot are refused and audited as `direct:engine`. Code: `chat/chief/engine.ts`, `askedDirectly` in `chat/chief/kinds.ts`.
- **Not offered** where runs happen in containers (the image holds the engines), where one server serves many organizations (`ZETTA_MODE=app`), and on Windows.
- Checksums are fetched from the same host as the program. They catch a damaged or swapped download in transit, not a vendor host that was taken over.

## One account for a bot, several for a workspace (2026-12-04)

- **A bot's account** is its owner's row in `bot_engine` (`account_id`), which may name a workspace account. `bot.shared_account = 'everyone'` makes the owner the payer in every chat, so the bot's own engine and that account apply to whoever asks. No new table.
- **Only the owner** names a workspace account for a bot. Anyone else chooses among their own.
- **Several workspace accounts.** `use = 'workspace'` is the one in use (still one per workspace and engine), `workspace_extra` the spares. An account an administrator connected for the workspace is never one of their own.
- **No silent change of payer.** A spare is not taken when the one in use stops working, and a bot that names a signed-out workspace account is refused rather than run on the owner's own.
- **Known risk, said on the page:** a bot with code access can read the credential it runs on, so sharing an account with `everyone` (as with `owner_in_rooms`) trusts those who can chat with the bot.

## What bots still share (2026-12-04)

- **OMP** uses the account's folder for every bot on the account: its sign-in is in a database (`agent.db`) that cannot be shared by a link. Runs pass `--no-session`. Checked on 18.6.1 against a stand-in model: without it the prompt is saved under `sessions/` there; with it no file holds the prompt or the reply, and only OMP's databases are written. A run with code access can still write settings or extensions into that folder, which the account's other bots then read.
- **The server's own sign-in** (`serverLogin: allowed`, no account) is one CLI folder for every bot that uses it. Splitting it would split the sign-in.
- **The code folder** is a person's, not a bot's: a bot with code access sees the files, `CLAUDE.md` and project settings another bot of theirs left there.

## Backup accounts (2026-12-16)

A bot can list up to five other accounts of its engine, in order, for the person who pays (`bot_engine_fallback`). When a run ends on a limit (`quota`), the harness tells the accounts service (`setAccountExhausted`), which marks that account as resting until the reset time the engine gave, or for 30 minutes when it gave none or an implausible one (`engine_account_cooldown`; a rest is read by time and ends by itself). The turn is then run once more on the next account that is not resting. The same message, the same engine, nothing the person did again. Only after that does the existing engine fallback (a different engine) get its turn.

- **Only before any reply text went out.** After text, a second answer would repeat or contradict the first; the account is already resting, so the next message uses the next one.
- **A bot with no backups is not stopped by a rest.** The mark is a guess from the engine's words; with nowhere else to go, a run that may work is better than none. When backups are listed and every account rests, the run is refused as a limit that ends when the first of them does.
- **Whose accounts.** The list is the payer's own accounts, plus the workspace's when the payer owns the bot, of the bot's engine. It is checked when saved and again at every run: another person's account written into the table by other means is never used.
- **The session does not follow.** Each account has its own CLI folder, so the retry starts a new Claude Code session; the saved session of the first account is not read. The prompt and the history the pipeline builds are the same.
- **What a person sees.** The bot's account settings list the backups with the ones resting now; the AI limits page marks a resting account with when it is back; the run shows "Switched to <account>: <account> hit its limit" as a step. Labels only, never a secret or the engine's own words.
- **Not here.** A sign-in failure (`auth_required`) moves nothing: it needs the person. A budget stop ([budgets](../operations/budgets.md)) moves nothing either.

## When a sign-in ends

A run refused with a sign-in error reports its account (`setAccountRefused` in `chat/harness.ts`). The error alone proves little, because the same words appear in other failures, so whoever knows is asked and decides: the CLI's own status command for a sign-in kept in the account's folder (Codex, OMP, Pi); the provider for a token or a key (since 2026-12-26, `secret-check.ts`: a read that costs nothing, or for a Claude token the probe of the limits page). Only a clear refusal marks the account signed out. No network, a provider in trouble or a provider with nothing to ask (Cursor) leaves it as it is. A run whose secret is revoked or expired marks the account too: it never starts, so nothing else would. A person whose accounts for an engine are all signed out gets `auth_required`, never the server's own sign-in: having connected an account, they would not expect to spend someone else's subscription. **Try again** (`POST /api/engine-accounts/:id/check`) asks the CLI again, or puts a token or a key back to work so that the next run checks it.

**On the bot (2026-12-24).** `GET /api/bots/status` answers `signIn` for a bot whose engine is not signed in for the person who asks: the engine, and who can mend it (`connect` the person; `choose_account` the bot names a workspace account that stopped working; `owner` it runs on its owner's account; `computer` it runs on its owner's computer, where the engine signs in). `signInNeeds` in the accounts service makes the same choice as `forRun`, in a fixed number of reads. A token or a key that nobody could check after a refusal is still "active", so there the last run decides, until the account is tried again or another is connected. The web app shows a red mark on the bot, and the first press on it opens the sign-in of that engine; closing it opens the chat, and later presses open the chat at once until the app is loaded again. An account connected there becomes the person's default for the engine and takes the place of the one the bot named.

**The account just connected is the one in use (2026-12-26).** Until then a new account became an extra one while the default looked active, also when the provider had long refused it, so the new sign-in was never used. Connecting an account now makes it the person's default, and the one before stays as an extra. Someone who connects a spare or a backup picks the other one again with **Use this one**. The workspace's accounts keep their rule: a new one is a spare while the one in use works, because it changes what everyone is billed to.

**A guided Claude sign-in keeps only a whole token (2026-12-26).** `claude setup-token` draws its screen in pieces, and the first piece of the token already looked like one: a cut token was sealed and shown as connected, and every run on it was refused. The token is read once a character that cannot belong to it follows, or when the command ends.

## A key chosen for one bot (2026-12-26)

"Accounts this bot needs" puts a provider key in the run's environment (`envFor` in `modules/connections/service.ts`). The run still asked for an engine account, so a bot with its own Anthropic key was refused as not signed in, and with an account the CLI took the key while Zetta blamed the account. `keyPlace` in `engine-accounts/adapters.ts` now decides what such a key is for:

- It pays **first** where the engine can be billed to nothing else: its one provider (Claude Code, Codex, DeepSeek, Cursor), or the provider the model of Pi names.
- It pays **without an account** where the engine takes several providers and the key may be for the bot's tools (OMP, OpenCode, Hermes, Pi with no provider in the model).

Such a run belongs to no account: nothing is reported as refused or resting. Its CLI gets a folder of its own (`engine-accounts/bot-keys/<bot>` for Claude Code), except where the person has no account and the server's own sign-in is allowed: there it runs as before. A refused key shows as `signIn.fix: "choose_key"`, because connecting an account would mend nothing. Helper runs outside a chat turn do not get the key and still need an account.

**What a failed reply says (2026-12-24).** `runFailure` in `chat/harness.ts` decides what a failure was from what the engine itself reported, and reads its stderr only without a report: a tool that was refused (git, MCP, npm) is not a sign-in failure. The reply's `meta` carries the engine, its own code and one clean line of what it said (`chat/failure-reason.ts`: no credentials, addresses, folders or hidden characters; for a limit the code only). The web shows it as `[ENOENT] Claude Code could not answer` in the person's language, with a button to connect a disconnected engine. The code and the line are never in the reply's text, which goes to outside channels and is read again by bots. The server log has one `zetta:run failed` line for each.

## Consequences

- **The run's home folder is unchanged.** An account changes the credential and the CLI's own folder. Whether runs get a home of their own per person stays the host's choice (`ZETTA_HARNESS_HOME_ROOT`).
- Claude Code no longer finds host skills by itself on an account run; a picked one is installed in the run's plugin folder.
- A Claude Code session paused before an account was connected cannot be resumed after it: its file is in the other folder.
- A sign-in lives in the memory of the process that started it, and its state is polled. A restart forgets it.
- `serverLogin` is security policy and one value for the server: root's to change.
