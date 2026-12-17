# Runtime modes: with or without Docker, on Linux, macOS and Windows

Zetta runs the same product on all three operating systems and with or without Docker. Docker is an _extra_ isolation layer, never a requirement.

|                                                                        | Host mode (default)                                                                                                                                                                                                        | Docker mode (`ZETTA_HARNESS_RUNTIME=docker`, `ZETTA_BROWSER_RUNTIME=docker`)                      |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Product isolation (users, bots, memory, connections, files, snapshots) | Enforced in the server and database; proven by the cross-user matrix                                                                                                                                                       | Same                                                                                              |
| Harness login                                                          | Each person's own [agent account](agent-accounts.md); with none, the server OS user's own CLI logins while `serverLogin` allows it (`ZETTA_HARNESS_HOME_ROOT` gives each person a home folder of their own)                | Per-user home mounted into a throwaway container                                                  |
| OS isolation of CLI runs                                               | None beyond a throwaway empty working directory, minimal environment, own process tree, deadline, output cap, concurrency limits                                                                                           | Non-root, read-only root, no capabilities, resource limits, no host mounts except the user's home |
| A run without code access (bot's switch off, background work)          | Claude Code and Hermes restrict their tools; Pi starts with no tools; OMP and DeepSeek do not run (a fallback engine takes over). Codex can still read files of the server's user, without writing or reaching the network | The container confines every engine                                                               |
| Browser                                                                | Playwright Chromium on the host with a per-user profile                                                                                                                                                                    | Chromium in a container with a per-user profile volume                                            |
| Code access once Zetta is open to the network                          | Off, unless an administrator explicitly saves `codeAccess` as On to accept the risk (the CLI would run as the server's own OS user, next to every member's files and tokens)                                               | The setting `codeAccess` decides (on by default)                                                  |
| Code access in a bot someone else shared                               | Never: the asker's workspace is not given to another person's bot                                                                                                                                                          | Never                                                                                             |
| A bot someone else owns, in your chat or room                          | Cannot change your bots or use your MCP servers, GitHub token, browser, computers or machines; its writes are cards. Beside it your own bots run no code                                                                   | Same                                                                                              |
| Shared bots using someone else's key                                   | Refused (the key would run under another user's instructions on the host)                                                                                                                                                  | Allowed                                                                                           |
| Best for                                                               | A single person or a trusted team on one machine                                                                                                                                                                           | Teams that do not fully trust each other's bots                                                   |

Platform notes: process trees are killed with a process group on POSIX and `taskkill /T` on Windows; Windows additionally passes `USERPROFILE`, `APPDATA`, `LOCALAPPDATA` and `SystemRoot`. Harness CLIs must exist on the server's `PATH` (Windows `.cmd` shims work through `Bun.which`). The Linux-only journal-store fixtures are skipped elsewhere. Desktop control through Cua Spaces is optional and follows Cua's own platform support. CI (`.github/workflows/ci.yml`) runs the unit suites on all three systems and the database-backed suites on Linux.

## A server for many organizations (`ZETTA_MODE=app`)

The same server and database, set for organizations that do not trust each other ([workspaces](workspace-people.md)). Leave `ZETTA_MODE` unset (or `local`) for a server of your own.

|                                | `local` (default)                                       | `app`                                                                             |
| ------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------- |
| The wall between workspaces    | Held by the database for every query the app makes      | The same                                                                          |
| Work that names no workspace   | Runs in the first workspace                             | Sees no workspace's rows and writes none                                          |
| The database role              | A role that skips the wall is reported at start         | The server does not start with one                                                |
| Where bots run                 | Host or container, as `ZETTA_HARNESS_RUNTIME` says      | Only in a container (`ZETTA_HARNESS_RUNTIME=docker`), never on the host's network |
| A person with no agent account | The server's own sign-in, while `serverLogin` allows it | Never: their own account, or the workspace's                                      |

Every query of the app runs as the role `zetta_app`, which the migrations create and give to the login that runs them: the pool switches to it on each connection, so the wall holds also where the login is a superuser. Point `ZETTA_HARNESS_NETWORK` at a network of its own with no route to the database.

## Desktop computers ("VMs")

`ZETTA_DESKTOP_RUNTIME=docker` gives every user a persistent Linux computer, and bots can ask for more. Build the image once:

