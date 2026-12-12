// What each command of the CLI does. They talk to the server only through `Remote`, so `--dry-run` and the tests give them another one.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { buildRelease, compileTarget, releaseName, uncommittedFiles } from "../core/build";
import { InfraError, type RefusalCode, UpdateRefused } from "../core/errors";
import {
  describeSource,
  openSource,
  PUBLIC_REPOSITORY,
  releaseOrigin,
  remoteHead,
  type Source,
  type SourceSpec,
  sourceSpec,
  updateSpec,
} from "../core/source";
import type { Workspace } from "../core/workspace";
import type { Agent, Environment } from "./environment";
import { APP_USER, PATHS, RELEASE_ID, SERVICE_PATH } from "./layout";
import { quote, type Step } from "../core/shell";
import type { Elevation, Remote } from "../core/ssh";
import { accountStep, adminUserStep, hostSteps, REBOOT_REQUIRED, sshdStep } from "./steps";
import { databaseStatusStep, DATABASE_PROBLEMS } from "./steps/database-status";
import {
  activateStep,
  backupStep,
  capacityStep,
  installStep,
  migrateStep,
  NEWEST_BACKUP,
  PREFLIGHT_DISK_STATUS,
  preflightStep,
  prepareStep,
  pruneStep,
  restartStep,
  rollbackStep,
  statusStep,
  updaterRestartStep,
} from "./steps/release";
import {
  describeUpdatePreview,
  formatLastUpdate,
  planUpdate,
  readLastUpdateText,
  type UpdatePreview,
} from "./preview";
import { harnessImage } from "./steps/runtime";
import type { Versions } from "../core/versions";

export type Context = {
  environment: Environment;
  versions: Versions;
  /** A connection as a user of the server. */
  connect: (user: string) => Remote;
  mode: "apply" | "dry-run";
  say: (line: string) => void;
  /** How the person called this program, for the hints: `bun run infra` or `zetta infra`. */
  program: string;
  workspace: Workspace;
  /**
   * Where a release is built. `computer` (the default): the computer that runs the command, which uploads it over SSH. `server`: the
   * server itself, which is the one running the command (the updater); the connection is then local, and the build happens in `workRoot`.
   */
  builder?: "computer" | "server";
  workRoot?: string;
  /** Told when a step of an update starts and when it ends, so the one who runs it can say where it is and how long each part took. */
  step?: (event: StepEvent) => void;
};

/** `name` is the id of a step on the server, or `build` and `upload`, which happen on this computer. */
export type StepEvent = { name: string; state: "start" | "done" | "failed" | "skipped" };

export class CommandError extends InfraError {}

const admin = (context: Context) => context.connect(context.environment.ssh.user);

/** The code an update step that failed is refused with: one for every status, or one that depends on the status the script ended with. */
type RefuseAs = RefusalCode | ((status: number) => RefusalCode | undefined);

async function perform(
  context: Context,
  remote: Remote,
  step: Step,
  as: Elevation = "root",
  refuseAs?: RefuseAs,
) {
  context.say(`\n== ${step.title}  [${remote.user}@${context.environment.host}]`);
  context.step?.({ name: step.id, state: "start" });
  const status = await remote.run(step, as);
  if (status === REBOOT_REQUIRED && step.id === "packages")
    throw new CommandError(
      `Restart the server (infra ssh, then: sudo reboot), wait a minute and run bootstrap again.`,
    );
  if (status !== 0) {
    context.step?.({ name: step.id, state: "failed" });
    const message = `The step "${step.id}" failed with status ${status}.`;
    const code = typeof refuseAs === "function" ? refuseAs(status) : refuseAs;
    throw code ? new UpdateRefused(code, message) : new CommandError(message);
  }
  context.step?.({ name: step.id, state: "done" });
}

async function requireLogin(context: Context, remote: Remote) {
  if (await remote.probe()) return;
  throw new CommandError(
    `Cannot log in as ${remote.user}@${context.environment.host} with a key and sudo. Run bootstrap first.`,
  );
}

export function publicKeyPath(identityFile: string | undefined, home: string = homedir()) {
  if (!identityFile) return join(home, ".ssh", "id_ed25519.pub");
  return identityFile.endsWith(".pub") ? identityFile : `${identityFile}.pub`;
}

function readPublicKey(context: Context) {
  const path = publicKeyPath(context.environment.ssh.identityFile);
  if (existsSync(path)) return readFileSync(path, "utf8").trim();
  if (context.mode === "dry-run") return "ssh-ed25519 AAAAexample";
  throw new CommandError(
    `There is no public key at ${path}. Create a key pair (ssh-keygen -t ed25519) or set DEPLOY_SSH_KEY.`,
  );
}

