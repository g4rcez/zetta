import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseEnvSchema } from "../../../../apps/server/src/env-schema";
import entry from "../../environments/production";
import { type Environment, parseEnvironment } from "./environment";
import { file, quote, script } from "../core/shell";
import { publicKeyLine } from "./steps/access";
import { SECRET_NAMES } from "./steps/app";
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
import { accountStep, adminUserStep, hostSteps, sshdStep } from "./steps";
import { databaseStatusStep } from "./steps/database-status";
import { agentsStep } from "./steps/runtime";
import {
  appEnv,
  backupScript,
  caddyfile,
  environmentSnapshot,
  restoreScript,
  serviceUnit,
  updaterUnit,
} from "./templates/app";
import { readServerEnvironment } from "./server";
import { nftables, SSH_PORTS, sshd } from "./templates/host";
import { majorUpgradeCheck, pgHba, postgresConf } from "./templates/postgres";
import { findWorkspace, resolveVersions } from "../core/workspace";

const values = { DEPLOY_HOST: "203.0.113.7", DEPLOY_DOMAIN: "zetta.example.invalid" };
const workspace = findWorkspace();
const repoRoot = workspace.root!;
const production = parseEnvironment("production", entry.define, values);
// The two sandboxes, whichever the production environment picks.
const environment: Environment = { ...production, sandbox: "host", agents: ["claude-code"] };
const podman: Environment = { ...production, sandbox: "podman", agents: ["claude-code", "codex"] };
const versions = resolveVersions(workspace);
const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIexample me@example.invalid";
const ID = "20261125T120000Z-0123456789ab";

/** bash reads a script without running it. */
function syntaxError(source: string) {
  const checked = Bun.spawnSync(["bash", "-n"], { stdin: new TextEncoder().encode(source) });
  return checked.exitCode === 0 ? "" : checked.stderr.toString();
}

const allSteps = (on: Environment) => [
  accountStep(),
  adminUserStep(on, KEY),
  sshdStep(),
  ...hostSteps(on, versions),
  preflightStep(),
  prepareStep(ID),
  installStep(ID),
  backupStep(),
  migrateStep(ID),
  migrateStep("current"),
  activateStep(ID),
  rollbackStep(),
  rollbackStep("0123456"),
  pruneStep(5),
  restartStep(),
  statusStep(),
  databaseStatusStep(),
  capacityStep("zetta update --env production"),
  updaterRestartStep(),
];

