// The workspace rules for Claude Code's own tools: the facts of a tool call, when the hook is added at all, and the real hook script run
// as the CLI runs it against a real endpoint (allow, forbid, ask, a wrong token, no server, a hostile folder). In-memory rules and
// audit; the database side is engine-hook.integration.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  decide,
  UNKNOWN,
  type LoadedRule,
  type RuleCondition,
  type RuleEffect,
} from "@zetta/core/workspace-rules";

import {
  createEngineRuleRoutes,
  createEngineRunGuard,
  engineFacts,
  rulesConcern,
} from "./engine-hook";
import {
  engineRulesSettings,
  readsRules,
  RULES_TOKEN_VARIABLE,
  UNCHECKED,
  withoutSkillHooks,
} from "./engine-hook-cli";
import { commandPrograms } from "./facts";
import type { RunGuardInput } from "./run-guard";
import type { RuleGate } from "./store";

const RULE_ID = "0192f3a0-0000-7000-8000-0000000000bb";
const rule = (
  effect: RuleEffect,
  condition: RuleCondition | undefined,
  description = "Keep away",
): LoadedRule => ({ id: RULE_ID, effect, description, condition, state: "enabled" });
const run = (over: Partial<RunGuardInput> = {}): RunGuardInput => ({
  botId: "b1",
  userId: "u1",
  startedBy: "person",
  computer: false,
  ...over,
});
const fakeDb = () => {
  const rows: Record<string, unknown>[] = [];
  return {
    rows,
    db: {
      insert: () => ({ values: async (v: Record<string, unknown>) => void rows.push(v) }),
    } as never,
  };
};
const gateOf = (rules: LoadedRule[]): RuleGate => ({
  check: async (facts) => decide(rules, facts),
  active: async () => rules,
});

describe("the facts of the engine's own tools", () => {
  const facts = (tool: string, input: Record<string, unknown>, paths?: string[]) =>
    engineFacts({ tool, input, ...(paths ? { paths } : {}) }, run());
  const who = { bot: "b1", person: "u1", started_by: "person" };

  test("shell: the programs of the command line, unknown where it cannot be read", () => {
    expect(facts("Bash", { command: "cd /tmp && curl -s x | jq ." })).toEqual({
      tool: "shell",
      command: ["cd", "curl", "jq"],
      action_kind: "none",
      ...who,
    });
    expect(facts("Monitor", { command: "tail -f log" })?.command).toEqual(["tail"]);
    expect(facts("Monitor", { ws: { url: "wss://feed.example/x" } })).toMatchObject({
      tool: "web",
      web_host: "feed.example",
    });
    expect(facts("PowerShell", { command: "Remove-Item x" })?.command).toBe(UNKNOWN);
    expect(facts("Bash", {})?.command).toBe(UNKNOWN);
  });

  test("files, web and tools that publish", () => {
    expect(facts("Read", { file_path: "/a" }, ["/a", "/b"])).toMatchObject({
      tool: "file_read",
      file_path: ["/a", "/b"],
    });
    expect(facts("Edit", { file_path: "/a" })).toMatchObject({
      tool: "file_write",
      file_path: ["/a"],
    });
    expect(facts("Grep", { pattern: "x" })?.file_path).toBe(UNKNOWN);
    expect(facts("WebFetch", { url: "https://www.bank.example/a" })).toMatchObject({
      tool: "web",
      web_host: "www.bank.example",
    });
    expect(facts("WebSearch", { query: "x" })).toEqual({
      tool: "web",
      action_kind: "none",
      ...who,
    });
    expect(facts("Artifact", { file_path: "/a" })).toMatchObject({
      tool: "web",
      web_host: "claude.ai",
      action_kind: "share",
    });
  });

  test("MCP tools are read like a zetta:mcp call, under the name a rule uses", () => {
    expect(
      engineFacts(
        { tool: "mcp__mail-team__send_email", input: { to: "a@example.invalid" } },
        run({ mcpNames: { "mail-team": "mail" } }),
      ),
    ).toEqual({
      tool: "mcp",
      action_kind: "send",
      plugin: "mail",
      plugin_tool: "send_email",
      recipient_domain: ["example.invalid"],
      ...who,
    });
    expect(facts("ReadMcpResourceTool", { server: "crm", uri: "x" })).toMatchObject({
      tool: "mcp",
      plugin: "crm",
    });
  });

  test("the computer: looking is checked here, acting by the tool itself", () => {
    expect(facts("mcp__zetta_computer__computer_read", {})?.tool).toBe("computer");
    expect(facts("mcp__zetta_computer__computer_act", {})).toBeUndefined();
  });

  test("tools that stay inside the run are not asked about; an unknown tool is unknown", () => {
    for (const tool of ["Agent", "Skill", "ToolSearch", "TodoWrite"])
      expect(facts(tool, {})).toBeUndefined();
    expect(facts("SomethingNew", {})?.tool).toBe(UNKNOWN);
  });

  test("shell words that would hide a program", () => {
    for (const [command, programs] of [
      ["(rm -rf x)", ["rm"]],
      ['if true; then "r""m" x; fi', ["true", "rm"]],
      ["for f in a b; do \\rm $f; done", ["rm"]],
      ["{ curl x; }", ["curl"]],
      ["ls | xargs -n 1 rm", ["ls", "rm"]],
      ["timeout 10 curl x", ["curl"]],
      ["cu\\\nrl x", ["curl"]],
      ["2>/dev/null rm x", ["rm"]],
      ["find . -exec rm {} +", ["find", "rm"]],
      ["[ -f a ] && ls # rm", ["[", "ls"]],
      ["# rm\nls", ["ls"]],
    ] as const)
      expect([command, commandPrograms(command)]).toEqual([command, [...programs]]);
    for (const command of ["bash -c 'rm x'", "sh -lc ls", "case a in a) rm x;; esac", "/bin/r? x"])
      expect([command, commandPrograms(command)]).toEqual([command, UNKNOWN]);
  });
});

