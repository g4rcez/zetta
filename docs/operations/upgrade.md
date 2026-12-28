# Updating Zetta

Zetta has no release numbers. A version is the commit the server was built from, and the day of that commit. Studio > Overview and the foot of Preferences show it as `Version 54121d6 · 2026-11-10`, so a bug report can name its build.

## How to update

**From the app.** Open **Update** (the quiet link at the foot of the sidebar, or the Catch up card). **Check for updates** reads the changelog and asks git on the host whether the branch has a newer commit. **Update now** pulls the newest code and rebuilds Zetta the way the installer does, then the page reconnects by itself and asks you to reload it. This needs the `zetta` program that the installer sets up, running on the computer. If it is not running, the page says "The zetta program is not running on this server" and shows the command below instead. On a VPS the updater is the `zetta-updater` unit of the server ([vps.md](vps.md#updating-from-the-app)).

**From a terminal.** On the computer where Zetta is installed, `zetta update` does the same in the foreground, and `zetta update --check` only compares. `zetta status` shows the folder, the version, whether the updater is on and the containers; `zetta stop` stops the containers (the data stays) and the updater, and keeps the updater from starting at boot; `zetta start` starts them again together with the updater. `zetta restore` puts back the database snapshot an update took ([below](#snapshot-before-an-update-and-restore)). `zetta service remove` takes only the updater out of the computer's services and leaves Zetta running. These work on the folder in `ZETTA_DIR` (default `~/zetta`). For a server over SSH use `zetta infra <command>`; a computer that has no Zetta installed in that folder gets the SSH commands from `zetta update` and `zetta status` too.

**With the installer.** Run it again, on the computer where Zetta is installed:

```bash
curl -fsSL https://zettabot.app/install | bash
```

It pulls the new code, keeps your `.env` files (their secrets protect what is already stored), rebuilds the images, restarts the containers and waits until Zetta answers. Your data stays on two volumes and is not touched: `zetta_postgres_data` (the database) and `zetta_data` (the files bots and people store, the bots' code folders, model downloads and the agent sign-ins). Zetta is unavailable for a minute while it rebuilds.

**The first update that adds `zetta_data`.** Older installs kept those files inside the server container, so every rebuild erased them. When the installer finds a running server and no `zetta_data` yet, it copies the files out of that container first, and back in once the new server answers. The copy stays in `.zetta-old-files` in the install folder; delete it when you have checked that everything is there.

**Changing the address or the port.** Run the installer with `--url` or `--port` after `bash -s --`:

```bash
curl -fsSL https://zettabot.app/install | bash -s -- --url https://zetta.example.com
```

It writes the new address into `apps/server/.env`, `apps/web/.env` and the `.env` next to `docker-compose.yml`, then rebuilds. Sign-in from other computers and plugins that use OAuth need an `https://` address.

**Agent CLIs.** The server image holds none by default: each takes 170 to 430 MB, and the server does not use a copy you already have on the computer. The installer reports what it finds. `--agents claude-code` (or `codex`, `pi`, a list such as `"claude-code pi"`, or `none`) chooses what goes into the image, and the choice is kept for the next update (`ZETTA_AGENTS` in the `.env` next to `docker-compose.yml`).

The installer also builds the `zetta` program (inside a container of Bun, so the computer needs nothing new), puts it in `.zetta/bin` of the install folder and links it as `~/.local/bin/zetta`. That program is what starts Zetta: the installer runs `zetta start --build`, which builds and starts the containers and registers the updater as a service of the computer (a systemd unit, or a launchd agent on macOS), so it also comes back after a reboot. A Zetta that this program does not run is not an installation, so if the program cannot be built the installer stops before it changes anything and says why (the log is `.zetta/build.log`). The first time an install made before this is updated, run the installer once; from then on the button works.

Installed in another folder? Put the folder in front: `curl -fsSL https://zettabot.app/install | ZETTA_DIR=/path/to/zetta bash`.

`zetta start` also writes the version into the server image (`ZETTA_BUILD_COMMIT` and `ZETTA_BUILD_DATE`, build arguments of `apps/server/Dockerfile` that `docker-compose.yml` passes on). Zetta is installed and run with the `zetta` program, not with `docker compose` by hand: a build made that way has no stamp and no updater, so it reads `Version unknown`, cannot say whether it is behind and cannot update from the app. A server run from a source checkout (`bun run zetta`) asks git instead.

## Snapshot before an update and restore

On the Docker install `zetta update` (and the **Update now** button, which runs the same code) dumps the database before it changes anything: before the new code is pulled and before the containers are replaced. Migrations only go forward, so a dump taken before them is the way back if one of them damages data.

- **What is taken.** A `pg_dump` of the `zetta` database, made inside the `zetta-postgres` container and copied to `.zetta/backups/postgres-<UTC time>-before-update.dump` in the install folder, with a small `.json` beside it that records the commit that ran until then, the time, the size and how many migrations the database had. The server is not stopped for it; the dump is a consistent copy of one moment.
- **How many.** The newest 3 are kept; older ones are removed when a new one is saved. A snapshot of the same code and the same number of migrations as an older one replaces it, so repeated updates with nothing new do not push the older, different snapshots out.
- **Private.** The files are mode `0600` in a folder of mode `0700`. A snapshot holds sealed secrets and personal data: never upload it or put it in a bug report.
- **When the update stops.** A snapshot that fails stops the update before the new code is pulled, so the folder is still on the code that ran, and so does a disk with less than twice the database size free (the message gives both sizes in MB). The update log says why. With no database running (a first install, a stopped stack) there is nothing to snapshot and the update goes on.
- **Where it is not taken.** The first install (`install.sh`) has nothing to protect, and a server on a VPS follows [its own backup routine](vps.md).

`zetta status` shows the last one (`Last snapshot: <date> (<size>), before <commit>`). `zetta restore` with no argument lists them, with date, size, commit and migration count, and restores nothing.

To go back, run `zetta restore --last --yes` (or `zetta restore <file name from the list> --yes`). Without `--yes` the command says what it would do and changes nothing. With it, in this order: it refuses if an update is running, stops the `server` and `web` containers (the database keeps running), replaces the `zetta` database with the dump, sets the database's `search_path` to `zetta` (a restore does not carry it), and checks out the commit that ran before the update, so the code matches the data. It does not run the installer: run `zetta start --build` to rebuild the old code and start it. To return to the newest code afterwards, `git checkout <branch>` in the install folder and `zetta update`. If a step fails the command stops there, names the step and says which containers are stopped.

A restore does not undo:

- anything written after the snapshot: messages, bots and settings made since are lost, and turns that were running come back as interrupted;
- the files on the `zetta_data` volume (bot code folders, stored files, model downloads, agent sign-ins);
- bot containers and what ran in them;
- changes to the `.env` files;
- the `zetta` program itself, which stays at the version the last update built;
- the images already built: `zetta start --build` rebuilds them from the old code.

## How Zetta tells you an update exists

Once a day the server reads the list of changes the landing site publishes at `https://zettabot.app/changelog.json` and compares its newest day with the day of the build. The result is one of:

- **current**: the build is on the newest published day.
- **behind**: newer changes exist. The administrator sees a quiet **Update available** link at the foot of the sidebar and one **Catch up** card. Both open **Update**, which lists the changes since the build (the newest 30) and the command above with a copy button.
- **unknown**: the build has no stamp, the list could not be read, or the check is off.

Members who are not administrators see nothing. The card is raised for the administrator only, at most one at a time. It closes by itself when the build is current. A card you dismiss does not come back for the same version.

The day is the unit: the list groups changes by UTC day, so a build made earlier on the newest day counts as current.

## How the button updates the server

This section is about the Docker install. A VPS has no git clone and no `git pull`: its `zetta-updater` unit fetches the newest commit of GitHub `main`, builds it on the server, releases it, and refuses to install code older than what runs ([vps.md](vps.md#updating)).

The server runs in a container, so it cannot pull code or rebuild itself. The `zetta` program on the host does that. `zetta start` registers a small updater as a service of the computer (`zetta-updater` for systemd, as root or as your user with "linger" so it runs with nobody logged in; `app.zettabot.updater` for launchd). Where there is no service manager it leaves a process running instead, which a reboot ends. Its logs are in `.zetta/supervisor.log` of the install folder. After a reboot the updater also starts the containers, unless `zetta stop` took it out of the boot. Every 10 seconds it reports to the server on this computer (`POST /api/launcher/heartbeat` on the API port, which compose binds to `127.0.0.1`) with a secret that `ZETTA_LAUNCHER_TOKEN` holds in the `.env` next to `docker-compose.yml`; the server answers with at most one request, "check" or "update". The server counts the program as there while it reported in the last 45 seconds.

On the Docker install an update is the installer's method: `git pull --ff-only`, then the installer of the code just pulled, which keeps your `.env` files, rebuilds the images, restarts the containers and waits until Zetta answers. Its output is in `.zetta/update.log`. The updater then exits and the service manager starts the new program in place of the old one. A build that fails leaves the old containers running, and the snapshot taken first ([below](#snapshot-before-an-update-and-restore)) holds the data as it was. On the Docker install the compose `migrate` step applies the pending database migrations and the server does not start until it has finished; if a migration fails, the server stays down and `compose logs migrate` says why. A pull that cannot fast-forward (the folder has changes of its own) ends as failed, with the reason in the log. A folder with nothing to pull from (a branch without an upstream, a branch deleted on GitHub, or the bare commit `zetta restore` leaves) is refused before the snapshot, and the terminal and the page both show the command that puts it back on `main`.

The commit decides when the updater can see it: with the program there, the page compares the checkout with the newest commit of the branch it follows (`git ls-remote`, nothing downloaded) and that wins over the changelog's day.

Only the administrator can check or update. With the check turned off (below) the updater asks git for nothing by itself.

## What the check sends

One plain `GET` of that address. It has no body, no cookies, no query string and no identifier: not a name, an address, an installation id or the version of the build. The only header is `Accept: application/json`. The answer is capped at 512 KB, the request at 5 seconds, and any failure is ignored (it tries again an hour later, or tomorrow). The result is kept in memory, so a restart checks again at once. With several servers (see `scaling.md`), the worker runs the check and raises the card; an `api` server answers from its own check, at most once a day.

The updater on the host asks git once a day for the newest commit of the branch (`git ls-remote origin`, the same server the installer pulls from), and only while the check is on. It sends nothing about the installation either.

`GET /api/meta` stays public and carries no version. The version is read at `GET /api/installation/version`, for a signed-in person only.

## How to turn it off

- **Administrator:** Studio > Server settings > **Check for updates**, or ask the Chief to open the installation settings. Off sends nothing, hides the mark and closes the card.
- **Operator:** set `ZETTA_UPDATE_CHECK=off` in `apps/server/.env`. It wins over the setting, and Studio says so.

To read the list from another address (a mirror, for example), set `ZETTA_UPDATE_FEED` to an `https://` address with the same JSON shape. It must not be on a private network unless the setting `allowPrivateNetwork` is on (Studio > Server settings), as for every other address an administrator types.

## Limits

- Zetta updates only when the administrator asks (the button or `zetta update`). The daily check tells you; it never updates by itself.
- The updater is a service of the computer where the service manager allows it. A user unit on Linux needs "linger" (`loginctl enable-linger`); if the account may not turn it on, `zetta start` says so and the updater stops when that account logs out. Without systemd or launchd (WSL without systemd, for example) it runs until the next reboot, and `zetta start` turns it on again.
- With several servers (see `scaling.md`) the updater reports to the compose server on its computer, and `docker-compose.scale.yml` has none: it is for development and testing. A server installed on a VPS reports `ZETTA_INSTALL_KIND=vps` and is updated by its own `zetta-updater` unit ([vps.md](vps.md#updating-from-the-app)).
- Nothing undoes an update by itself. Database migrations only go forward and are not undone (see [the migration policy](../decisions/migration-policy.md)); the way back is the snapshot taken before the update, put back with `zetta restore` (below). The snapshot is for the Docker install; a VPS has its own backups ([vps.md](vps.md)).
- Release tags, signed packages and desktop auto-update are not part of this.
