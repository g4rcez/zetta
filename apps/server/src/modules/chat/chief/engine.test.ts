// The Chief's `zetta:engine` block: who may use it, what it reads, that installing is a card (never remembered), that approving starts the
// download, and when a turn may carry it at all. Engine state is faked through the installer's own seams; nothing is downloaded.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { canRemember, NEVER_REMEMBERED_TOOLS } from "../approval-rules";
import { forgetHarnessVersions } from "../harness";
import { parseTools } from "../tools";
import { configureEngineInstall, resetEngineInstall } from "../../engines/managed";
import { applyEngine, runEngine } from "./engine";
import {
  ADMIN_BOT_KINDS,
  askedDirectly,
  CHIEF_KINDS,
  chiefOnlyMessage,
  isChiefWrite,
} from "./kinds";
import { chiefSchemas } from "./schemas";

const fence = (body: string) => "```zetta:engine\n" + body + "\n```";
const root = { userId: "root", isAdmin: true, isRoot: true } as never;
const admin = { userId: "adm", isAdmin: true, isRoot: false } as never;
const member = { userId: "mem", isAdmin: false } as never;
const chief = { kind: "chief" } as never;
const other = { kind: "bot" } as never;

let started: { engine: string; by: string }[];
const engines = {
  install: async (actor: { userId: string }, engine: string) => {
    started.push({ engine, by: actor.userId });
  },
};
const ctx = (actor: never, who: never = chief, withEngines = true) =>
  ({ actor, who, deps: withEngines ? { engines } : {} }) as never;
const run = (c: never, body: object) => runEngine(c, chiefSchemas.engine.parse(body) as never);

const saved = { runtime: process.env.ZETTA_HARNESS_RUNTIME, mode: process.env.ZETTA_MODE };
/** Which programs the computer "has", by name. */
function computerHas(...names: string[]) {
  configureEngineInstall({
    platform: "linux",
    arch: "x64",
    musl: () => false,
    which: (n) => (names.includes(n) ? "/usr/bin/true" : null),
  });
  forgetHarnessVersions();
}

beforeEach(() => {
  started = [];
  delete process.env.ZETTA_HARNESS_RUNTIME;
  delete process.env.ZETTA_MODE;
  computerHas();
});
afterEach(() => {
  resetEngineInstall();
  forgetHarnessVersions();
  for (const [key, v] of [
    ["ZETTA_HARNESS_RUNTIME", saved.runtime],
    ["ZETTA_MODE", saved.mode],
  ] as const) {
    if (v === undefined) delete process.env[key];
    else process.env[key] = v;
  }
});

describe("zetta:engine as a block", () => {
  test("is parsed, is a chief kind only, and its install is a write", () => {
    const parsed = parseTools(fence('{"action":"install","engine":"codex"}'));
    expect(parsed.calls.map((c) => c.kind)).toEqual(["engine"]);
    expect(CHIEF_KINDS.has("engine")).toBe(true);
    // The administrator's own bots do not get it: only the Chief does.
    expect(ADMIN_BOT_KINDS.has("engine")).toBe(false);
    expect(chiefOnlyMessage("engine")).toContain("only the chief");
    expect(isChiefWrite({ kind: "engine", args: { action: "install" } })).toBe(true);
    expect(isChiefWrite({ kind: "engine", args: { action: "list" } })).toBe(false);
  });

  test("an unknown action or an extra field is refused", () => {
    expect(parseTools(fence('{"action":"uninstall","engine":"codex"}')).rejected).toHaveLength(1);
    expect(
      parseTools(fence('{"action":"install","engine":"codex","path":"/bin"}')).rejected,
    ).toHaveLength(1);
  });

  test("an install card is never remembered", () => {
    expect(NEVER_REMEMBERED_TOOLS.has("engine")).toBe(true);
    expect(canRemember("chief_action", { tool: "engine", op: "install", engine: "codex" })).toBe(
      false,
    );
  });
});

describe("who may use it", () => {
  test("only root: an administrator who is not root, and a member, are refused for every action", async () => {
    for (const actor of [admin, member])
      for (const body of [{ action: "list" }, { action: "install", engine: "codex" }]) {
        const out = await run(ctx(actor), body);
        expect(out).toMatchObject({ error: expect.stringContaining("root") });
      }
  });

  test("a bot that is not the Chief is refused even for root", async () => {
    const out = await run(ctx(root, other), { action: "install", engine: "codex" });
    expect("error" in out).toBe(true);
  });

  test("a server that cannot install says so", async () => {
    const out = await run(ctx(root, chief, false), { action: "list" });
    expect(out).toEqual({ error: "installing agent CLIs is not available on this server." });
  });
});