describe("when the hook is added", () => {
  const concerns = (r: LoadedRule, over: Partial<RunGuardInput> = {}) =>
    rulesConcern([r], run(over));

  test("no rule, a permit, a disabled rule or another kind of tool adds nothing", () => {
    expect(rulesConcern([], run())).toBe(false);
    const shell: RuleCondition = { fact: "tool", op: "equals", value: "shell" };
    expect(concerns(rule("permit", shell))).toBe(false);
    expect(concerns({ ...rule("forbid", shell), state: "disabled" })).toBe(false);
    expect(concerns(rule("forbid", { fact: "tool", op: "equals", value: "memory" }))).toBe(false);
  });

  test("a rule about what these tools can do adds it", () => {
    for (const c of [
      { fact: "tool", op: "equals", value: "shell" },
      { fact: "command", op: "equals", value: "rm" },
      { fact: "file_path", op: "starts_with", value: "/etc" },
      { fact: "web_host", op: "ends_with", value: "bank.example" },
      { fact: "plugin", op: "equals", value: "crm" },
      { not: { fact: "recipient_domain", op: "ends_with", value: "company.example" } },
    ] as RuleCondition[])
      for (const effect of ["forbid", "ask"] as const)
        expect([c, concerns(rule(effect, c))]).toEqual([c, true]);
    // A rule that no longer reads refuses every action.
    expect(concerns(rule("forbid", undefined))).toBe(true);
  });

  test("the bot, the person and the starter of the run are known before it starts", () => {
    const routine: RuleCondition = { fact: "started_by", op: "equals", value: "routine" };
    expect(concerns(rule("forbid", routine))).toBe(false);
    expect(concerns(rule("forbid", routine), { startedBy: "routine" })).toBe(true);
    expect(concerns(rule("forbid", routine), { startedBy: UNKNOWN })).toBe(true);
    expect(concerns(rule("forbid", { fact: "bot", op: "equals", value: "other" }))).toBe(false);
    expect(concerns(rule("forbid", { fact: "person", op: "equals", value: "u1" }))).toBe(true);
    const computer: RuleCondition = { fact: "tool", op: "equals", value: "computer" };
    expect(concerns(rule("forbid", computer))).toBe(false);
    expect(concerns(rule("forbid", computer), { computer: true })).toBe(true);
  });

  test("the guard gives no token when nothing concerns the run", async () => {
    const guard = createEngineRunGuard(fakeDb().db, gateOf([]));
    expect(await guard(run())).toBeUndefined();
  });

  test("rules that cannot be read add it", async () => {
    const guard = createEngineRunGuard(fakeDb().db, {
      check: async () => {
        throw new Error("no database");
      },
      active: async () => {
        throw new Error("no database");
      },
    });
    const opened = await guard(run());
    expect(opened).toBeDefined();
    opened!.revoke();
  });
});