```
docker build -t zetta-desktop:latest docker/desktop
```

Each VM is one container: Debian, TigerVNC's X server, XFCE (panel, menu, terminal, file manager), Chromium and [cua-spacesd](https://github.com/trycua/cua/tree/main/libs/cua-spacesd).

- **Drivers.** A VM is driven by one of two tools. `cua` is the default. adding `agent-desktop` to the setting `vmDrivers` (Studio > Server settings > Computers; no restart) also offers [agent-desktop](https://github.com/vercel-labs/agent-desktop) (v1.1.0, pinned in the image): the person picks it per computer in Studio > Computer (only while the computer is stopped), and it runs a CLI command inside the container for each step, so spacesd is not used for that computer. Rebuild the image after pulling: an older image has no agent-desktop, and a started VM is recreated on its next start when its image changed (its home volume is kept).
- **Systems.** Debian 13 is the default. adding `ubuntu` to the setting `vmOs` (Studio > Server settings > Computers) also offers **Ubuntu 24.04**, picked per computer when it is created (the system cannot change afterwards, because the home volume belongs to it). The Ubuntu image is a desktop with a terminal and **no browser**, because Ubuntu ships Chromium only as a snap, which does not run in a container; navigation and sign-in fills are refused there (`UNSUPPORTED`). Build it from the same Dockerfile and name it with `ZETTA_VM_IMAGE_UBUNTU` (default `zetta-desktop-ubuntu:latest`):

  ```
  docker build -t zetta-desktop-ubuntu:latest --build-arg BASE_IMAGE=ubuntu:24.04 --build-arg BROWSER=none docker/desktop
  ```

  Windows and macOS appear in the list in Studio but cannot be created: a Linux container cannot run them. macOS is only possible as the server's own desktop, which Zetta does not drive.

- **Persistence.** The `zetta-vm-<id>` container and the volume of the same name, mounted at `/home/agent`, persist. Chromium sign-ins survive the 15-minute idle stop. Deleting a VM in Studio > Computer destroys both.
- **Control channel.**
  - The server drives the desktop through spacesd's MCP endpoint, published on `127.0.0.1` only.
  - Each start uses a fresh bearer token, written to a 0644 file inside a 0700 directory under `ZETTA_VM_TOKEN_ROOT` (default `.zetta-vm/`) and mounted read-only.
  - The browser never sees the token.
- **Screen (VNC).**
  - TigerVNC serves the X display on port 5900, also published on `127.0.0.1` only, with a fresh 8-character password per start (the `vncpass` file next to the token).
  - The web app (noVNC) asks for a one-time, 30-second ticket (`POST /api/computer/vms/:id/vnc-ticket`) and opens the WebSocket `/api/computer/vms/:id/vnc?ticket=…`; the Origin must be a trusted one.
  - The server answers the VNC password challenge itself and offers the browser "no authentication", so the password never reaches it. People and bots share one screen, mouse and keyboard.
  - A connected viewer keeps its VM from the idle stop. The console (a dialog from Studio > Computer or a bot's chat card, or its own window at `/computer/<id>`) has Take over / Hand back, "Paste text on the computer" and a keyboard layout picker.
  - Paste types the text into the focused window with `xdotool` (`POST /api/computer/vms/:id/paste`); the layout is set with `setxkbmap` from an allowlist (`POST /api/computer/vms/:id/keyboard`). Both run through the container CLI's `exec`, never a shell.
- **Installing software.** There is no root in a VM (no capabilities, no-new-privileges). Install per user under the home volume, which survives stops and image updates. For example, Google Chrome:
  `wget https://dl.google.com/linux/direct/google-chrome-stable_current_arm64.deb` (or `_amd64`), then `dpkg-deb -x google-chrome-*.deb ~/.local/opt/google-chrome` and `~/.local/opt/google-chrome/opt/google/chrome/google-chrome --no-sandbox`.
- **Memory.** Plan about 1 GB per running VM on top of other containers. Podman's default 2 GB machine fits one VM at most: raise it with `podman machine set --memory 6144` (machine stopped).
- **Who gets which VM.**
  - Every user has a default VM, created on first use.
  - A bot can propose an extra one (`zetta:create_vm`), and it exists only after the user approves it.
  - When a bot starts using a computer, the chat shows a live card. The user can watch it and click or type along, or take over (bots pause) and hand back.
- **Limits.** Defaults: 4 VMs per user, 2 running per user, 6 running in total, 2 GB and 2 CPUs each. Change the three counts in Studio > Server settings > Computers (`vmMaxPerUser`, `vmMaxRunningPerUser`, `vmMaxRunning`; they apply to the next start or create, a lowered limit never stops a running computer). The size and image are host settings: `ZETTA_VM_MEMORY`, `ZETTA_VM_CPUS` and `ZETTA_VM_IMAGE`.
- **Isolation.**
  - Containers drop every capability.
  - `ZETTA_VM_RUNTIME=runsc` runs them under gVisor.
  - Chromium runs with `--no-sandbox` because the container is the boundary.
  - Navigation the bot asks for is checked against the public-address policy, but pages can still reach any address. To block private ranges and cloud metadata, attach VMs to a dedicated network (`ZETTA_VM_NETWORK`) and add host firewall rules for it.
- **Podman.** Set `ZETTA_DOCKER_BIN` to the podman binary and `ZETTA_VM_IMAGE=localhost/zetta-desktop:latest`.
- **Tests.** The real-container suite is `ZETTA_VM_TEST=1 bun test src/modules/computer/vm-docker.test.ts`.

## Android phones

A computer can be an Android phone: an emulator in a container, driven with `adb`, that a bot taps and swipes and a person can watch and take over. It needs a **Linux server with KVM** (`/dev/kvm`); Docker Desktop on a Mac or Windows cannot run it, and the list of systems says so, with the reason, instead of offering it.

1. Build the image once, on that server (the licences are Google's, so you accept them in the command): `docker build -t zetta-android:latest --build-arg ANDROID_ACCEPT_LICENSES=yes --build-arg CMDLINE_TOOLS_SHA256=<sha256 of the command-line tools zip, from Google's download page> docker/android`. `ZETTA_VM_IMAGE_ANDROID` names another image.
2. Turn the system on: in Studio, Settings, add `android` to the systems a new computer can use (`vmOs`, or `ZETTA_VM_OS`). The people who may use it follow the same organization narrowing as the other systems.
3. Tune it with the settings `androidMaxRunningPerUser` (one by default; an emulator is heavy), `androidMemoryMb` (4 GB) and `androidCpus` (2). The general limits on running computers (`vmMaxRunningPerUser`, `vmMaxRunning`) still apply to phones.

What is different from a desktop container: it is given the one device `/dev/kvm` and the group that owns it (`--device`, `--group-add`), and nothing else loosened (no capabilities, `no-new-privileges`, the same limits). It ignores `ZETTA_VM_RUNTIME`: a sandboxed runtime such as gVisor cannot pass KVM through, so a phone always runs on the engine's default runtime. It publishes no port; the server runs `docker exec <phone> adb ...`, so there is nothing to reach from outside. Its state (apps, data) is on a volume of its own and survives a stop. The first boot takes a minute or two.

The isolation probe (`scripts/execution-isolation-probe.test.ts`) covers the harness sandbox, not this container: a phone's boundary is the container plus KVM, which is a smaller guarantee than gVisor gives a desktop. Do not give phones to people you would not give a container with a hypervisor device. iOS is not offered: it would need a Mac host and `xcrun simctl` through the `local` target.

## Web dev server: Node, not Bun

The web dev server runs on Node even though the repo runs package scripts on Bun (`[run] bun = true` in `bunfig.toml`). On Bun 1.3, a WebSocket through Vite's `/api` proxy (`ws: true`, used by `/api/voice/socket`) never opens: `node:http` gives the proxy the 101 answer as a `response` instead of an `upgrade` event, and writes to a server-side upgrade socket do not reach the client either, so a TCP-pipe plugin does not help (oven-sh/bun#10441, #28396, #43342; fixed on Bun main in July 2026 and released in 1.4). `bun run`'s `node` shim made `vp` start Vite on Bun, so `apps/web` `dev` and `start` run `vite/dev.ts`, which drops the shim from `PATH` and starts `vp dev` on the real Node. `bun run dev`, `dev:web` and `dev:desktop` all go through it, and `dev:portless` already used Node. Production is not affected: the web container (nginx) forwards `/api` upgrades. Once the repo needs Bun 1.4 or newer, the script can go back to `vp dev`.