export async function bootstrap(context: Context) {
  const { environment, versions } = context;
  const you = admin(context);
  const key = readPublicKey(context);
  // The first run happens as root, which sshd closes at the end of the access steps.
  const first = (await you.probe()) ? you : context.connect("root");
  await perform(context, first, accountStep());
  await perform(context, first, adminUserStep(environment, key));
  if (!(await you.probe({ fresh: true })))
    throw new CommandError(
      `The login as ${you.user} does not work, so root login stays open. Check the key and sudo, then run bootstrap again.`,
    );
  await perform(context, you, sshdStep());
  if (!(await you.probe({ fresh: true }))) {
    // The shared connection is still open: take the change back through it.
    await you.capture(
      "rm -f /etc/ssh/sshd_config.d/10-zetta.conf && systemctl reload sshd",
      "root",
    );
    throw new CommandError(
      "A new login failed after the SSH change, so it was removed. Check the server's sshd settings.",
    );
  }
  for (const step of hostSteps(environment, versions)) await perform(context, you, step);
  // In containers no sign-in is shared: each person connects their own once Zetta is up.
  const signIn =
    environment.sandbox === "podman"
      ? `open https://${environment.domain}, create your account, then connect your subscription in Studio > Accounts`
      : `${context.program} login ${environment.agents[0] ?? "claude-code"} --env ${environment.name}`;
  context.say(`\nThe server is ready. Next:
  1. ${context.program} secrets backup --env ${environment.name}   (store the connection key somewhere safe)
  2. ${context.program} deploy --env ${environment.name}
  3. ${signIn}`);
}

/** `ref` and `repo` say which code is released; without them it is the clone's HEAD, or this binary's own version (core/source.ts). */
export async function deploy(context: Context, options: { ref?: string; repo?: string } = {}) {
  const spec = sourceSpec(context.workspace, options);
  // The release is an archive of the commit: changes that are not committed would silently be left out of it. This stops before the
  // server is touched.
  if (spec.from === "checkout" && spec.ref === "HEAD") {
    const left = await uncommittedFiles(spec.root);
    if (left.length > 0) {
      const message = uncommittedMessage(left, context.program);
      if (context.mode === "apply") throw new CommandError(message);
      context.say(`\nwould stop: ${message}`);
    }
  }
  const you = admin(context);
  await requireLogin(context, you);
  await perform(context, you, preflightStep());
  const source = await sourceFor(context, spec);
  if (spec.from === "remote") context.say(`\nThe code is ${describeSource(spec)}.`);
  await release(context, source, spec);
}

/** The most files the refusal lists. */
const LISTED_FILES = 20;

function uncommittedMessage(files: string[], program: string) {
  const listed = files.slice(0, LISTED_FILES).join(", ");
  const more = files.length > LISTED_FILES ? ` and ${files.length - LISTED_FILES} more` : "";
  return `There are changes here that are not committed: ${listed}${more}. The release is built from the last commit, so these changes would be left out. Commit them, or deploy another ref: ${program} deploy --ref <git ref>`;
}

/** A dry run fetches nothing: a commit that is not on this computer is shown by its ref. */
const sourceFor = async (context: Context, spec: SourceSpec): Promise<Source> =>
  spec.from === "remote" && context.mode === "dry-run"
    ? { root: "", commit: { id: placeholderCommit(spec.ref), date: "" }, remove: () => {} }
    : openSource(spec, context.workRoot);

/** The upload, told to `context.step` like the steps that run on the server. */
async function uploading(context: Context, send: () => Promise<void>) {
  context.step?.({ name: "upload", state: "start" });
  try {
    await send();
  } catch (error) {
    context.step?.({ name: "upload", state: "failed" });
    throw error;
  }
  context.step?.({ name: "upload", state: "done" });
}

/** The Bun a build runs with: a server uses the one bootstrap installed (see `buildRelease`); a computer uses the program that runs the command. */
export const buildBunFor = (builder: Context["builder"]): string | undefined =>
  builder === "server" ? PATHS.bun : undefined;