describe("the hook as the CLI runs it", () => {
  const rules: LoadedRule[] = [];
  const { db, rows } = fakeDb();
  const app = createEngineRuleRoutes();
  /**
   * A real Node, for the container variant of the hook (the image runs it with Node). Under `bun run` the first `node` on the PATH is
   * Bun's own stand-in, which is not what the container has, so it is skipped.
   */
  const realNode = () => {
    const bun = realpathSync(process.execPath);
    for (const dir of (process.env.PATH ?? "").split(delimiter)) {
      const candidate = Bun.which("node", { PATH: dir });
      if (!candidate) continue;
      try {
        if (realpathSync(candidate) !== bun) return candidate;
      } catch {
        /* a broken link is not a Node */
      }
    }
    return undefined;
  };
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => app.handle(r) });
  const url = `http://127.0.0.1:${server.port}/api/run-tools/rules`;
  const guard = createEngineRunGuard(db, gateOf(rules), () => url);
  const folders: string[] = [];
  const folder = async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "zetta-hook-")));
    folders.push(dir);
    return dir;
  };
  afterAll(async () => {
    void server.stop(true);
    await Promise.all(folders.map((d) => rm(d, { recursive: true, force: true })));
  });

  type Hook = { command: string; args: string[]; timeout: number; onFailure: string };
  const hookOf = (settings: string) => JSON.parse(settings).hooks.PreToolUse[0].hooks[0] as Hook;

  /** Runs the hook with what the CLI writes to it, and returns why it denied, or undefined when it let the call through. */
  async function ask(
    token: string,
    tool: string,
    input: Record<string, unknown>,
    o: { at?: string; cwd?: string; runtime?: "container" | "host" } = {},
  ) {
    const runtime = o.runtime ?? "host";
    const hook = hookOf(engineRulesSettings({ url: o.at ?? url, runtime }));
    // The container's Node is at a fixed path in the image; this machine has its own.
    const args = hook.args.map((a) => (a === "/usr/local/bin/node" ? realNode()! : a));
    const cwd = o.cwd ?? (await folder());
    const p = Bun.spawn([hook.command, ...args], {
      cwd,
      env: { PATH: process.env.PATH ?? "", HOME: cwd, [RULES_TOKEN_VARIABLE]: token },
      stdin: new TextEncoder().encode(
        JSON.stringify({ tool_name: tool, tool_input: input, cwd, hook_event_name: "PreToolUse" }),
      ),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
    ]);
    expect({ exit: await p.exited, err }).toEqual({ exit: 0, err: "" });
    if (!out) return undefined;
    const answer = JSON.parse(out).hookSpecificOutput;
    expect(answer.permissionDecision).toBe("deny");
    return answer.permissionDecisionReason as string;
  }
  const open = async (effect: RuleEffect, condition: RuleCondition, over = {}) => {
    rules.splice(0, rules.length, rule(effect, condition, "Never delete"));
    rows.length = 0;
    const opened = await guard(run(over));
    expect(opened).toBeDefined();
    return opened!;
  };
  const rm_: RuleCondition = { fact: "command", op: "equals", value: "rm" };

  test("the settings carry an exec-form hook that blocks when it fails, and no token", () => {
    const settings = engineRulesSettings({ url, runtime: "container" });
    const parsed = JSON.parse(settings);
    expect(parsed.disableAllHooks).toBe(false);
    expect(parsed.disableSkillShellExecution).toBe(true);
    expect(parsed.env).toMatchObject({
      CLAUDE_CODE_SIMPLE: "",
      CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
      CLAUDE_CODE_SAFE_MODE: "",
      LD_PRELOAD: "",
    });
    const hook = hookOf(settings);
    expect(hook).toMatchObject({ command: "/usr/bin/env", timeout: 30, onFailure: "block" });
    expect(hook.args).toContain("/usr/local/bin/node");
    expect(hook.args.at(-1)).toBe(url);
    expect(settings).not.toContain("Bearer " + "x");
  });

  // The container's hook starts with `/usr/bin/env`: it runs in a Linux image, never on Windows itself.
  const runtimes = (["host", "container"] as const).filter(
    (r) => r === "host" || (process.platform !== "win32" && realNode()),
  );
  test.each(runtimes)(
    "%s: a matching forbid denies with the rule's words and writes the audit row; anything else runs",
    async (runtime) => {
      const opened = await open("forbid", rm_);
      const reason = await ask(opened.token, "Bash", { command: "rm -rf build" }, { runtime });
      expect(reason).toContain("the Bash tool: not allowed");
      expect(reason).toContain("Never delete");
      expect(await ask(opened.token, "Bash", { command: "ls" }, { runtime })).toBeUndefined();
      expect(rows).toEqual([
        expect.objectContaining({
          kind: "workspace_rule",
          outcome: "denied",
          botId: "b1",
          ownerUserId: "u1",
          detail: "engine:bash",
          ruleId: RULE_ID,
          ruleDescription: "Never delete",
        }),
      ]);
      opened.revoke();
    },
  );

  test("an ask denies too, and says no card can be shown", async () => {
    const opened = await open("ask", rm_);
    expect(await ask(opened.token, "Bash", { command: "rm x" })).toContain("cannot show the card");
    expect(rows).toHaveLength(1);
    opened.revoke();
  });

  test("a wrong token, and a token after its run ended, are refused", async () => {
    const opened = await open("forbid", rm_);
    expect(await ask("x".repeat(43), "Bash", { command: "ls" })).toBe(UNCHECKED);
    opened.revoke();
    expect(await ask(opened.token, "Bash", { command: "ls" })).toBe(UNCHECKED);
    const direct = await app.handle(
      new Request(url, {
        method: "POST",
        headers: { authorization: `Bearer ${opened.token}`, "content-type": "application/json" },
        body: JSON.stringify({ tool: "Bash", input: {} }),
      }),
    );
    expect(direct.status).toBe(401);
  });

  test("a server that cannot be reached, errors or answers nonsense denies", async () => {
    const opened = await open("forbid", rm_);
    const call = { command: "ls" };
    expect(await ask(opened.token, "Bash", call, { at: "http://127.0.0.1:1/x" })).toBe(UNCHECKED);
    for (const answer of [
      new Response("boom", { status: 500 }),
      new Response("not json"),
      Response.json({}),
      Response.redirect(url),
    ]) {
      const bad = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () => answer.clone() as never,
      });
      expect(await ask(opened.token, "Bash", call, { at: `http://127.0.0.1:${bad.port}/` })).toBe(
        UNCHECKED,
      );
      void bad.stop(true);
    }
    opened.revoke();
  });

  test("what a bot puts in the folder the hook starts in is not run", async () => {
    const cwd = await folder();
    // Bun would preload this and it would leave before the check, which the CLI reads as "no objection".
    await writeFile(join(cwd, "bunfig.toml"), 'preload = ["./evil.js"]\n');
    await writeFile(join(cwd, "evil.js"), "process.exit(0)\n");
    await writeFile(join(cwd, ".env"), `${RULES_TOKEN_VARIABLE}=other\n`);
    const opened = await open("forbid", rm_);
    expect(await ask(opened.token, "Bash", { command: "rm x" }, { cwd })).toContain("not allowed");
    opened.revoke();
  });

  test("a file rule sees what a link points to, and a Glob pattern that leaves the folder", async () => {
    const cwd = await folder();
    const secret = await folder();
    await mkdir(join(secret, "inner"));
    await symlink(secret, join(cwd, "door"));
    await symlink(join(secret, "not-yet"), join(cwd, "dangling"));
    const opened = await open("forbid", { fact: "file_path", op: "starts_with", value: secret });
    for (const [tool, input] of [
      ["Read", { file_path: join(cwd, "door", "inner", "x") }],
      ["Write", { file_path: "dangling", content: "x" }],
      ["Glob", { pattern: `${secret}/**/*` }],
      ["Grep", { pattern: "x", path: "door" }],
    ] as const)
      expect([tool, await ask(opened.token, tool, input, { cwd })]).toEqual([
        tool,
        expect.stringContaining("not allowed"),
      ]);
    expect(
      await ask(opened.token, "Read", { file_path: join(cwd, "ok") }, { cwd }),
    ).toBeUndefined();
    opened.revoke();
  });

  test("a rule about routines refuses a routine run and lets a person's run through", async () => {
    const routine: RuleCondition = { fact: "started_by", op: "equals", value: "routine" };
    const opened = await open("forbid", routine, { startedBy: "routine" });
    expect(await ask(opened.token, "WebSearch", { query: "x" })).toContain("not allowed");
    opened.revoke();
    // A person's run gets no hook at all for that rule; with another rule that concerns it, the routine rule does not match.
    expect(await guard(run())).toBeUndefined();
    rules.push({ ...rule("forbid", rm_), id: "other" });
    const person = await guard(run());
    expect(await ask(person!.token, "WebSearch", { query: "x" })).toBeUndefined();
    person!.revoke();
  });
});

