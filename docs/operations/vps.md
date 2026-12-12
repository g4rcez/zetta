# A server of your own: Arch Linux on a VPS

`packages/infra` sets up Zetta on an Arch Linux server and keeps it updated over SSH. Zetta runs natively under systemd, with its own Postgres and Caddy for HTTPS. It is sized for a small machine (1 vCPU, 4 GB of RAM).

This is the kind of infra named `vps`: everything on one host. Its code is in `packages/infra/src/vps`. Other kinds get a folder of their own beside it, and share `packages/infra/src/core` (SSH, the remote scripts, the release build).

```
Internet ─► Caddy :80/:443 ─► 127.0.0.1:3000  zetta.service (one program)
                                                ├─ the web app and /api
                                                ├─ Postgres over its Unix socket (no TCP port)
                                                └─ bot runs: one rootless Podman container each
```

For an install with containers on one computer, use the [installer](../../README.md#install) instead.

## What you need

- A server with Arch Linux (x86_64 or aarch64), root access over SSH (password or key), 4 GB of RAM and 15 GB of free disk.
- A domain whose A record (and AAAA, if the server has IPv6) points at the server.
- Ports 80 and 443 open in your provider's firewall, if it has one.
- No user named `zetta` on the server. Zetta creates that name as its service account, with the home `/var/lib/zetta` and no login. `bootstrap` stops before it changes anything when the name belongs to another account.
- On your computer: `git`, `ssh`, `rsync`, `tar`, an SSH key pair (`ssh-keygen -t ed25519`), and one of:
  - this repository and [Bun](https://bun.sh), for the `bun run infra` commands below;
  - the `zetta` program alone, [without the repository](#without-the-repository-the-zetta-program).

## First time

1. Write `packages/infra/.env.production`. Git ignores it.

   ```
   DEPLOY_HOST=203.0.113.7
   DEPLOY_DOMAIN=zetta.example.com
   # DEPLOY_SSH_KEY=~/.ssh/zetta          (default: what ssh would use, with ~/.ssh/id_ed25519.pub installed)
   # DEPLOY_SSH_USER=deploy               (your admin user on the server)
   # DEPLOY_SSH_PORT=22
   # DEPLOY_ACME_EMAIL=you@example.com    (certificate notices)
   ```

2. Prepare the server. The first run logs in as root, creates your admin user, and closes root and password login after it has proven that the new login works. Keep your provider's web console as a way back in.

   ```
   bun run infra bootstrap
   ```

   If it says the kernel was upgraded, restart the server (`bun run infra ssh`, then `sudo reboot`) and run it again. It is safe to run any number of times: a second run changes nothing.

3. Store the connection key in your password manager. It is generated on the server, and without it a restored database cannot open the saved connections.

   ```
   bun run infra secrets backup
   ```

4. Deploy:

   ```
   bun run infra deploy
   ```

5. Open `https://<your domain>` right away. Paste the setup key (`bun run infra secrets setup-key`). At **Who can reach Zetta?** choose **Open to my network** with `https://<your domain>` as the public address, create your account, and then restart:

   ```
   bun run infra restart
   ```

   The setting matters on a public server. Left on **Only this computer**, Zetta trusts the machine it runs on, which is wrong behind a public address.

6. Connect your subscription: **Studio > Accounts**, under Claude Code, Codex or Pi, **Connect my account**, then **Sign in with your Claude subscription** or **Sign in with your ChatGPT plan**. Each person you invite does the same for theirs.

## Whose account bots run on

Each person's bots run on their own subscription or key, connected in **Studio > Accounts**; no sign-in is shared by everyone. An owner or an administrator can also connect one account for the whole workspace, for people who have none. The guide is [agent-accounts.md](agent-accounts.md).

## Where bot runs happen

`sandbox` in `packages/infra/environments/production.ts` decides it, and `bootstrap` applies it.

- **`"podman"`** (the default). Each run happens in a throwaway rootless container built from `docker/harness`, which holds Claude Code, Codex and Pi. It gets 1 GB of memory, one CPU, a network of its own (`pasta`) and, of the server's files, only the folders of that run: another person's account is not there. It cannot reach Zetta or Postgres. This is what makes accounts safe for more than one person.
- **`"host"`.** A run is a process of the `zetta` user, which owns Zetta's files and database. It uses less disk and memory, and fits one person: with two or more, agent accounts are closed. `bun run infra login <agent>` signs the server's own user in, and everyone without an account runs on that.

Letting bots run commands on code is a separate switch: once Zetta is open to the network, turn on **Bots may run code** in Studio > Server settings (see [runtime modes](runtime-modes.md)). In the `host` sandbox do this only when you trust everyone who can talk to your bots.

A sign-in can also be made from your computer for one person, in the `podman` sandbox:

```
bun run infra login claude --account <user id>
```

The ids: `bun run infra ssh`, then `sudo -u postgres psql -d zetta -c 'select id, email from zetta."user"'`.

**The bot image** is built by `bootstrap`, not by `deploy`. After an update that changes the agent versions, run `bootstrap` and then `deploy`.

**Pi** signs in only from Studio > Accounts, since it asks which plan; `infra login pi` says so. On the server itself it is installed from its checked release, because the distribution's Node is too old for its package.

**A server that ran the `host` sandbox before** changes with the next `bootstrap`. The sign-in made there with `infra login` is no longer used by bot runs: each person connects an account in Studio > Accounts.

## Settings for 4 GB

Set these once, in the web app:

| Where                    | Setting                      | Value |
| ------------------------ | ---------------------------- | ----- |
| Studio > Decisions       | Decision model (Laya), ~2 GB | Off   |
| Studio > Server settings | Bot runs at once, in total   | 2     |
| Studio > Server settings | Bot runs at once, per person | 2     |
| Studio > Server settings | Room turns at once           | 1     |

A run's container may take up to 1 GB, so two at once is what 4 GB holds. The bot image takes about 1 GB of disk.

Desktop computers and bot browsers in containers do not fit on a machine of this size.

## What is on the server

| What       | Where                                                                                                                             |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Code       | `/srv/zetta/releases/<time>-<commit>`; `/srv/zetta/current` points at the running one                                             |
| A release  | `zetta-server` (the server as one program), `web/` (the web app it serves) and `node_modules/` (native packages)                  |
| Data       | `/var/lib/zetta` (files, agent sign-ins, model downloads) and the database `zetta`                                                |
| Settings   | `/etc/zetta/zetta.env`, written by `bootstrap`                                                                                    |
| Secrets    | `/etc/zetta/secrets.env`, generated once, readable by root only                                                                   |
| Services   | `zetta`, `zetta-updater`, `postgresql`, `caddy`, `sshguard`, `zetta-backup.timer`; the firewall rules are in `/etc/nftables.conf` |
| Open ports | SSH, 80 and 443. Zetta listens on `127.0.0.1` and Postgres on its socket only                                                     |
| Users      | your admin user (sudo without a password, so guard its key) and `zetta`, which runs the server and cannot log in                  |

## Day to day

| Command                                | Does                                                       |
| -------------------------------------- | ---------------------------------------------------------- |
| `bun run infra deploy`                 | Release the current commit (`--ref <git ref>` for another) |
| `bun run infra deploy --repo <source>` | Release from another clone (a folder) or a repository URL  |
| `bun run infra update` (`--check`)     | Release the newest published code (see below)              |
| `bun run infra status`                 | Services, health, memory, disk, releases, backups          |
| `bun run infra db status`              | The database, and what in it needs attention (see below)   |
| `bun run infra logs -f` (`--all`)      | Follow the log (with Caddy and Postgres)                   |
| `bun run infra rollback` (`--to <id>`) | Run an earlier release                                     |
| `bun run infra restart`                | Restart and wait until it answers                          |
| `bun run infra migrate`                | Apply waiting migrations of the running release            |
| `bun run infra backup` / `backup pull` | Back up now / download the newest backup                   |
| `bun run infra login <agent>`          | Sign an agent CLI in from your computer (see above)        |
| `bun run infra ssh`                    | A shell on the server                                      |

`--dry-run` prints what any command would send, without connecting.

## Updating

A VPS has no git clone of Zetta. Each release is a folder in `/srv/zetta/releases` that holds a build of one commit, and `/srv/zetta/current` points at the one that runs. Every release also records where its code came from (GitHub, a clone, or another address) in its `release.env`.

`update` installs the newest commit of the `main` branch of `https://github.com/g4rcez/zetta.git`, a public repository, whether or not you run it in a clone. `deploy` installs the code you have: the commit of your clone, or the version the `zetta` program was built from. `--ref` and `--repo` name another branch or repository, for `update` as for a deploy.

```
bun run infra update --check       # says what an update would do, and changes nothing
bun run infra update               # builds and releases it, as a deploy does
```

Where the build happens depends on where you type the command. `update --env <name>` from your computer builds there and uploads the release over SSH. The **Update** page of the app and `zetta update` typed on the server build on the server, in `/srv/zetta/updater/build`.

Before it builds anything, an update asks GitHub for the newest commit and compares it with the release that runs. There are three answers, and the **Update** page, `update --check` and `status` say them in the same words:

- **Install**: the newest commit is not the one that runs. For example: "Update now installs commit abc1234 (2026-12-10) of GitHub main. This server runs def5678 (2026-12-08)."
- **Up to date**: the server runs the newest commit. The update says so and stops, and builds nothing.
- **Refused**: the date of the newest commit is older than the date of the one that runs. An update never goes back, because migrations are not undone and older code would meet a newer database. This happens when the server runs a release you deployed from your clone that is newer than GitHub `main`. When either date is not known, the update goes on.

Two ways forward from a refusal: push your commits to GitHub `main` and update, or deploy your clone again with `deploy`. To install older code on purpose, use `deploy --ref <git ref>`. The refusal prints the command that fits (`deploy` when the server runs a build of your clone, `deploy --ref <git ref>` otherwise). `deploy` stops before it touches the server when your clone has changes to tracked files that are not committed, because the release is built from the commit and would leave them out; untracked files do not count.

On the server itself:

```
zetta update --check               # the same sentence as above; a refusal is information, so it ends with status 0
zetta update                       # a refusal or "up to date" builds nothing (status 1 and 0); an update prints each step as it ends
zetta status                       # units, health, memory, disk, releases and backups, then how the last update went, then what an update would do now
```

An update that does not finish prints the reason and its code, the path of the log, and the last 10 lines of it. One that finishes prints `Zetta is updated: <from> -> <to> (<time>).`

`zetta status` ends with a `== Last update` block: the outcome, the reason when nothing was installed, the commits before and after, when it finished, how long it took, each step with its time, and the log file. From your computer, `bun run infra status` reads the same block from the server over SSH; it says so when no update has run through the updater yet, or when the record cannot be read.

A release made from your computer (`deploy`, or `update --env <name>`) does not go through the updater, which restarts at the end of it. When it starts again, it compares the running commit with the one the last result ended on and, if they differ, records one result, "deployed from a computer", so the page and `status` do not keep showing an older result. A server that has no result yet (its first deploy) gets none.

## Updating from the app

The server runs its own updater, so the **Update** page of the app can check for a newer version and install it with **Update now**, like any other install of Zetta ([upgrade.md](upgrade.md)). It is the unit `zetta-updater`:

- every release holds the `zetta` program of the same commit (`/srv/zetta/current/zetta`), and the unit runs it as your admin user, the one that owns the releases and has `sudo` without a password. That is the same trust a deploy over SSH has;
- it reports to Zetta on this machine every 10 seconds with a token that `bootstrap` generated in `/etc/zetta/secrets.env` (`ZETTA_LAUNCHER_TOKEN`), and Zetta answers with at most one request, "check" or "update";
- **Update now** does what `update` does, with the server in the place of your computer: it fetches the newest `main`, builds the release in `/srv/zetta/updater/build` (on the disk, not in memory), backs up, migrates, switches, and goes back to the earlier release if the new one does not answer. The output is in `/srv/zetta/updater/updater.log` and in `journalctl -u zetta-updater`;
- the build runs at low priority and is throttled past 2 GB of memory, so Zetta keeps answering while it works. It needs about 3 GB of memory and swap together (the default swap of `bootstrap` counts); a smaller server refuses before it fetches anything and says to update from your computer instead;
- before you press it, the page says what **Update now** will do (install a commit, nothing because the server is up to date, or a refusal with the commands that get past it, as described under Updating). The updater works that out after each check and after each update, not on every report, so **Check for updates** refreshes it;
- while an update runs, the page lists its steps as they end, each with its time. When it ends, the page shows the outcome, the reason when nothing was installed, each step with its time, the end of the log (the last 60 lines, with secrets removed) and the path of the whole log on the server;
- the page that started an update reloads itself once when a new build is running. Every other tab that was open before the update shows "A new version of Zetta is running. Reload to use it." with a **Reload** button, and does not reload by itself. A failed or unchanged update reloads nothing;
- on the server itself, `zetta update`, `zetta update --check` and `zetta status` do the same in the foreground, as the admin user (`sudo -u <admin> -H zetta update`); `zetta infra update --env <name>` from your computer still works and builds there.

A server set up before this existed needs `bootstrap` (new unit, token and settings; it restarts Zetta once) and then `deploy` (the first release that holds the program). The first deploy starts the updater. If the **Update** page says the updater is not running, `sudo systemctl start zetta-updater` starts it, and `journalctl -u zetta-updater` says why when it will not. A rollback to a release made before this existed leaves the updater without a program until the next deploy.

`update` changes Zetta only. `bootstrap` is what applies the settings of the server and the pinned versions of Bun and the agent CLIs; run it after updating the `zetta` program or your clone.

## The database

`db status` reads the database on the server (Postgres has no port to ask from anywhere else) and changes nothing:

- the service, version, extensions, size, and how full the disk is;
- connections in use, and the oldest open transaction;
- migrations waiting for the running release;
- how much is read from memory, deadlocks and queries that spill to disk;
- the eight largest tables, with their dead rows and last vacuum;
- the newest backup and whether the nightly timer runs.

A line that starts with `PROBLEM:` names something to fix, and the command then ends with a status other than 0, so a scheduled check can alert on it. It reports: a disk over 90% full, over 85% of the connections in use, a transaction open for more than 15 minutes, the app role left as a superuser, waiting migrations, checksum failures, invalid indexes, transaction ids running out, a newest backup older than 30 hours, and a nightly backup that failed.

## What a deploy does

1. Builds **on your computer**, from the commit only: the server as one program for the server's system (x86_64 or aarch64, whatever your computer is), and the web app. Uncommitted work and local `.env` files never ship, and the landing page is not deployed.
2. Uploads the release: the program, the web app and a short list of packages. Those are the few with a native part (the local models, the playground bundler, the browser driver); they are installed on the server, and a release that lists the same ones shares the files of the running release.
3. When migrations are waiting: stops Zetta, takes a backup, applies them, and starts Zetta again. The database role is a superuser only while the migrator runs. A migration that fails is rolled back, and the earlier release keeps running.
4. Switches to the new release and waits for it to answer. If it does not, the earlier release comes back and the new one is set aside.
5. Keeps the newest five releases.

A rollback changes the code only: migrations are not undone.

### One program

The unit runs `/srv/zetta/current/zetta-server` and nothing else. The program holds the server, its settings schema and every migration, and it serves the web app from `web/`. No source code and no install of the whole dependency tree reach the server, so a deploy is short and a release is small. `zetta-server migrate` is what applies migrations. Bun stays on the server for the agent CLIs and for installing the native packages.

A release made before this (one without `zetta-server`) cannot run under the unit, so `rollback` and `restart` refuse it and say so. On a server set up earlier, run `bootstrap` and then `deploy`: `bootstrap` writes the new unit and leaves the running release alone, and `deploy` stops with "run bootstrap" when the unit is still the old one. Do both in one sitting, because the old release cannot start again after a reboot in between.

## Backups and restore

A backup is a folder with the database (`database.dump`) and the files (`files.tar.gz`, without model downloads). One is taken every night at 04:00 UTC and one before every migration. The server keeps seven of each kind under `/var/backups/zetta`. They are on the same disk as Zetta, so download one regularly:

```
bun run infra backup pull          # into ~/zetta-backups/production
```

To restore, on the server:

```
sudo zetta-restore /var/backups/zetta/scheduled/<time>
```

It backs up the current state first, replaces the database and writes the files back over the current ones.

**On a new server:** run `bootstrap` and `deploy`, replace `ZETTA_CONNECTION_KEY` in `/etc/zetta/secrets.env` with the stored one, copy the backup folder to the server, and run `zetta-restore` on it.

## Updating the system

`sudo pacman -Syu` as usual, and restart after a kernel upgrade. A pacman hook stops an upgrade that would move Postgres to a new major version, because the new server cannot open the old data folder. To update everything else meanwhile:

```
sudo pacman -Syu --ignore postgresql,postgresql-libs,pgvector
```

### A Postgres major upgrade

1. On your computer: stop Zetta, back up and download the backup.

   ```
   bun run infra ssh          # then: sudo systemctl stop zetta
   bun run infra backup
   bun run infra backup pull
   ```

2. On the server, upgrade with the hook set aside, and keep the old data folder:

   ```
   sudo systemctl stop postgresql
   sudo mv /etc/pacman.d/hooks/00-zetta-postgres-major.hook /root/
   sudo pacman -Syu
   sudo mv /var/lib/postgres/data /var/lib/postgres/data-old
   ```

3. `bun run infra bootstrap` creates a new database cluster and puts the hook back. Then restore the backup of step 1 with `sudo zetta-restore <folder>`.
4. When Zetta works, remove `/var/lib/postgres/data-old`.

## Without the repository: the `zetta` program

`zetta` is one file that holds these commands, with no clone of the repository and no Bun on your computer. Build it once from a clone, then copy it to any computer of the same system:

```
bun run compile:cli                       # writes apps/cli/dist/zetta-<system>
bun run compile:cli --target bun-linux-x64
```

Every command of this guide is the same with `zetta infra` in place of `bun run infra`:

```
zetta infra bootstrap
zetta infra deploy
zetta infra status
```

The everyday ones are also commands of `zetta` itself:

```
zetta update
zetta status
zetta db status
```

What differs outside a clone:

- **The values** are in `~/.config/zetta/infra/.env.production` (or under `$XDG_CONFIG_HOME`), with the same names as above. Create the file with mode 600.
- **The code** of a deploy is fetched from `https://github.com/g4rcez/zetta.git`, at the commit the program was built from (`zetta version` shows it). `--ref main` takes the newest code, and `--repo <URL>` another repository. The build still happens on your computer, with the program itself in the place of Bun.
- **The versions** a server gets (Bun, the agent CLIs) are the ones pinned when the program was built.
- **The environments** are the ones in `packages/infra/environments` when the program was built.

Run inside a clone, `zetta` reads the clone, exactly as `bun run infra` does.

## Another environment

Add `packages/infra/environments/<name>.ts` (copy `production.ts`), list it in `packages/infra/environments/index.ts`, and write `packages/infra/.env.<name>`. Then pass `--env <name>` to any command. Each environment is its own server.

## When something is wrong

- **No certificate, or the site does not answer:** check that the domain points at the server and that ports 80 and 443 are open, then `bun run infra logs --all`.
- **`bootstrap` stops at "a user named zetta already exists":** a login account has the name of the service account. Move its work to another user, then remove or rename it (`sudo userdel zetta`, or `sudo usermod -l <new name> zetta`), and run `bootstrap` again.
- **SSH refuses you after several tries:** `sshguard` blocks an address for a while after repeated failures. Wait, or use the provider's web console.
- **A deploy failed:** the output ends with the server's log. The earlier release is still running; `bun run infra status` shows it.
- **A deploy stops at "the zetta unit is from an older version":** run `bun run infra bootstrap`, then deploy again.