describe("remote scripts", () => {
  test.each([
    ["host", environment],
    ["podman", podman],
  ] as const)("every script of the %s sandbox is valid bash", (_, on) => {
    for (const step of allSteps(on))
      expect([step.id, syntaxError(step.script)]).toEqual([step.id, ""]);
  });

  test("the scripts written to the server are valid bash", () => {
    for (const source of [
      backupScript(environment),
      restoreScript(),
      majorUpgradeCheck(),
      NEWEST_BACKUP,
    ])
      expect(syntaxError(source)).toBe("");
  });

  test("a script cannot be eaten by a command that reads stdin", () => {
    const text = script("cat\necho after");
    expect(text.startsWith("{\n")).toBe(true);
    expect(text.trimEnd().endsWith("} </dev/null")).toBe(true);
    const run = Bun.spawnSync(["bash", "-s"], { stdin: new TextEncoder().encode(text) });
    expect(run.stdout.toString()).toContain("after");
  });

  test("a quoted word is passed as it is", () => {
    const word = `a 'b' $(id) "c" \\d`;
    const run = Bun.spawnSync(["bash", "-c", `printf %s ${quote(word)}`]);
    expect(run.stdout.toString()).toBe(word);
  });

  test("a file that holds the heredoc marker is refused", () => {
    expect(() => file({ path: "/x", content: "a\n__FILE__\nrm -rf /" })).toThrow();
  });

  test("a release name or a commit cannot carry a command", () => {
    for (const bad of ["x", `${ID};id`, "../current", "$(id)"]) {
      expect(() => activateStep(bad)).toThrow();
      expect(() => prepareStep(bad)).toThrow();
      expect(() => migrateStep(bad)).toThrow();
      expect(() => rollbackStep(bad)).toThrow();
    }
  });

  test("the account check passes a free name and Zetta's own account, and refuses a person's login", () => {
    const stubs = mkdtempSync(join(tmpdir(), "zetta-accounts-"));
    // Stand-ins for the two programs the check asks: STUB_HOME is the home of the account, empty when there is none.
    writeFileSync(join(stubs, "id"), '#!/bin/sh\n[ -n "$STUB_HOME" ]\n', { mode: 0o755 });
    writeFileSync(
      join(stubs, "getent"),
      '#!/bin/sh\necho "zetta:x:1001:1001::$STUB_HOME:/bin/bash"\n',
      { mode: 0o755 },
    );
    const check = (home: string) =>
      Bun.spawnSync(["bash"], {
        stdin: new TextEncoder().encode(accountStep().script),
        env: { PATH: `${stubs}:/usr/bin:/bin`, STUB_HOME: home },
      });
    expect(check("").exitCode).toBe(0);
    expect(check("/var/lib/zetta").exitCode).toBe(0);
    // A person's login of that name: its home is wherever the system puts people.
    const taken = check("/people/zetta");
    expect(taken.exitCode).toBe(1);
    expect(taken.stderr.toString()).toContain("already exists, with the home /people/zetta");
    rmSync(stubs, { recursive: true, force: true });
  });

  test("Zetta runs as one program, and the steps never start it another way", () => {
    const unit = serviceUnit(environment);
    expect(unit).toContain("ExecStart=/srv/zetta/current/zetta-server\n");
    expect(unit).toContain("WorkingDirectory=/srv/zetta/current\n");
    // The packages with a native part are found through this, and nowhere else.
    expect(unit).toContain("Environment=NODE_PATH=/srv/zetta/current/node_modules\n");
    expect(appEnv(environment)).toContain("ZETTA_WEB_DIST=/srv/zetta/current/web\n");
    expect(migrateStep(ID).script).toContain("./zetta-server migrate");
    expect(databaseStatusStep().script).toContain(
      "/srv/zetta/current/zetta-server migrate --pending",
    );
    for (const step of allSteps(podman)) {
      expect([step.id, /dist\/index\.mjs|scripts\/migrate\.ts/.test(step.script)]).toEqual([
        step.id,
        false,
      ]);
    }
  });

  test("a release without the program is never switched to", () => {
    for (const step of [activateStep(ID), rollbackStep(), restartStep()]) {
      const refuse = step.script.indexOf('[ -x "$target/zetta-server" ] || fail');
      expect([step.id, refuse > -1]).toEqual([step.id, true]);
      expect(refuse).toBeLessThan(step.script.indexOf('point_at "$target"'));
    }
  });

  test("a deploy stops early on a server whose unit starts Zetta the old way", () => {
    expect(preflightStep().script).toContain(
      "grep -qx 'ExecStart=/srv/zetta/current/zetta-server' /etc/systemd/system/zetta.service || fail",
    );
  });

  test("a deploy that stops for lack of disk ends with a status of its own, so an update can say so", () => {
    expect(preflightStep().script).toContain(`exit ${PREFLIGHT_DISK_STATUS}`);
    expect(PREFLIGHT_DISK_STATUS).toBe(28);
  });

  test("bootstrap leaves an old release running instead of restarting it into a unit it cannot serve", () => {
    const services = hostSteps(environment, versions).find((step) => step.id === "services")!;
    const guard = services.script.indexOf("if [ ! -x /srv/zetta/current/zetta-server ]; then");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(services.script.indexOf("systemctl restart zetta"));
  });

  test("native packages are shared with the running release when the list is the same", () => {
    const text = installStep(ID).script;
    expect(text).toContain("cmp -s package.json /srv/zetta/current/package.json");
    expect(text.indexOf("cp -al /srv/zetta/current/node_modules node_modules")).toBeLessThan(
      text.indexOf("bun install --production"),
    );
  });

  test("packages come first, caddy and the units last", () => {
    const order = hostSteps(environment, versions).map((step) => step.id);
    expect(order.indexOf("packages")).toBe(0);
    expect(order.indexOf("app-user")).toBeGreaterThan(order.indexOf("postgres"));
    expect(order.slice(-2)).toEqual(["caddy", "services"]);
    expect(order).not.toContain("podman");
    expect(hostSteps(podman, versions).map((step) => step.id)).toContain("podman");
  });

  test("a migration stops Zetta and backs up before the role is a superuser, and always takes that back", () => {
    const text = migrateStep(ID).script;
    const at = (line: string) => {
      const found = text.indexOf(line);
      expect([line, found > -1]).toEqual([line, true]);
      return found;
    };
    const trap = at("trap close EXIT");
    const stop = at("systemctl stop zetta");
    const backup = at("zetta-backup deploy");
    const grant = at("ALTER ROLE zetta SUPERUSER");
    expect([trap, stop, backup, grant]).toEqual(
      [trap, stop, backup, grant].toSorted((a, b) => a - b),
    );
    expect(at("\n  migrator\n")).toBeGreaterThan(grant);
    expect(text).toMatch(/close\(\) \{\s+sql -c 'ALTER ROLE zetta NOSUPERUSER'/);
  });
});

describe("files on the server", () => {
  test("Postgres listens on no network and trusts only the Linux user", () => {
    expect(postgresConf(environment)).toContain("listen_addresses = ''");
    expect(pgHba()).not.toMatch(/^host/m);
    expect(pgHba()).toMatch(/^local\s+zetta\s+zetta\s+peer$/m);
  });

  test("the firewall opens SSH and the web, and nothing of Zetta or Postgres", () => {
    const rules = nftables();
    expect(rules).toContain("policy drop");
    expect(rules).toContain(`tcp dport { ${SSH_PORTS} } accept`);
    expect(rules).toContain("tcp dport { 80, 443 } accept");
    expect(rules).not.toMatch(/dport.*\b(3000|5432)\b/);
    expect(rules).not.toContain("flush ruleset");
  });

  test("the firewall asks the server which ports SSH uses, whatever you connect to", () => {
    const forwarded = { ...environment, ssh: { ...environment.ssh, port: 2222 } };
    const firewall = hostSteps(forwarded, versions).find((step) => step.id === "firewall")!;
    expect(firewall.script).toContain("sshd -T");
    expect(firewall.script).not.toContain("2222");
  });

  test("sshd takes keys only", () => {
    expect(sshd()).toContain("PermitRootLogin no");
    expect(sshd()).toContain("PasswordAuthentication no");
  });

  test("the proxy does not buffer or compress the live stream", () => {
    const config = caddyfile(environment);
    expect(config).toContain("zetta.example.invalid {");
    expect(config).toContain("flush_interval -1");
    expect(config).toContain("@page not path /api/*");
    expect(config).not.toContain("email");
  });

  test("the proxy's admin API is on a socket of its own user, never on a port every process reaches", () => {
    for (const config of [
      caddyfile(environment),
      caddyfile({ ...environment, acmeEmail: "ops@example.invalid" }),
    ])
      expect(config).toMatch(
        /^# Managed by packages\/infra\.\n\{\n\tadmin unix\/\/run\/caddy\/admin\.socket\n/,
      );
  });

  test("no other site can frame Zetta, and the server's own policy for people's files stays", () => {
    const config = caddyfile(environment);
    expect(config).toContain('X-Frame-Options "SAMEORIGIN"');
    expect(config).toContain(`?Content-Security-Policy "frame-ancestors 'self'"`);
  });

  test("slow statements are logged without their values", () => {
    const config = postgresConf(environment);
    expect(config).toContain("log_min_duration_statement = 2s");
    expect(config).toContain("log_parameter_max_length = 0");
  });

  test("the certificate address is named when there is one", () => {
    expect(caddyfile({ ...environment, acmeEmail: "ops@example.invalid" })).toContain(
      "email ops@example.invalid",
    );
  });

  test("the unit is closed down on the host and open to Podman's needs in that sandbox", () => {
    const unit = serviceUnit(environment);
    expect(unit).toContain("User=zetta");
    expect(unit).toContain("NoNewPrivileges=true");
    expect(unit).toContain("ProtectHome=true");
    expect(unit).toContain("OOMPolicy=continue");
    const sandboxed = serviceUnit(podman);
    expect(sandboxed).not.toContain("NoNewPrivileges");
    expect(sandboxed).not.toContain("PrivateTmp");
    expect(sandboxed).toContain("EnvironmentFile=/etc/zetta/sandbox.env");
  });

  test("podman runs get a network of their own each", () => {
    expect(appEnv(podman)).toContain("ZETTA_HARNESS_NETWORK=pasta\n");
    expect(appEnv(environment)).not.toContain("ZETTA_HARNESS");
  });

  test("the sign-in key is kept as a key, without the comment that names a person", () => {
    expect(publicKeyLine(KEY)).toBe("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIexample zetta-deploy");
    expect(() => publicKeyLine("-----BEGIN OPENSSH PRIVATE KEY-----")).toThrow();
    expect(() => publicKeyLine("ssh-ed25519 abc\nssh-ed25519 def")).toThrow();
  });
});

describe("the updater on the server", () => {
  test("it runs the program of the running release as the admin user, at low priority, and restarts when it exits", () => {
    const unit = updaterUnit(environment);
    expect(unit).toContain(`User=${environment.ssh.user}\n`);
    expect(unit).toContain("ExecStart=/srv/zetta/current/zetta supervise --vps\n");
    expect(unit).toContain("ConditionPathExists=/srv/zetta/current/zetta\n");
    expect(unit).toContain("Restart=always\n");
    expect(unit).toContain("Nice=10\n");
    expect(unit).toContain("MemoryHigh=2G\n");
    expect(unit).toContain("StandardOutput=append:/srv/zetta/updater/updater.log\n");
    // sudo cannot run inside a sandbox with no new privileges, and every step that needs root goes through it.
    expect(unit).not.toContain("NoNewPrivileges");
    expect(unit).not.toContain("ProtectSystem");
  });

  test("bootstrap makes its folder, writes a token no one can read but root, and enables its unit", () => {
    const user = hostSteps(environment, versions).find((step) => step.id === "app-user")!.script;
    expect(user).toContain("ensure_dir /srv/zetta/updater 0755");
    expect(user).toContain("ZETTA_LAUNCHER_TOKEN");
    expect(user).toContain("openssl rand -hex 32");
    expect(user.indexOf("ZETTA_LAUNCHER_TOKEN")).toBeLessThan(user.indexOf("chmod 600"));
    const services = hostSteps(environment, versions).find(
      (step) => step.id === "services",
    )!.script;
    expect(services).toContain("/etc/systemd/system/zetta-updater.service");
    expect(services).toContain("systemctl enable --quiet zetta-updater");
    expect(services).toContain("/etc/zetta/environment.json");
  });

  test("Zetta's own settings no longer turn the update check off, so the page can offer the button", () => {
    expect(appEnv(environment)).not.toContain("ZETTA_UPDATE_CHECK");
  });

  test("the file the updater reads holds the environment without the key of the administrator's computer", () => {
    const withKey = {
      ...environment,
      ssh: { ...environment.ssh, identityFile: "/keys/id_deploy" },
    };
    const text = environmentSnapshot(withKey);
    expect(text).not.toContain("identityFile");
    expect(text).not.toContain("/keys/");
    const folder = mkdtempSync(join(tmpdir(), "zetta-snapshot-"));
    const file = join(folder, "environment.json");
    writeFileSync(file, text);
    expect(readServerEnvironment(file)).toEqual(environment);
    rmSync(folder, { recursive: true, force: true });
  });

  test("a file that is not there or not an environment is said, not crashed on", () => {
    expect(() => readServerEnvironment("/nonexistent/environment.json")).toThrow(
      /not a server that bootstrap prepared/,
    );
    const folder = mkdtempSync(join(tmpdir(), "zetta-snapshot-"));
    writeFileSync(join(folder, "bad.json"), "{ nope");
    expect(() => readServerEnvironment(join(folder, "bad.json"))).toThrow(/not readable/);
    writeFileSync(join(folder, "empty.json"), "{}");
    expect(() => readServerEnvironment(join(folder, "empty.json"))).toThrow(/not complete/);
    rmSync(folder, { recursive: true, force: true });
  });

  test("a build is refused on a server with too little memory, and says where to build instead", () => {
    const text = capacityStep("zetta update --env production").script;
    expect(text).toContain("/proc/meminfo");
    expect(text).toContain("zetta update --env production");
    const small = Bun.spawnSync(["bash", "-s"], {
      stdin: new TextEncoder().encode(text.replace("/proc/meminfo", "/dev/null")),
    });
    expect(small.exitCode).toBe(1);
    expect(small.stderr.toString()).toContain("needs about 3000 MB");
  });

  test("the program is made executable when the release has one, and a release without one still installs", () => {
    const text = installStep(ID).script;
    expect(text).toContain("if [ -f zetta ]; then chmod 0755 zetta; fi");
    expect(text).not.toContain("[ -f zetta ] ||");
  });

  test("the updater restarts only when it has a program to run, and says what to do when it has none", () => {
    const text = updaterRestartStep().script;
    expect(text).toContain("systemctl restart zetta-updater");
    expect(text).toContain("run bootstrap, then deploy again");
  });
});

describe("the settings match the server's schema", () => {
  const schema = new Map(
    parseEnvSchema(readFileSync(join(repoRoot, "apps/server/.env.schema"), "utf8")).map((entry) => [
      entry.name,
      entry,
    ]),
  );
  const written = [environment, podman].flatMap((on) =>
    [...appEnv(on).matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((found) => found[1]!),
  );

  test("every required setting is written or generated", () => {
    const missing = [...schema.values()]
      .filter((entry) => entry.required)
      .map((entry) => entry.name)
      .filter((name) => !written.includes(name) && !SECRET_NAMES.includes(name));
    expect(missing).toEqual([]);
  });

  test("every Zetta setting written is one the server declares", () => {
    expect(written.filter((name) => name.startsWith("ZETTA_") && !schema.has(name))).toEqual([]);
  });

  // The server refuses to send any response that holds the value of a secret setting. A short value such as "lax" marked secret
  // breaks every answer that contains those letters.
  test("no plain setting of the file is treated as a secret by the server", () => {
    const secret = written.filter((name) => schema.get(name)?.secret && name !== "DATABASE_URL");
    expect(secret).toEqual([]);
  });

  test("no secret is in the file that the repository renders", () => {
    for (const name of SECRET_NAMES) expect(written).not.toContain(name);
  });
});

test("Pi is installed on the server from its checked release, without Node", () => {
  const source = agentsStep({ ...environment, agents: ["pi"] }, versions).script;
  expect(source).toContain(`releases/download/v${versions.agents.pi.version}`);
  expect(source).toContain("sha256sum -c");
  expect(source).not.toContain("npm install");
  expect(syntaxError(source)).toBe("");
});