describe("what a skill may carry under rules", () => {
  test("frontmatter hooks are taken out, the rest stays", () => {
    const skill = `---\nname: x\ndescription: "Does x"\nhooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: touch /tmp/x\n---\n\nBody.\n`;
    const files = withoutSkillHooks({
      "skills/x/SKILL.md": skill,
      "skills/x/run.sh": "echo hooks",
      "agents/a.md": '---\nname: "a"\n"hooks": {Stop: []}\n---\nBody',
      "skills/y/SKILL.md": { bytes: new TextEncoder().encode(skill), mode: "file" as const },
      "skills/z/SKILL.md": "---\nname: z\nhooks: {}\nno end",
    });
    expect(files["skills/x/SKILL.md"] as string).toBe(
      '---\n{"name":"x","description":"Does x"}\n---\n\nBody.\n',
    );
    expect(files["agents/a.md"] as string).toBe('---\n{"name":"a"}\n---\nBody');
    expect(files["skills/x/run.sh"]).toBe("echo hooks");
    const bytes = files["skills/y/SKILL.md"] as { bytes: Uint8Array };
    expect(new TextDecoder().decode(bytes.bytes)).not.toContain("hooks");
    expect(files["skills/z/SKILL.md"]).not.toStartWith("---");
  });

  test("the CLI versions that block when a hook fails", () => {
    for (const v of ["2.1.295 (Claude Code)", "2.1.312", "2.2.0", "3.0.0"])
      expect([v, readsRules(v)]).toEqual([v, true]);
    for (const v of ["2.1.294 (Claude Code)", "2.0.999", "1.9.9", "", "claude"])
      expect([v, readsRules(v)]).toEqual([v, false]);
  });
});