describe("list", () => {
  test("says what is installed and how a missing one can be put in place", async () => {
    computerHas("claude");
    const out = (await run(ctx(root), { action: "list" })) as { read: string };
    expect(out.read.startsWith("engine.list:\n")).toBe(true);
    const rows = JSON.parse(out.read.slice("engine.list:\n".length)) as {
      engine: string;
      installed: boolean;
      canInstallHere?: boolean;
    }[];
    expect(rows.map((r) => r.engine)).toEqual(["claude-code", "codex", "pi"]);
    expect(rows.find((r) => r.engine === "claude-code")).toMatchObject({ installed: true });
    expect(rows.find((r) => r.engine === "codex")).toMatchObject({
      installed: false,
      canInstallHere: true,
    });
  });

  test("where runs happen in a container the command to rebuild the image is given, not a button", async () => {
    process.env.ZETTA_HARNESS_RUNTIME = "docker";
    forgetHarnessVersions();
    // The container probe finds nothing: no image is built in a test.
    process.env.ZETTA_DOCKER_BIN = "/usr/bin/false";
    try {
      const out = (await run(ctx(root), { action: "list" })) as { read: string };
      const codex = JSON.parse(out.read.slice("engine.list:\n".length)).find(
        (r: { engine: string }) => r.engine === "codex",
      );
      expect(codex.canInstallHere).toBe(false);
      expect(codex.command).toContain("build");
    } finally {
      delete process.env.ZETTA_DOCKER_BIN;
    }
  });
});

describe("install", () => {
  test("is a card that names the engine and its pinned version, and starts nothing yet", async () => {
    const out = await run(ctx(root), { action: "install", engine: "codex" });
    if (!("plan" in out)) throw new Error("expected a plan");
    expect(out.plan.title).toBe("Install Codex on this server");
    expect(out.plan.patch).toEqual({ tool: "engine", op: "install", engine: "codex" });
    expect(JSON.stringify(out.plan.diff)).toContain("checksum");
    expect(started).toEqual([]);
  });

  test("takes the engine by name, label or program", async () => {
    for (const name of ["Claude Code", "claude", "claude-code", "CLAUDE"]) {
      const out = await run(ctx(root), { action: "install", engine: name });
      expect(out).toMatchObject({ plan: { patch: { engine: "claude-code" } } });
    }
  });

  test("an engine Zetta cannot install is refused, naming the ones it can", async () => {
    const out = await run(ctx(root), { action: "install", engine: "cursor" });
    expect(out).toMatchObject({ error: expect.stringContaining("Claude Code, Codex, Pi") });
  });

  test("one that is already there is refused", async () => {
    computerHas("codex");
    expect(await run(ctx(root), { action: "install", engine: "codex" })).toEqual({
      error: "Codex is already installed.",
    });
  });

  test("a server that cannot download for this computer gives the manual command", async () => {
    configureEngineInstall({ platform: "win32" });
    forgetHarnessVersions();
    const out = await run(ctx(root), { action: "install", engine: "claude-code" });
    expect(out).toMatchObject({
      error: expect.stringContaining("irm https://claude.ai/install.ps1"),
    });
  });

  test("a server for many organizations installs nothing on itself", async () => {
    process.env.ZETTA_MODE = "app";
    const out = await run(ctx(root), { action: "install", engine: "pi" });
    expect("error" in out).toBe(true);
  });
});

describe("approving", () => {
  test("starts the download for the person who approved, and says where to follow it", async () => {
    const line = await applyEngine(ctx(root), { tool: "engine", op: "install", engine: "pi" });
    expect(started).toEqual([{ engine: "pi", by: "root" }]);
    expect(line).toContain("Pi is downloading");
    expect(line).toContain("/studio/accounts?engine=pi");
  });

  test("a card naming anything else is refused", async () => {
    await expect(
      applyEngine(ctx(root), { tool: "engine", op: "install", engine: "cursor" }),
    ).rejects.toThrow();
    expect(started).toEqual([]);
  });
});

describe("when a turn may carry it", () => {
  test("only the person's own message in a direct chat", () => {
    expect(askedDirectly({ policy: "default", startedBy: "user_message" })).toBe(true);
  });

  test("not a turn the server started (a routine, a notice, a resumed run)", () => {
    expect(askedDirectly({ policy: "default", startedBy: "server" })).toBe(false);
    expect(askedDirectly({ policy: "default" })).toBe(false);
    expect(askedDirectly(undefined)).toBe(false);
  });

  test("not a room, which is where another bot's escalation arrives", () => {
    expect(askedDirectly({ policy: "default", startedBy: "user_message", discussionId: "d" })).toBe(
      false,
    );
  });

  test("not a goal loop, outside people, or a chat beside someone else's bot", () => {
    for (const extra of [{ loopId: "l" }, { shared: "nearby" }, { shared: "bot" }])
      expect(askedDirectly({ policy: "default", startedBy: "user_message", ...extra })).toBe(false);
    expect(askedDirectly({ policy: "inbound", startedBy: "user_message" })).toBe(false);
  });
});
