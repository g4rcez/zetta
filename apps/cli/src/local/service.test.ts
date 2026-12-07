import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Exec, ExecResult } from "./exec";
import { zettaPaths, type LocalInstall } from "./install";
import {
  plistText,
  registerService,
  serviceOf,
  serviceRegistered,
  serviceRunning,
  startService,
  stopService,
  unitText,
  type ServiceEnv,
} from "./service";

const ok = (out = ""): ExecResult => ({ code: 0, out });
const no = (out = ""): ExecResult => ({ code: 1, out });

let home = "";
let dir = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "zetta-service-"));
  dir = join(home, "zetta");
  mkdirSync(join(dir, ".zetta"), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const installOf = (folder = dir): LocalInstall => ({
  dir: folder,
  runtime: "docker",
  paths: zettaPaths(folder),
  apiUrl: "http://127.0.0.1:3000",
});
const linux = (extra: ServiceEnv = {}): ServiceEnv => ({
  platform: "linux",
  uid: 1000,
  home,
  user: "zetta-test",
  ...extra,
});
const mac = (): ServiceEnv => ({ platform: "darwin", uid: 501, home, path: "/usr/bin" });

function played(...rules: Array<[RegExp, ExecResult]>) {
  const calls: string[] = [];
  const exec: Exec = async (command) => {
    const line = command.join(" ");
    calls.push(line);
    for (const [match, answer] of rules) if (match.test(line)) return answer;
    return ok();
  };
  return { exec, calls };
}

const PROGRAM = ["/home/agent/zetta/.zetta/bin/zetta"];

describe("which service an install gets", () => {
  test("the default folder has the plain name, another folder one of its own", () => {
    expect(serviceOf(installOf(), linux())?.name).toBe("zetta-updater");
    const other = serviceOf(installOf(join(home, "scratch")), linux())?.name;
    expect(other).toMatch(/^zetta-updater-[0-9a-f]{8}$/);
    expect(serviceOf(installOf(join(home, "scratch")), mac())?.name).toMatch(
      /^app\.zettabot\.updater\.[0-9a-f]{8}$/,
    );
  });

  test("root gets a system unit, anybody else a unit of their own, macOS an agent", () => {
    expect(serviceOf(installOf(), linux({ uid: 0 }))).toEqual({
      kind: "systemd-system",
      name: "zetta-updater",
      file: "/etc/systemd/system/zetta-updater.service",
    });
    expect(serviceOf(installOf(), linux())?.file).toBe(
      join(home, ".config", "systemd", "user", "zetta-updater.service"),
    );
    expect(serviceOf(installOf(), mac())).toEqual({
      kind: "launchd",
      name: "app.zettabot.updater",
      file: join(home, "Library", "LaunchAgents", "app.zettabot.updater.plist"),
    });
  });

  test("a computer with no manager Zetta knows has none", () => {
    expect(serviceOf(installOf(), { platform: "win32", home })).toBeUndefined();
  });
});

describe("the text of the unit and the agent", () => {
  test("the unit starts the program, keeps it started and says it is a service", () => {
    const service = serviceOf(installOf(), linux())!;
    const text = unitText(service, installOf(), PROGRAM);
    expect(text).toContain(`ExecStart="${PROGRAM[0]}" "supervise"`);
    expect(text).toContain(`Environment="ZETTA_DIR=${dir}"`);
    expect(text).toContain("Environment=ZETTA_SERVICE=1");
    expect(text).toContain("Restart=always");
    expect(text).toContain("WantedBy=default.target");
    expect(unitText({ ...service, kind: "systemd-system" }, installOf(), PROGRAM)).toContain(
      "WantedBy=multi-user.target",
    );
  });

  test("a folder with a space or a % is quoted for systemd", () => {
    const folder = join(home, "my 100% zetta");
    const text = unitText(serviceOf(installOf(folder), linux())!, installOf(folder), [
      "/a b/zetta",
    ]);
    expect(text).toContain('ExecStart="/a b/zetta" "supervise"');
    expect(text).toContain("my 100%% zetta");
  });

  test("the agent loads at login, restarts, and carries a PATH with the container engine", () => {
    const service = serviceOf(installOf(), mac())!;
    const text = plistText(service, installOf(), PROGRAM, "/opt/homebrew/bin:/usr/bin");
    expect(text).toContain("<string>app.zettabot.updater</string>");
    expect(text).toContain(`<string>${PROGRAM[0]}</string>\n    <string>supervise</string>`);
    expect(text).toContain("<key>RunAtLoad</key>\n  <true/>");
    expect(text).toContain("<key>KeepAlive</key>\n  <true/>");
    expect(text).toContain("<key>ZETTA_SERVICE</key>\n    <string>1</string>");
    expect(text).toContain("<string>/opt/homebrew/bin:/usr/bin</string>");
  });

  test("characters XML reads are escaped", () => {
    const folder = join(home, "a&b");
    const text = plistText(
      serviceOf(installOf(folder), mac())!,
      installOf(folder),
      PROGRAM,
      "/bin",
    );
    expect(text).toContain("a&amp;b");
  });
});

describe("registering, starting and stopping", () => {
  test("a user unit is written, enabled and kept on with nobody logged in; the second time nothing is reloaded", async () => {
    const first = played();
    expect(await registerService(installOf(), PROGRAM, first.exec, linux())).toEqual({
      state: "done",
      note: "",
    });
    const service = serviceOf(installOf(), linux())!;
    expect(readFileSync(service.file, "utf8")).toContain("Restart=always");
    expect(first.calls).toEqual([
      "systemctl --user --version",
      "systemctl --user daemon-reload",
      "systemctl --user enable zetta-updater",
      "loginctl enable-linger zetta-test",
    ]);
    const second = played();
    await registerService(installOf(), PROGRAM, second.exec, linux());
    expect(second.calls).not.toContain("systemctl --user daemon-reload");
    expect(serviceRegistered(installOf(), linux())).toBe(true);
  });

  test("a refused linger is said, and the service still counts as registered", async () => {
    const { exec } = played([/enable-linger/, no("not allowed")]);
    const answer = await registerService(installOf(), PROGRAM, exec, linux());
    expect(answer.state).toBe("done");
    expect(answer.note).toContain("stops when you log out");
  });

  test("with no systemd the answer is unavailable and nothing is written", async () => {
    const { exec } = played([/--version/, { code: 127, out: "systemctl: not found" }]);
    const answer = await registerService(installOf(), PROGRAM, exec, linux());
    expect(answer.state).toBe("unavailable");
    expect(existsSync(serviceOf(installOf(), linux())!.file)).toBe(false);
  });

  test("on macOS only the agent file is written; launchd loads it when it is started", async () => {
    const { exec, calls } = played();
    expect((await registerService(installOf(), PROGRAM, exec, mac())).state).toBe("done");
    expect(calls).toEqual([]);
    expect(existsSync(serviceOf(installOf(), mac())!.file)).toBe(true);
  });

  test("start enables and starts the unit; a unit that runs is left alone", async () => {
    await registerService(installOf(), PROGRAM, played().exec, linux());
    const idle = played([/is-active/, no()]);
    expect((await startService(installOf(), idle.exec, linux())).state).toBe("done");
    expect(idle.calls).toContain("systemctl --user enable --now zetta-updater");
    const running = played();
    await startService(installOf(), running.exec, linux());
    expect(running.calls.filter((c) => c.includes("enable --now"))).toHaveLength(0);
  });

  test("restart replaces a unit that runs, which is how a new program takes over", async () => {
    await registerService(installOf(), PROGRAM, played().exec, linux());
    const { exec, calls } = played();
    await startService(installOf(), exec, linux(), "restart");
    expect(calls).toContain("systemctl --user restart zetta-updater");
  });

  test("start with nothing registered says so instead of failing", async () => {
    const { exec } = played();
    expect((await startService(installOf(), exec, linux())).state).toBe("unavailable");
  });

  test("launchd is unloaded, then loaded, from the gui domain and then the user domain", async () => {
    await registerService(installOf(), PROGRAM, played().exec, mac());
    const idle = played([/print/, no()]);
    expect((await startService(installOf(), idle.exec, mac())).state).toBe("done");
    expect(idle.calls).toContain("launchctl bootout gui/501/app.zettabot.updater");
    expect(idle.calls.at(-1)).toContain("launchctl bootstrap gui/501 ");
    const sshOnly = played(
      [/print/, no()],
      [/gui\/501/, no("Domain does not support specified action")],
    );
    expect((await startService(installOf(), sshOnly.exec, mac())).state).toBe("done");
    expect(sshOnly.calls.at(-1)).toContain("launchctl bootstrap user/501 ");
  });

  test("whether it runs comes from the manager", async () => {
    await registerService(installOf(), PROGRAM, played().exec, mac());
    expect(
      await serviceRunning(installOf(), played([/print/, ok("state = running")]).exec, mac()),
    ).toBe(true);
    expect(
      await serviceRunning(installOf(), played([/print/, ok("state = waiting")]).exec, mac()),
    ).toBe(false);
    expect(await serviceRunning(installOf(), played().exec, linux())).toBeUndefined();
  });

  test("stop takes it out of the boot and deletes the file, on systemd and on launchd", async () => {
    await registerService(installOf(), PROGRAM, played().exec, linux());
    const unit = played();
    expect(await stopService(installOf(), unit.exec, linux())).toBe(true);
    expect(unit.calls).toContain("systemctl --user disable --now zetta-updater");
    expect(serviceRegistered(installOf(), linux())).toBe(false);

    await registerService(installOf(), PROGRAM, played().exec, mac());
    const agent = played();
    expect(await stopService(installOf(), agent.exec, mac())).toBe(true);
    expect(agent.calls).toContain("launchctl bootout gui/501/app.zettabot.updater");
    expect(serviceRegistered(installOf(), mac())).toBe(false);
  });

  test("stop with nothing registered does nothing", async () => {
    const { exec, calls } = played();
    expect(await stopService(installOf(), exec, linux())).toBe(false);
    expect(calls).toEqual([]);
  });
});