/** Builds `source` here and makes it the running release. It removes what was fetched for the source. */
async function release(context: Context, source: Source, spec: SourceSpec) {
  const { environment } = context;
  const you = admin(context);
  const { commit } = source;
  const id = releaseName(new Date(), commit.id);
  const destination = `${PATHS.releases}/${id}.partial`;
  context.say(`\n== Release ${id}`);
  // The server builds with its own memory: find out before the long part, not half way through it.
  if (context.builder === "server")
    await perform(
      context,
      you,
      capacityStep(`${context.program} update --env ${environment.name}`),
      "self",
      "MEMORY",
    );
  if (context.mode === "dry-run") {
    context.say(
      `would build commit ${commit.id} on this computer: the server as one program for the server's system, and the web app`,
    );
    await perform(context, you, prepareStep(id), "self");
    await uploading(context, () => you.upload("<build folder>", destination, []));
  } else {
    context.step?.({ name: "build", state: "start" });
    let built: Awaited<ReturnType<typeof buildRelease>>;
    try {
      // The program is built for the system of the server, whatever this computer is.
      const target = compileTarget(await you.capture("uname -m"));
      built = await buildRelease({
        root: source.root,
        commit,
        origin: releaseOrigin(spec),
        serverUrl: `https://${environment.domain}`,
        target,
        workRoot: context.workRoot,
        bun: buildBunFor(context.builder),
      });
    } catch (error) {
      context.step?.({ name: "build", state: "failed" });
      throw error instanceof UpdateRefused
        ? error
        : new UpdateRefused("BUILD", `The build failed: ${(error as Error).message}`);
    } finally {
      source.remove();
    }
    context.step?.({ name: "build", state: "done" });
    try {
      await perform(context, you, prepareStep(id), "self");
      context.say("\n== Upload");
      await uploading(context, () => you.upload(built.source, destination, []));
    } finally {
      built.remove();
    }
  }
  await perform(context, you, installStep(id), "self", "INSTALL");
  await perform(context, you, migrateStep(id), "root", "MIGRATE");
  // The step puts the release that ran before back by itself when the new one does not answer.
  await perform(context, you, activateStep(id), "root", "NOT_READY_ROLLED_BACK");
  await perform(context, you, pruneStep(environment.keep.releases), "self");
  // The updater that runs the release is the one of the release before: from outside the server it is started again on the new program.
  // The updater itself must not (that would stop this very command); it exits when it is done, and systemd starts the new one.
  if (context.builder !== "server") await perform(context, you, updaterRestartStep());
  // The activate step already asked the server itself; the public address is a check of DNS and the certificate, from outside.
  if (context.mode === "apply" && context.builder !== "server") await checkPublicAddress(context);
}

/**
 * Prints the name of the running release, the day of its commit, where its code came from and the ref, each on a line. A line is missing
 * when `release.env` has no such name (a release made before it was written), and everything is empty when nothing is deployed.
 */
export const RUNNING_RELEASE = `basename "$(readlink ${PATHS.current} 2>/dev/null)" 2>/dev/null; for name in ZETTA_BUILD_DATE ZETTA_BUILD_SOURCE ZETTA_BUILD_REF; do sed -n "s/^$name=//p" ${PATHS.current}/release.env 2>/dev/null; done; true`;

export type Running = {
  id: string;
  commit: string;
  date: string | undefined;
  /** `unknown` for a release made before `release.env` said where its code came from. */
  source: "github" | "clone" | "other" | "unknown";
  ref: string | undefined;
};

const SOURCES = ["github", "clone", "other"] as const;

export function parseRunning(text: string): Running | undefined {
  const [id = "", date = "", source = "", ref = ""] = text.split("\n").map((line) => line.trim());
  if (!RELEASE_ID.test(id)) return undefined;
  return {
    id,
    commit: id.slice(id.indexOf("-") + 1),
    date: Number.isNaN(Date.parse(date)) ? undefined : date,
    source: SOURCES.find((known) => known === source) ?? "unknown",
    ref: /^[A-Za-z0-9._/-]{1,100}$/.test(ref) ? ref : undefined,
  };
}

const day = (date: string | undefined) => (date ? ` of ${date.slice(0, 10)}` : "");

/**
 * What `update` did: `unchanged` (the server already ran the newest code), `waiting` (`check` found newer code and installed nothing),
 * `refused` (`check` found code older than the running release, which an update would never install) or `installed`.
 */
export type UpdateVerdict = "unchanged" | "waiting" | "refused" | "installed";

/**
 * Installs the newest published code when the server runs something else. `check` only says what it would do. It never goes back in
 * time: migrations are not undone, so older code would meet a newer database. `deploy --ref` is the way to do that on purpose.
 */
