# Workspace rules

Status: accepted, 2026-12-14.

A workspace's administrators decide what bots may do there, on top of the protections fixed in code (`approval-policy.ts`, `ask-first.ts`, `mail-policy.ts`, `phone-policy.ts`, `shared-bot-policy.ts`, the inbound policy, the egress switch). Rules are managed in **Studio > Rules** (administrators only) and checked by the server before each bot action.

## A rule

- **Effect**: `forbid`, `ask` or `permit`.
- **Description**: one sentence, shown to the bot when a rule refuses, on the approval card and in the Activity trail.
- **Condition**: data, never code. A tree of `all` / `any` / `not` over comparisons `{ fact, op, value }`:
  - facts: `tool`, `action_kind`, `started_by`, `bot`, `person`, `web_host`, `web_url`, `command`, `file_path`, `plugin`, `plugin_tool`, `recipient_domain`;
  - operators: `equals`, `in`, `starts_with`, `ends_with`, `matches_glob`. A choice fact (`tool`, `action_kind`, `started_by`) and an id (`bot`, `person`) take only `equals` and `in`;
  - text is compared without case; a pattern is a glob (`*`, `?`) matched without regular expressions;
  - at most 20 comparisons, 4 levels, 300 characters a value.
- **State**: `enabled` or `disabled`.

The format lives in `packages/core/src/workspace-rules.ts` (facts, operators, evaluation) and is checked with zod in `apps/server/src/modules/workspace-rules/condition.ts` when a rule is saved. A rule that does not pass is not saved.

## Precedence

1. Any matching `forbid` refuses. The bot is told the rule's description and that asking the person does not change it.
2. Otherwise a matching `ask` puts the action on the normal approval card, unless a matching `permit` is **more specific** than that ask: it makes more comparisons. A tie goes to the ask.
3. Otherwise the action continues as before.

A `permit` never opens what the fixed code refuses and never beats a `forbid`.

An action with several values of one fact (three recipients, a command with several programs) is checked once per value, and the strictest answer counts: `not recipient_domain ends_with company.example` means "any recipient outside company.example".

## Fail closed

- A fact the action has but the server cannot see is **unknown**: the page a browser click lands on, a shell command built at run time (`$(...)`, backquotes, `eval`, a variable as the program), an address with no readable domain, and what started the run for a connection through the egress gateway. A `forbid` or `ask` whose answer depends on an unknown fact refuses the action. A `permit` that depends on one is not applied.
- A stored rule that no longer reads as a rule refuses every action while it is enabled (a `permit` that no longer reads is skipped). The page lists it so an administrator can fix or delete it.
- A failure to read the rules refuses the action.

## The approval card

A card that holds a call a rule asks for carries the rule (`workspaceRules` in its patch). Such a card is answered once: "Always allow" is not offered and no remembered answer covers it, so an answer never outlives the rule. Approving runs the call; a `forbid` added since the card was made still refuses it then. The card keeps what started the run, so the rules read the same starter when Approve runs the calls.

## Where rules are checked

