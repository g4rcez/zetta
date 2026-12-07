// The updater as a service of the computer, so it comes back after a reboot and after it exits: a systemd unit (a system one when this runs
// as root, else one of the user, which needs "linger" to run with nobody logged in) or a launchd agent on macOS. The text of each is a
// pure function; the functions that touch the computer take an `Exec`, so a test plays systemctl and launchctl.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import type { Exec } from "./exec";
import type { LocalInstall } from "./install";

export const SERVICE_KINDS = ["systemd-system", "systemd-user", "launchd"] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

/** What the service manager is told about the computer. Everything has a real default; a test gives its own. */
export type ServiceEnv = {
  platform?: NodeJS.Platform;
  uid?: number;
  home?: string;
  /** The account `loginctl enable-linger` is for. */
  user?: string;
  /** The PATH the updater runs with, where a manager gives it none worth having (launchd). */
  path?: string;
};

export type Service = {
  kind: ServiceKind;
  /** The unit name (`zetta-updater`) or the launchd label (`app.zettabot.updater`). */
  name: string;
  file: string;
};

/** What a function that asks the manager for something says back. `note` is for the person when it did not work. */
export type ServiceAnswer = { state: "done" | "unavailable"; note: string };

const DEFAULT_PATH =
  "/opt/homebrew/bin:/opt/podman/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

/** The default folder install.sh uses has the plain name; any other folder gets a name of its own, so two installs never share a service. */
function suffixFor(dir: string, home: string): string {
  if (dir === join(home, "zetta")) return "";
  return createHash("sha1").update(dir).digest("hex").slice(0, 8);
}

/** The service of this install on this computer, or `undefined` where there is no manager (Windows, a system with no systemd). */
export function serviceOf(install: LocalInstall, env: ServiceEnv = {}): Service | undefined {
  const platform = env.platform ?? process.platform;
  const home = env.home ?? homedir();
  const suffix = suffixFor(install.dir, home);
  if (platform === "darwin") {
    const name = `app.zettabot.updater${suffix ? `.${suffix}` : ""}`;
    return { kind: "launchd", name, file: join(home, "Library", "LaunchAgents", `${name}.plist`) };
  }
  if (platform !== "linux") return undefined;
  const name = `zetta-updater${suffix ? `-${suffix}` : ""}`;
  const uid = env.uid ?? userInfo().uid;
  if (uid === 0)
    return { kind: "systemd-system", name, file: `/etc/systemd/system/${name}.service` };
  return {
    kind: "systemd-user",
    name,
    file: join(home, ".config", "systemd", "user", `${name}.service`),
  };
}

/** A word for systemd: quoted, with the escapes it reads (`\`, `"` and the `%` of its specifiers). */
const systemdWord = (value: string) =>
  `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;

const xml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The environment the supervisor reads to know a service keeps it (see `commands.ts`: it exits after an update and is started again). */
export const SERVICE_MARK = "ZETTA_SERVICE";

export function unitText(service: Service, install: LocalInstall, program: string[]): string {
  const target = service.kind === "systemd-user" ? "default.target" : "multi-user.target";
  const command = [...program, "supervise"].map(systemdWord).join(" ");
  return `# Written by \`zetta start\`. \`zetta stop\` removes it from the boot.
[Unit]
Description=Zetta updater (${install.dir.replaceAll("%", "%%").replaceAll("\n", " ")})
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=300
StartLimitBurst=10

[Service]
Type=simple
WorkingDirectory=${systemdWord(install.dir)}
Environment=${systemdWord(`ZETTA_DIR=${install.dir}`)}
Environment=${SERVICE_MARK}=1
ExecStart=${command}
# It exits after an update so the new program takes its place, and while the container engine is not up yet.
Restart=always
RestartSec=15
StandardOutput=append:${install.paths.log}
StandardError=append:${install.paths.log}

[Install]
WantedBy=${target}
`;
}

export function plistText(
  service: Service,
  install: LocalInstall,
  program: string[],
  path: string,
): string {
  const words = [...program, "supervise"]
    .map((word) => `    <string>${xml(word)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(service.name)}</string>
  <key>ProgramArguments</key>
  <array>