export async function update(
  context: Context,
  options: { ref?: string; repo?: string; check?: boolean } = {},
): Promise<UpdateVerdict> {
  const you = admin(context);
  await requireLogin(context, you);
  const running = parseRunning(await you.capture(RUNNING_RELEASE));
  const spec = updateSpec(context.workspace, options);
  // The rule is planUpdate's: the preview the updater makes ahead of time reads the same one.
  const decide = (commit: string, date?: string) =>
    planUpdate(running, { commit, date: date || undefined });
  // The words are describeUpdatePreview's too, so the page of the app and this terminal say the same thing. The deploy hint is typed on a
  // computer, even when this runs on the server itself.
  const typed = context.builder === "server" ? "zetta infra" : context.program;
  const ofMain = spec.from === "remote" && spec.url === PUBLIC_REPOSITORY && spec.ref === "main";
  const describe = (preview: UpdatePreview) =>
    describeUpdatePreview(preview, typed, {
      environment: context.environment.name,
      ...(ofMain ? {} : { target: describeSource(spec) }),
    });
  const upToDate = (commit: string) => {
    const preview = decide(commit);
    if (!running || preview.action !== "none") return false;
    context.say(`\n${describe(preview)}`);
    return true;
  };
  // Asking the repository costs nothing; fetching the code is for when there is something to install.
  if (spec.from === "remote" && context.mode === "apply") {
    const head = await remoteHead(spec.url, spec.ref);
    if (head && upToDate(head)) return "unchanged";
  }
  const source = await sourceFor(context, spec);
  try {
    const { commit } = source;
    if (upToDate(commit.id)) {
      source.remove();
      return "unchanged";
    }
    context.say(
      `\nRunning: ${running ? `${running.id}${day(running.date)}` : "nothing yet"}\nNewest:  ${commit.id.slice(0, 12)}${day(commit.date || undefined)}, ${describeSource(spec)}`,
    );
    const preview = decide(commit.id, commit.date);
    if (preview.action === "refuse") {
      // A check reports the refusal, like `zetta update --check` typed on the server; an update that was asked to install fails with it.
      if (!options.check) throw new UpdateRefused("NEVER_BACK", describe(preview));
      context.say(`\n${describe(preview)}`);
      source.remove();
      return "refused";
    }
    if (options.check) {
      context.say(`\n${describe(preview)}`);
      context.say(
        `An update is waiting. Install it: ${context.program} update --env ${context.environment.name}`,
      );
      source.remove();
      return "waiting";
    }
  } catch (error) {
    source.remove();
    throw error;
  }
  await perform(context, you, preflightStep(), "root", (status) =>
    status === PREFLIGHT_DISK_STATUS ? "DISK" : undefined,
  );
  await release(context, source, spec);
  return "installed";
}

/** Exit status 3 means the report itself worked and found something to fix. */
export async function databaseStatus(context: Context) {
  const you = admin(context);
  await requireLogin(context, you);
  const step = databaseStatusStep();
  context.say(`\n== ${step.title}  [${you.user}@${context.environment.host}]`);
  const status = await you.run(step, "root");
  if (status === DATABASE_PROBLEMS)
    throw new CommandError("The database needs attention: see the lines marked PROBLEM above.");
  if (status !== 0) throw new CommandError(`The database report failed with status ${status}.`);
}

const placeholderCommit = (ref: string) => (/^[0-9a-f]{7,40}$/.test(ref) ? ref : "0".repeat(12));

/** The release is live when this runs: a failure here is DNS, the certificate or the firewall, which no rollback would fix. */
async function checkPublicAddress(context: Context) {
  const address = `https://${context.environment.domain}/readyz`;
  try {
    const answer = await fetch(address, { signal: AbortSignal.timeout(15_000) });
    if (answer.ok) return context.say(`\nDeployed: https://${context.environment.domain}`);
    context.say(
      `\nwarning: ${address} answered ${answer.status}. Check: ${context.program} logs --all`,
    );
  } catch (error) {
    context.say(
      `\nwarning: ${address} could not be reached (${(error as Error).message}). Check the DNS record and: ${context.program} logs --all`,
    );
  }
}

export async function rollback(context: Context, to?: string) {
  const you = admin(context);
  await requireLogin(context, you);
  await perform(context, you, rollbackStep(to));
}

export async function migrate(context: Context) {
  const you = admin(context);
  await requireLogin(context, you);
  await perform(context, you, migrateStep("current"));
}

export async function restart(context: Context) {
  const you = admin(context);
  await requireLogin(context, you);
  await perform(context, you, restartStep());
}

export async function status(context: Context) {
  const you = admin(context);
  await requireLogin(context, you);
  await perform(context, you, statusStep());
  await printLastUpdate(context, you);
}