| Path                                                                                                                                     | Forbid  | Ask                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------- |
| A bot's `zetta:<kind>` blocks (`runTools` in chat/service.ts): plugins, MCP, browser, desktop, machines, memory, apps, every other block | refuses | card                                    |
| The computer tools inside a Claude Code run (computer/run-tools.ts)                                                                      | refuses | refuses (a run cannot show a card)      |
| Claude Code's own tools and the MCP servers bound into its run (workspace-rules/engine-hook.ts, below)                                   | refuses | refuses (a run cannot show a card)      |
| A workflow's tool step                                                                                                                   | refuses | refuses (the step cannot show the card) |
| A connection through the egress gateway (a person's computer or the admin proxy)                                                         | refuses | refuses                                 |

Not seen by rules: what other engines (Codex, Pi, OMP, OpenCode, Cursor, Hermes, DeepSeek, a remote AG-UI agent) do inside their own process, what a program started by an allowed call does, and network calls that do not use the egress gateway. Those stay under the engine's own permissions and the container's isolation.

`started_by` is `person` (a typed message or command), `routine`, `trigger` (a routine started by an outside event), `workflow`, `loop`, `bot` (a room), `inbound` (outside people) or `system` (a notice, a resumed or retried run, a memory job).

## Claude Code's own tools

A Claude Code run gets a `PreToolUse` hook when a rule could concern it. The hook sends the tool name and input to `POST /api/run-tools/rules` with a token that lives as long as the CLI process (`ZETTA_RULES_TOKEN`), and the server answers with the same evaluator. It denies when a matching rule forbids or asks, and when anything goes wrong: the server cannot be reached, it answers with an error, the token is not accepted, the hook crashes or times out.

**When it is added.** An enabled `forbid` or `ask` rule whose condition could be true for a shell, file, web or MCP call of this bot, person and starter (what only the call will tell counts as unknown). Otherwise the run is started as before and pays nothing. A rule added while a run is working counts from the next CLI process.

**Facts.**

| Claude Code tool                                | `tool`       | Other facts                                                                            |
| ----------------------------------------------- | ------------ | -------------------------------------------------------------------------------------- |
| Bash, Monitor                                   | `shell`      | `command`: the programs named in the command line. PowerShell and code: unknown        |
| Read, Glob, Grep                                | `file_read`  | `file_path`: the path, and what a link points to                                       |
| Write, Edit, NotebookEdit                       | `file_write` | `file_path`, the same way                                                              |
| WebFetch                                        | `web`        | `web_host`, `web_url`                                                                  |
| WebSearch                                       | `web`        | no address                                                                             |
| Artifact and the other tools that use claude.ai | `web`        | `web_host` claude.ai                                                                   |
| `mcp__server__tool`                             | `mcp`        | `plugin`, `plugin_tool`, `recipient_domain`, `action_kind`, as for a `zetta:mcp` block |
| `computer_read`, `computer_screenshot`          | `computer`   | (`computer_act` is checked by the tool itself)                                         |

`action_kind` is `none` for shell and file calls, as for saved machines: `rm` is not classified as a delete. Tools that only act inside the run (Agent, Skill, ToolSearch, the task list) are not asked about; the calls of a subagent are. A tool the server does not know has an unknown `tool`.

**What the run is given so the bot cannot switch it off.** The hook is part of the `--settings` argument and its script is one of its arguments, so there is no file to change. It is an exec-form hook, which `CLAUDE_CODE_SHELL_PREFIX` (the live output wrapper, in a folder the bot can write) does not wrap, with `onFailure: "block"`. The run also gets:

- `--setting-sources=`: no user, project or local settings file is read. A planted `disableAllHooks`, a second hook or an `env` block has no effect. This also means the person's own settings, the repository's project instructions and rules, and skills outside the run's plugin folder are not loaded.
- `--strict-mcp-config`: only the MCP servers Zetta binds. A planted stdio server would run a program before any tool call.
- In `--settings`, `env` values set empty for `CLAUDE_CODE_SIMPLE`, `CLAUDE_CODE_SAFE_MODE`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `LD_AUDIT` and `DYLD_INSERT_LIBRARIES`, and `disableSkillShellExecution`. The CLI applies `env` from its `.claude.json`, which the bot can write, to hooks too; the first two switch every hook off.
- The hook starts through `env -u` without the variables that load code into Node or Bun or set a proxy. On the host, Bun is told to ignore the `bunfig.toml` and `.env` of the folder it starts in.
- `CLAUDE_CODE_DISABLE_FILE_MENTIONS`: an `@/path` in the prompt or a later message would read the file with no tool call.
- `hooks` is taken out of the frontmatter of the bot's skills.

**Version.** `onFailure` needs Claude Code 2.1.295. The server asks the CLI (in a container, the image's) and refuses the run when it is older or does not say.

**The address.** The hook and the computer tools call back on a port of their own, on loopback, that answers `/api/run-tools/rules` and `/api/run-tools/mcp` and nothing else (`server-reach.ts`). How the run gets there:

| Where runs happen                                                       | Address in the run                                           | What a container can reach because of it                                    |
| ----------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------- |
| On this computer                                                        | `127.0.0.1`                                                  | (no container)                                                              |
| Linux, rootless Podman, `pasta`                                         | `127.0.0.1`, with `-T,<port>` added to the run's `--network` | that one port of the host's loopback                                        |
| Linux, `--network host`                                                 | `127.0.0.1`                                                  | nothing new: it shares the host's network                                   |
| Mac or Windows (Podman machine, Docker Desktop), any network but `none` | `host.containers.internal` or `host.docker.internal`         | nothing new: that name already leads to every loopback port of the computer |
| Linux bridge (rootful, or rootless Podman's), `slirp4netns`, `none`     | none                                                         | (nothing: every tool call of a run under rules is refused)                  |

`ZETTA_INTERNAL_URL`, when set, is used instead, and no network is changed; it must lead to the process running the turn. In the last row the Rules page and the refusal say why. pasta's `--map-host-loopback` is not used: it opens every port the host listens on.

**What a bot with a shell can still do.** A program named in an allowed command is not inspected: a script it wrote, `python -c`, `make`, a nested `claude` or `codex`, a shell function or alias from a startup file that redefines a name. `command` rules say nothing about the files or hosts a shell command touches: `file_path` and `web_host` rules apply to the file and web tools only. On the host (no container) the bot runs as the server's user, so it can change the CLI itself; only the container keeps the hook out of its reach. Managed Claude Code settings of an organization that set `disableAllHooks` or `allowManagedHooksOnly` would turn the hook off.

**Bots on their owner's computer** (modules/chat/device-engine.ts): the computer accepts no `--settings`, so their calls cannot be checked. When a rule could concern the run, it is started with no built-in tool and no MCP server.

## Audit

Every refusal and every hold by a rule writes an `audit_event` row of kind `workspace_rule` (`denied` or `held`) with `rule_id` and `rule_description`; adding, changing, switching and deleting a rule writes one too. Studio > Activity shows the rule's description under the event.

## Cache

Each process keeps a workspace's enabled rules for 5 seconds, as the settings do. A change made through a process drops its cache at once; another process sees it within 5 seconds.

## Storage

Table `zetta.workspace_rule` (migration `20261214235502_workspace_rules`), with the workspace wall (row-level security) like every workspace table. The same migration adds `rule_id` and `rule_description` to `audit_event`.
