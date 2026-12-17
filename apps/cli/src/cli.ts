// The `zetta` command: one program for what is done around a Zetta server from a terminal. Each command is a function that takes its
// own arguments and returns an exit status, so a new one is a `case` here.
import { embedded, infra, onServer } from "@zetta/infra";
import { runAudit } from "./commands/audit";
import { runSetup } from "./commands/setup";
import { exec as realExec, type Exec } from "./local/exec";
import { findLocalInstall } from "./local/install";
import {
  removeService,
  restore,
  start,
  status,
  stop,
  supervise,
  updateHere,
} from "./local/commands";
import type { ServiceEnv } from "./local/service";
import { statusOnServer, superviseServer, updateOnServer } from "./vps-host";

export const USAGE = `Usage: zetta <command>

  start     Start Zetta installed on this computer, and the updater the app's Update button uses
  stop      Stop it (your data is kept)
  setup     Write the .env files that run Zetta from a clone of the repository
  infra     Install Zetta on a server and keep it updated
  service   zetta service remove: take the updater out of this computer's services
  update    Update Zetta installed on this computer (a database snapshot first); with none, the server (zetta infra update)
  restore   Put back the database snapshot an update took, and the code that ran then
  status    How Zetta is on this computer; with none, the server: services, health, memory, disk, releases
  db        How the server's database is (zetta infra db status)
  audit     zetta audit verify <file>: check an activity pack exported from Studio
  version   Which Zetta this program installs

Each command explains itself: zetta <command> --help`;

/** The compiled binary knows the commit it was built from, which is the one it installs. */
export function version(): string {
  const carried = embedded();
  return carried
    ? `zetta ${carried.commit.slice(0, 12)}`
    : "zetta, run from a clone of the repository";
}

const LOCAL_HELP = `Usage: zetta start [--build] | stop | status | update [--check] | restore [--last | <file>] [--yes] | service remove

  start    Start the containers and the updater the Update button in the app uses; the updater is a service of this computer, so it
           starts again after a reboot. --build builds the images first
  stop     Stop the containers and the updater, and keep it from starting at boot (data is kept)
  status   Folder, version, whether the updater is on and starts again at boot, the last snapshot, and the containers
  update   Pull the newest code and rebuild like the installer does; --check only compares. The database is dumped first (the last 3
           snapshots are kept in .zetta/backups, private to you); an update stops when the snapshot fails or the disk is short
  restore  With no argument, list the snapshots. --last (or a file name from the list) restores one: it stops the server and web, replaces
           the database with the dump and checks out the code that ran then; it needs --yes, and anything written after the snapshot is lost.
           Then run zetta start --build
  service remove   Take the updater out of the computer's services; Zetta itself keeps running

These work on the Zetta that install.sh put in ZETTA_DIR (default ~/zetta). For a server over SSH use: zetta infra <command>`;

/** What a test changes about the computer the commands run on: the programs, the home folder, the service manager. */
export type Io = { exec?: Exec; home?: string; service?: ServiceEnv; onServer?: () => boolean };

async function local(
  command: string,
  rest: string[],
  say: (line: string) => void,
  exec: Exec,
  io: Io = {},
) {
  if (rest.includes("--help")) {
    say(LOCAL_HELP);
    return 0;
  }
  const deps = {
    say,
    exec,
    ...(io.home ? { home: io.home } : {}),
    ...(io.service ? { service: io.service } : {}),
  };
  switch (command) {
    case "start":
      return start(deps, exec, {
        images: rest.includes("--build") ? "build" : "reuse",
        updater: rest.includes("--keep-updater") ? "keep" : "start",
      });
    case "stop":
      return stop(deps, exec);
    case "service":
      if (rest[0] === "remove") return removeService(deps, exec);
      say(LOCAL_HELP);
      return 1;
    case "status":
      return status(deps, exec);
    case "restore":
      return restore(deps, exec, rest);
    case "supervise":
      return supervise(deps, exec);
    default:
      return updateHere(deps, exec, rest.includes("--check"));
  }
}

export async function main(
  argv: string[],
  say: (line: string) => void = console.log,
  /** The programs this one runs on the computer (git, docker, the installer) and its service manager; a test plays them. */
  io: Io = {},
): Promise<number> {
  const exec = io.exec ?? realExec;
  const [command, ...rest] = argv;
  switch (command) {
    case "setup":
      return runSetup(rest);
    case "infra":
      return infra(rest, { program: "zetta infra", say });
    case "supervise":
      // On a server the unit runs `supervise --vps`; on a computer with Docker, the service or `zetta start` does.
      return rest.includes("--vps") ? superviseServer(say) : local(command, rest, say, exec, io);
    case "start":
    case "stop":
    case "restore":
    case "service":
      return local(command, rest, say, exec, io);
    // The everyday commands: on this computer when Zetta was installed here, else on the server over SSH.
    case "update":
    case "status": {
      // Typed on the server itself, with no --env: this server, with its own updater. A computer never has the file bootstrap writes.
      const named = rest.some((arg) => arg === "--env" || arg.startsWith("--env="));
      const flags = rest.every((arg) => arg === "--check" || arg === "--help");
      if (!named && flags && !rest.includes("--help") && (io.onServer ?? onServer)())
        return command === "update"
          ? updateOnServer(say, rest.includes("--check"))
          : statusOnServer(say);
      const here = await findLocalInstall({ exec, ...(io.home ? { home: io.home } : {}) });
      if (here && rest.every((arg) => arg === "--check" || arg === "--help"))
        return local(command, rest, say, exec, io);
      return infra([command, ...rest], { program: "zetta infra", say });
    }
    case "audit":
      return runAudit(rest, say);
    case "db":
      return infra([command, ...rest], { program: "zetta infra", say });
    case "version":
    case "--version":
      say(version());
      return 0;
    case "help":
    case "--help":
    case "-h":
      say(USAGE);
      return 0;
    default:
      say(USAGE);
      return 1;
  }
}