/**
 * The block after the status steps: how the last update ended, from the file the updater keeps (the admin user owns it, so no sudo). A
 * release made from a computer is recorded there when the updater starts again (apps/cli `recordExternalChange`).
 */
async function printLastUpdate(context: Context, you: Remote) {
  let text: string | undefined;
  try {
    text = await you.capture(`cat ${PATHS.updater}/last-update.json 2>/dev/null || true`);
  } catch {
    text = undefined;
  }
  // A dry run only prints the command it would send.
  if (context.mode === "dry-run") return;
  const result =
    text === undefined
      ? undefined
      : text.trim() === ""
        ? null
        : (readLastUpdateText(text) ?? undefined);
  for (const line of formatLastUpdate(result, new Date())) context.say(line);
}

export async function logs(context: Context, options: { follow: boolean; all: boolean }) {
  const units = options.all ? ["zetta", "caddy", "postgresql"] : ["zetta"];
  const command = `sudo journalctl ${units.map((unit) => `-u ${unit}`).join(" ")} -n 200 ${options.follow ? "-f" : "--no-pager"}`;
  await admin(context).interactive(command);
}

/** The command that signs an agent CLI in as the user bot runs use. */
export function loginCommand(context: Context, agent: Agent, account?: string): string {
  const { environment, versions } = context;
  if (!environment.agents.includes(agent))
    throw new CommandError(`The environment ${environment.name} does not install ${agent}.`);
  // Pi signs in to one of several providers, which the app asks for.
  if (agent === "pi")
    throw new CommandError("Sign Pi in from the app: Studio > Accounts, then pick the plan.");
  const program = agent === "claude-code" ? "claude auth login" : "codex login --device-auth";
  if (environment.sandbox === "host")
    return `sudo -u ${APP_USER} -H env -C ${PATHS.home} PATH=${SERVICE_PATH} ${program}`;
  if (!account || !/^[A-Za-z0-9_-]{1,100}$/.test(account))
    throw new CommandError(
      "In the podman sandbox every person signs in apart, in Studio > Accounts. To do it from here, pass --account <their Zetta user id>.",
    );
  const home = `${PATHS.harnessHomes}/${account}/${agent}`;
  const script = [
    `cd ${PATHS.home}`,
    `export XDG_RUNTIME_DIR=/run/user/$(id -u)`,
    `mkdir -p -m 700 ${home}`,
    `exec podman run --rm -it --user "$(id -u):$(id -g)" -v ${home}:/home/agent:rw -e HOME=/home/agent ${harnessImage(versions)} ${program}`,
  ].join(" && ");
  return `sudo -u ${APP_USER} -H bash -c ${quote(script)}`;
}

export async function login(context: Context, agent: Agent, account?: string) {
  const command = loginCommand(context, agent, account);
  const status = await admin(context).interactive(command);
  if (status !== 0) throw new CommandError(`The sign-in ended with status ${status}.`);
}

export async function backup(context: Context, pullTo: string | undefined) {
  const you = admin(context);
  await requireLogin(context, you);
  if (pullTo === undefined) return perform(context, you, backupStep());
  const newest = await you.capture(NEWEST_BACKUP, "root");
  if (context.mode === "dry-run") return;
  const found = new RegExp(`^${PATHS.backups}/[a-z]+/(\\d{8}T\\d{6}Z)$`).exec(newest);
  if (!found) throw new CommandError("There is no backup on the server yet: run `infra backup`.");
  mkdirSync(pullTo, { recursive: true, mode: 0o700 });
  const folder = join(pullTo, found[1]!);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  const archive = `${folder}.tar`;
  try {
    await you.download(`tar -C ${quote(newest)} -cf - .`, archive, "root");
    const unpack = Bun.spawn(["tar", "-xf", archive, "-C", folder], { stderr: "inherit" });
    if ((await unpack.exited) !== 0) throw new CommandError("The backup could not be unpacked.");
  } finally {
    rmSync(archive, { force: true });
  }
  context.say(`Saved ${newest} to ${folder}`);
}

export async function secret(context: Context, which: "backup" | "setup-key") {
  const you = admin(context);
  await requireLogin(context, you);
  const name = which === "backup" ? "ZETTA_CONNECTION_KEY" : "ZETTA_SETUP_KEY";
  const line = await you.capture(`grep '^${name}=' ${PATHS.secretsEnv}`, "root");
  context.say(
    which === "backup"
      ? `Keep this in your password manager. Without it, a restored database cannot open the saved connections.\n${line}`
      : `Paste this when Zetta asks for the setup key.\n${line}`,
  );
}

export async function shell(context: Context) {
  await admin(context).interactive();
}