${words}
  </array>
  <key>WorkingDirectory</key>
  <string>${xml(install.dir)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>ZETTA_DIR</key>
    <string>${xml(install.dir)}</string>
    <key>${SERVICE_MARK}</key>
    <string>1</string>
    <key>PATH</key>
    <string>${xml(path)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>15</integer>
  <key>StandardOutPath</key>
  <string>${xml(install.paths.log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(install.paths.log)}</string>
</dict>
</plist>
`;
}

function fileText(
  service: Service,
  install: LocalInstall,
  program: string[],
  env: ServiceEnv,
): string {
  return service.kind === "launchd"
    ? plistText(service, install, program, env.path ?? process.env.PATH ?? DEFAULT_PATH)
    : unitText(service, install, program);
}

/** Writes the file when its text changed. True when it did. */
function writeIfChanged(file: string, text: string): boolean {
  try {
    if (readFileSync(file, "utf8") === text) return false;
  } catch {
    // Not there yet.
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode: 0o644 });
  return true;
}

const uidOf = (env: ServiceEnv) => env.uid ?? userInfo().uid;

/** `systemctl` or `systemctl --user`. */
const systemctl = (service: Service) =>
  service.kind === "systemd-user" ? ["systemctl", "--user"] : ["systemctl"];

/** launchd keeps a login's agents in the `gui/<uid>` domain; with nobody logged in on the screen (an SSH session) only `user/<uid>` exists. */
async function launchctl(exec: Exec, env: ServiceEnv, args: (domain: string) => string[]) {
  const first = await exec(["launchctl", ...args(`gui/${uidOf(env)}`)]);
  if (first.code === 0) return first;
  return exec(["launchctl", ...args(`user/${uidOf(env)}`)]);
}

/** True when a file for this install is on the computer: `zetta start` registered it and `zetta stop` has not removed it since. */
export function serviceRegistered(install: LocalInstall, env: ServiceEnv = {}): boolean {
  const service = serviceOf(install, env);
  return service !== undefined && existsSync(service.file);
}

/**
 * Writes the unit or the agent and tells the manager it exists and starts at boot, without starting it now. A system where a user unit
 * cannot run with nobody logged in (no linger) is "unavailable": the updater then runs until the next reboot, and the note says so.
 */
export async function registerService(
  install: LocalInstall,
  program: string[],
  exec: Exec,
  env: ServiceEnv = {},
): Promise<ServiceAnswer> {
  const service = serviceOf(install, env);
  if (!service)
    return {
      state: "unavailable",
      note: "This computer has no service manager Zetta knows (systemd, launchd): the updater runs until the next reboot.",
    };
  if (service.kind !== "launchd") {
    const probe = await exec([...systemctl(service), "--version"]);
    if (probe.code !== 0)
      return {
        state: "unavailable",
        note: "systemd does not answer here: the updater runs until the next reboot.",
      };
  }
  const changed = writeIfChanged(service.file, fileText(service, install, program, env));
  if (service.kind === "launchd") return { state: "done", note: "" };
  if (changed) await exec([...systemctl(service), "daemon-reload"]);
  const enabled = await exec([...systemctl(service), "enable", service.name]);
  if (enabled.code !== 0)
    return {
      state: "unavailable",
      note: `systemctl could not enable the updater: ${enabled.out.trim()}`,
    };
  if (service.kind === "systemd-user") {
    // Without linger a user's units stop at logout and do not start at boot.
    const linger = await exec(["loginctl", "enable-linger", env.user ?? userInfo().username]);
    if (linger.code !== 0)
      return {
        state: "done",
        note: "The updater is registered, but this account cannot stay on with nobody logged in (loginctl enable-linger was refused): it stops when you log out.",
      };
  }
  return { state: "done", note: "" };
}

/**
 * Starts the registered service now. `restart` also replaces one that runs (a new program to take over); `start` leaves a running one
 * alone, which is what a person typing `zetta start` while it works wants (an update may be running in it).
 */
export async function startService(
  install: LocalInstall,
  exec: Exec,
  env: ServiceEnv = {},
  how: "start" | "restart" = "start",
): Promise<ServiceAnswer> {
  const service = serviceOf(install, env);
  if (!service || !existsSync(service.file))
    return { state: "unavailable", note: "No service is registered." };
  if (how === "start" && (await serviceRunning(install, exec, env)) === true)
    return { state: "done", note: "" };
  if (service.kind === "launchd") {
    // Loading an agent that is loaded fails, so it is unloaded first; the file is what survives.
    await launchctl(exec, env, (domain) => ["bootout", `${domain}/${service.name}`]);
    const loaded = await launchctl(exec, env, (domain) => ["bootstrap", domain, service.file]);
    if (loaded.code !== 0)
      return {
        state: "unavailable",
        note: `launchctl could not load the agent: ${loaded.out.trim()}`,
      };
    return { state: "done", note: "" };
  }
  const started =
    how === "restart"
      ? await exec([...systemctl(service), "restart", service.name])
      : await exec([...systemctl(service), "enable", "--now", service.name]);
  return started.code === 0
    ? { state: "done", note: "" }
    : {
        state: "unavailable",
        note: `systemctl could not start the updater: ${started.out.trim()}`,
      };
}

/** True when the manager says the service runs, false when it says not, `undefined` when there is none to ask. */
export async function serviceRunning(
  install: LocalInstall,
  exec: Exec,
  env: ServiceEnv = {},
): Promise<boolean | undefined> {
  const service = serviceOf(install, env);
  if (!service || !existsSync(service.file)) return undefined;
  if (service.kind === "launchd") {
    const printed = await launchctl(exec, env, (domain) => ["print", `${domain}/${service.name}`]);
    return printed.code === 0 && /state = running/.test(printed.out);
  }
  return (await exec([...systemctl(service), "is-active", "--quiet", service.name])).code === 0;
}

/**
 * Stops the service and takes it out of the boot, deleting the unit or the agent, so a stopped install stays stopped after a reboot (a
 * launchd agent that stayed would load at the next login). `zetta start` writes it again. True when there was one.
 */
export async function stopService(
  install: LocalInstall,
  exec: Exec,
  env: ServiceEnv = {},
): Promise<boolean> {
  const service = serviceOf(install, env);
  if (!service || !existsSync(service.file)) return false;
  if (service.kind === "launchd") {
    await launchctl(exec, env, (domain) => ["bootout", `${domain}/${service.name}`]);
    rmSync(service.file, { force: true });
    return true;
  }
  await exec([...systemctl(service), "disable", "--now", service.name]);
  rmSync(service.file, { force: true });
  await exec([...systemctl(service), "daemon-reload"]);
  return true;
}
