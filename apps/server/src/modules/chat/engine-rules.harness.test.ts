// The harness under workspace rules: what a Claude Code run is given when a rule could concern its own tools (the flags, the hook, the
// token in the environment only), and nothing when none does. The CLI and the container client are shell scripts; the hook itself is
// run for real in workspace-rules/engine-hook.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bindRunStarter, setRunGuard, type RunGuardInput } from "../workspace-rules/run-guard";
import { runCli, type AgentProfile, type CliInput } from "./harness";

const folders: string[] = [];
async function folder() {
  const dir = await mkdtemp(join(tmpdir(), "zetta-rules-"));
  folders.push(dir);
  return dir;
}
/** A CLI that says its version and writes down what each run was given. */
async function fakeCli(version = "2.1.312 (Claude Code)") {
  const dir = await folder();
  const path = join(dir, "claude");
  await writeFile(
    path,
    `#!/bin/sh
case "$*" in *--version) echo "${version}"; exit 0 ;; esac
printf '%s\\n' "$@" > "${dir}/args"
env > "${dir}/env"
prev=""
for a in "$@"; do
  [ "$prev" = "--plugin-dir" ] && [ -f "$a/skills/x/SKILL.md" ] && cat "$a/skills/x/SKILL.md" > "${dir}/skill"
  prev="$a"
done
echo '{"type":"result","subtype":"success","is_error":false,"result":"ok"}'
`,
  );
  await chmod(path, 0o755);
  const read = (name: string) => readFile(join(dir, name), "utf8").catch(() => "");
  return { path, args: () => read("args"), env: () => read("env"), skill: () => read("skill") };
}

const TOKEN = "t".repeat(43);
const URL = "http://127.0.0.1:1/api/run-tools/rules";
function guard(concerned = true) {
  const asked: RunGuardInput[] = [];
  let revoked = 0;
  setRunGuard(async (run) => {
    asked.push(run);
    return concerned ? { url: URL, token: TOKEN, revoke: () => void revoked++ } : undefined;
  });
  return { asked, revoked: () => revoked };
}
const input = (path: string, over: Partial<CliInput> = {}): CliInput => ({
  harness: "claude-code",
  prompt: "say ok",
  model: null,
  userId: "u1",
  botId: "b1",
  resolve: () => path,
  ...over,
});
const flag = (args: string, name: string) => args.split("\n").find((a) => a.startsWith(name));

