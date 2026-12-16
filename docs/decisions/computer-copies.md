# Saved copies of a bot's computer

Once a day the server saves the computers of people's bots and keeps the last 7 copies. A person can put one back from the bot's page (Computer tab, **Saved copies**), and a bot can ask for it with a card.

## What a bot's computer is on disk

- **Working folder**: the person's code folder, `codeDir(owner)` in `chat/harness.ts` (`ZETTA_CODE_ROOT`, else `<ZETTA_HOME or ~/.zetta>/code/<person>`). It is mounted at `/work` in a container run. All of one person's bots with code access share it.
- **Browser profile**: `<browser root>/profiles/<person>/b-<bot id>` (`computer/service.ts`; the browser root is `ZETTA_BROWSER_ROOT`, else `dataDir("browser")`). One profile per bot, holding its sign-ins.
- The CLI sign-ins (`ZETTA_HARNESS_HOME_ROOT`) and the person's VMs are not part of a copy.

The computer of a bot is its owner's: the copies cover the owner's working folder and the owner's profile of that bot. People who use a shared bot work in their own folders, which are not copied.

## Two series of copies

The working folder is one per person and the browser profile one per bot, so they are saved apart:

- **Shared files** (`files`): the person's working folder, saved once a day **once per person**, however many of their bots have code access.
- **Browser sign-ins** (`profile`): each bot's browser profile, without its caches (`Cache`, `Code Cache`, `GPUCache` and the other shader caches) and the lock files of a running browser. One series per bot.
- A bot's **Saved copies** list shows both, labelled: its own sign-ins and, when it has code access, the shared files with the names of the other bots that use the same folder.
- A browser that is open is never copied: the daily pass records that and tries the next day; a restore of the sign-ins closes it first.
- A daily pass that finds no folder records nothing.
- Links are kept only when they point inside their own folder. Links out of it, sockets, pipes and devices are left out.

## Where copies are kept, and how big they get

- `<ZETTA_HOME or ~/.zetta>/computer-copies/<person>/shared-files/` for the shared files and `.../<person>/<bot>/` for a bot's sign-ins. Each holds one `manifest.json` (the list, written whole and renamed into place) and one `<copy id>.tar.zst` per copy. No database table.
- Folders are 0700 and files 0600, owned by the server's user, like the live profile. They are never served over HTTP and never shown to a bot: the page and the bot see the date, the kind and the size only.
- Format: tar (ustar with pax records) compressed with zstd, written and read by `computer-copies/archive.ts`.
- The setting `computerCopiesQuota` (default 5 GB, an organization can lower it) caps the compressed total **of each series on its own**: each bot's sign-ins, and the person's shared files. At most 7 copies are kept per series. The oldest go first to make room; a copy that alone is bigger stops while it is written, is removed and is recorded as skipped (never truncated). A restore adds one copy (the state before it) to each series it touches, which counts toward the 7.
- One cap per series, not one split across them: a person's worst case is the cap times their bots plus one, and a large working folder does not push out the sign-ins.

### Copies from the first layout

Copies made when a bot's series held both parts stay where they are. Nothing moves or rewrites them. They are listed in that bot's page under both headings and can restore either part or both. They leave that series by the normal rotation (7 copies, the cap) as new copies of the sign-ins are saved; a bot with no browser profile gets no new ones, so they stay. Their `files` part is offered only while that bot has code access.

## Restore

1. Only the bot's owner, or an administrator of its workspace, may list or restore. Anyone else who can see the bot gets 403; anyone who cannot gets 404.
2. The person picks what goes back: this bot's sign-ins (a copy and "leave as it is"), the shared files, or both, each with its own date (`POST /api/bots/:id/computer-copies/restore` with `{profile?, files?}`). Choosing the shared files shows the other bots that use the folder before the confirmation. The folder is the person's across workspaces: an administrator of one workspace reads the names of its bots and only the number of the others.
3. The restore takes a lock file beside the copies for each part: one per bot for sign-ins, one per person for the shared files. It is refused when another restore holds the lock, or when a run that uses that part is active: any run of the bot for its sign-ins, any code run of any of the person's bots for the files.
4. In the background: the browser closes (sign-ins only), the current state of each picked part is saved as a copy (if one cannot be saved, nothing changes), the archives are unpacked beside the live folders, and the folders are swapped in by rename. Any failure puts every live folder back as it was, so "both" is all or nothing.
5. An archive entry with an absolute path, a `..` segment, an unknown part or type, or a link that points out of its folder refuses the whole restore.
6. While a lock is there, the runs it concerns wait (up to 30 minutes, then fail with a clear message): for the sign-ins, that bot's runs; for the files, every code run of every bot of the person. The check is in `streamCli`, so chat turns, routines and goal loops all wait.

## Several server processes

- A run keeps a marker file (`.run-<id>`, refreshed every 10 s) beside the person's locks while it is going. A restore reads them, so it sees runs of another process on the same disk. A marker not refreshed for 90 s is left by a process that died and is removed. While a person has no copies there is nothing to restore and no marker is written.
- The order is the same everywhere: a restore writes its lock, then looks for runs; a run writes its marker, then looks for locks.
- With the API and the worker split, both routes go to the worker (`worker-only.ts`): the copies and the live browser are on its side.
- This needs a shared disk between the processes that run bots and the one that restores. Processes on hosts with separate disks do not see each other, and each has copies of its own folders only.

## Bots

`zetta:computer_copies` is described to a bot that has a browser, a desktop or code access. `list` answers with ids, dates and sizes of both series. `restore` names `sign_ins`, `files` or both, and makes a card naming what goes back, the day and, for the files, the other bots affected, and only in a chat where the person typed the request: a routine, a goal loop, a room, outside people or a bot someone else owns get a refusal. The card is never remembered ("Always allow" is not offered); the restore runs on the person's click, with the person's own permissions.

## Audit trail

Rows of kind `browser_action` with a closed `detail`: `computer_copy:save`, `computer_copy:save_before_restore`, `computer_copy:skip_<reason>`, `computer_copy:restore_start`, `computer_copy:restored`, `computer_copy:restore_<reason>`, `computer_copy:restore_refused`, `computer_copy:bot_restore` (denied). The copy id is in `subject_id`.

## Limits

- Only runs are held. Other writes into the working folder (a plugin call that saves a download there, a browser action between two runs, the person's own shell) are not, and what they write during a restore of that folder can be lost.
- Who may restore the shared files is decided per bot: an administrator of one workspace who may restore a bot there rolls back the person's whole working folder, which their bots in other workspaces use too.
- When no bot of a person has code access any more, the shared series is kept on disk and not listed anywhere.
- A browser running in a container writes its profile as the container's user: the server's user must be able to read it for the copy, and the restored files belong to the server's user.
