// The `zetta` command: one program for what is done around a Zetta server from a terminal. Each command is a function that takes its
// own arguments and returns an exit status, so a new one is a `case` here.
import { embedded, infra } from "@zetta/infra";
import { runSetup } from "./commands/setup";
import { exec as realExec, type Exec } from "./local/exec";
import { findLocalInstall } from "./local/install";
import { start, status, stop, supervise, updateHere } from "./local/commands";

export const USAGE = `Usage: zetta <command>

  start     Start Zetta installed on this computer, and the updater the app's Update button uses
  stop      Stop it (your data is kept)
  setup     Write the .env files that run Zetta from a clone of the repository
  infra     Install Zetta on a server and keep it updated
  update    Update Zetta installed on this computer; with none, the server (zetta infra update)
  status    How Zetta is on this computer; with none, the server: services, health, memory, disk, releases
  db        How the server's database is (zetta infra db status)
  version   Which Zetta this program installs

Each command explains itself: zetta <command> --help`;

/** The compiled binary knows the commit it was built from, which is the one it installs. */
export function version(): string {
  const carried = embedded();
  return carried
    ? `zetta ${carried.commit.slice(0, 12)}`
    : "zetta, run from a clone of the repository";
}

const LOCAL_HELP = `Usage: zetta start | stop | status | update [--check]

  start    Start the containers and the updater the Update button in the app uses
  stop     Stop the containers and the updater (data is kept)
  status   Folder, version, whether the updater is on, and the containers
  update   Pull the newest code and rebuild like the installer does; --check only compares

These work on the Zetta that install.sh put in ZETTA_DIR (default ~/zetta). For a server over SSH use: zetta infra <command>`;

async function local(command: string, rest: string[], say: (line: string) => void, exec: Exec) {
  if (rest.includes("--help")) {
    say(LOCAL_HELP);
    return 0;
  }
  const deps = { say, exec };
  switch (command) {
    case "start":
      return start(deps, exec, rest.includes("--updater-only"));
    case "stop":
      return stop(deps, exec);
    case "status":
      return status(deps, exec);
    case "supervise":
      return supervise(deps, exec);
    default:
      return updateHere(deps, exec, rest.includes("--check"));
  }
}

export async function main(
  argv: string[],
  say: (line: string) => void = console.log,
  /** The programs this one runs on the computer (git, docker, the installer); a test plays them. */
  io: { exec?: Exec } = {},
): Promise<number> {
  const exec = io.exec ?? realExec;
  const [command, ...rest] = argv;
  switch (command) {
    case "setup":
      return runSetup(rest);
    case "infra":
      return infra(rest, { program: "zetta infra", say });
    case "start":
    case "stop":
    case "supervise":
      return local(command, rest, say, exec);
    // The everyday commands: on this computer when Zetta was installed here, else on the server over SSH.
    case "update":
    case "status": {
      const here = await findLocalInstall({ exec });
      if (here && rest.every((arg) => arg === "--check" || arg === "--help"))
        return local(command, rest, say, exec);
      return infra([command, ...rest], { program: "zetta infra", say });
    }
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