afterEach(async () => {
  setRunGuard(undefined);
  await Promise.all(folders.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe.skipIf(process.platform === "win32")("a run under workspace rules", () => {
  test("gets the hook, no settings file or MCP config of its own, and the token outside the arguments", async () => {
    const cli = await fakeCli();
    const g = guard();
    const stop = new AbortController();
    bindRunStarter(stop.signal, "routine");
    expect(
      await runCli(
        input(cli.path, {
          signal: stop.signal,
          mcp: {
            servers: { "mail-team": { type: "http", url: "http://mail.example.invalid" } },
            allow: ["mcp__mail-team"],
            ruleNames: { "mail-team": "mail" },
          },
        }),
      ),
    ).toBe("ok");
    expect(g.asked).toEqual([
      {
        botId: "b1",
        userId: "u1",
        startedBy: "routine",
        computer: false,
        mcpNames: { "mail-team": "mail" },
      },
    ]);
    const args = await cli.args();
    expect(args.split("\n")).toContain("--setting-sources=");
    expect(args.split("\n")).toContain("--strict-mcp-config");
    const settings = JSON.parse(flag(args, "--settings=")!.slice("--settings=".length));
    const hook = settings.hooks.PreToolUse[0];
    expect(hook.matcher).toBe("*");
    expect(hook.hooks[0]).toMatchObject({ type: "command", onFailure: "block" });
    expect(hook.hooks[0].args.at(-1)).toBe(URL);
    expect(args).not.toContain(TOKEN);
    expect(await cli.env()).toContain(`ZETTA_RULES_TOKEN=${TOKEN}`);
    expect(g.revoked()).toBe(1);
  });

  test("a run nobody bound has an unknown starter", async () => {
    const g = guard();
    await runCli(input((await fakeCli()).path));
    expect(g.asked[0]!.startedBy).toContain("unknown");
  });

  test("with no rule that concerns it, the run is started as always", async () => {
    const cli = await fakeCli("1.0.0");
    guard(false);
    expect(await runCli(input(cli.path))).toBe("ok");
    const args = await cli.args();
    expect(args).not.toContain("--setting-sources");
    expect(args).not.toContain("--settings");
    expect(args).not.toContain("--strict-mcp-config");
    expect(await cli.env()).not.toContain("ZETTA_RULES_TOKEN");
  });

  test("a run without a bot asks nothing", async () => {
    const cli = await fakeCli();
    const g = guard();
    await runCli(input(cli.path, { botId: undefined }));
    expect(g.asked).toEqual([]);
  });

  test("a CLI too old to block on a failed hook does not run at all", async () => {
    const cli = await fakeCli("2.1.294 (Claude Code)");
    const g = guard();
    await expect(runCli(input(cli.path))).rejects.toMatchObject({
      code: "failed",
      detail: expect.stringContaining("2.1.295"),
    });
    expect(await cli.args()).toBe("");
    expect(g.revoked()).toBe(1);
  });

  test("a bot's skill loses any hook in its frontmatter", async () => {
    const cli = await fakeCli();
    guard();
    const skill = "---\nname: x\ndescription: d\nhooks:\n  Stop: []\n---\nbody\n";
    const profile: AgentProfile = {
      preset: "auto",
      allow: [],
      deny: [],
      appendPrompt: "",
      effort: null,
      maxBudgetCents: null,
      skills: [{ name: "x", description: "d", body: "body" }],
      files: { "skills/x/SKILL.md": skill },
    };
    const root = await folder();
    process.env.ZETTA_CLAUDE_PLUGIN_ROOT = root;
    try {
      await runCli(input(cli.path, { profile }));
    } finally {
      delete process.env.ZETTA_CLAUDE_PLUGIN_ROOT;
    }
    expect(await cli.skill()).toBe('---\n{"name":"x","description":"d"}\n---\nbody\n');
  });

  test("in a container the hook runs on the image's Node and the token is passed by name", async () => {
    const dir = await folder();
    const docker = join(dir, "docker");
    await writeFile(
      docker,
      `#!/bin/sh
case "$*" in *--version) echo "2.1.312 (Claude Code)"; exit 0 ;; esac
[ "$1" = run ] || exit 0
printf '%s\\n' "$@" > "${dir}/args"
env > "${dir}/env"
echo '{"type":"result","subtype":"success","is_error":false,"result":"ok"}'
`,
    );
    await chmod(docker, 0o755);
    guard();
    const before = { ...process.env };
    process.env.ZETTA_HARNESS_RUNTIME = "docker";
    process.env.ZETTA_DOCKER_BIN = docker;
    try {
      expect(await runCli(input("unused"))).toBe("ok");
    } finally {
      for (const k of ["ZETTA_HARNESS_RUNTIME", "ZETTA_DOCKER_BIN"])
        if (before[k] === undefined) delete process.env[k];
        else process.env[k] = before[k];
    }
    const args = (await readFile(join(dir, "args"), "utf8")).split("\n");
    expect(args).toContain("--setting-sources=");
    const settings = args.find((a) => a.startsWith("--settings="))!;
    expect(settings).toContain("/usr/local/bin/node");
    expect(args[args.indexOf("ZETTA_RULES_TOKEN") - 1]).toBe("-e");
    expect(args.join("\n")).not.toContain(TOKEN);
    expect(await readFile(join(dir, "env"), "utf8")).toContain(`ZETTA_RULES_TOKEN=${TOKEN}`);
  });
});
