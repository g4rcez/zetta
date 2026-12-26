import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  type AgentProfile,
  HarnessError,
  adoptSession,
  claudeArgs,
  claudeUserLine,
  cliWith,
  codeDir,
  createLimiter,
  defaultLimiter,
  botEmail,
  dockerArgs,
  ghLoggedIn,
  gitIdentity,
  gitEnv,
  harnessCommands,
  harnessHome,
  harnessMessage,
  joinSystem,
  liveInputOn,
  runCli,
  streamCli,
  supportsLiveShell,
  CLAUDE_PROGRESS_NOTE,
  SYSTEM_FLAG_MAX_BYTES,
} from "./harness";
import { poke } from "./poke";
import { createTestSettings } from "../settings/testing";

async function script(body: string) {
  const dir = await mkdtemp(join(tmpdir(), "zetta-fake-"));
  const path = join(dir, "fake");
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}
// The fake CLIs are shell scripts, which Windows cannot execute.
describe.skipIf(process.platform === "win32")("cli harness", () => {
  test("every native harness builds an argv with the prompt as one element", () => {
    // dsh reads its model from its own config, so it has no model flag to check here.
    for (const h of (Object.keys(harnessCommands) as (keyof typeof harnessCommands)[]).filter(
      (k) => k !== "deepseek",
    )) {
      const argv = harnessCommands[h]("hello; rm -rf /", "m1");
      expect(argv.at(-1)).toBe("hello; rm -rf /");
      expect(argv).toContain("m1");
    }
  });
  test("Pi gets no tools, extensions or MCP servers when code is off, and a prompt stays text", () => {
    const off = harnessCommands.pi("@/etc/passwd", "m1");
    for (const flag of [
      "--no-tools",
      "--no-extensions",
      "--no-mcp",
      "--no-skills",
      "--no-context-files",
      "--no-approve",
    ])
      expect(off).toContain(flag);
    // `@word` is a file to these two, and `-word` an option.
    expect(off.at(-1)).toBe(" @/etc/passwd");
    expect(harnessCommands.pi("-e x", null).at(-1)).toBe(" -e x");
    expect(harnessCommands.omp("@/etc/passwd", null).at(-1)).toBe(" @/etc/passwd");
    expect(harnessCommands.pi("hi", null, "git")).toEqual(["pi", "-p", "hi"]);
    const seen = harnessCommands.pi("look", null, undefined, { images: ["./.zetta-images/1.png"] });
    expect(seen).toContain("@./.zetta-images/1.png");
    expect(seen.at(-1)).toBe("look");
  });
  test("an engine whose tools cannot be switched off does not run on the host without code", async () => {
    const fake = await script("echo ran");
    for (const harness of ["omp", "deepseek"] as const)
      await expect(
        runCli({ harness, prompt: "hi", model: null, resolve: () => fake }),
      ).rejects.toMatchObject({ code: "no_safe_mode" });
    // With code access its bot may run commands here anyway.
    process.env.ZETTA_CODE_ROOT = await mkdtemp(join(tmpdir(), "zetta-code-"));
    try {
      expect(
        await runCli({
          harness: "omp",
          prompt: "hi",
          model: null,
          userId: "u-safe",
          code: { name: "dev", email: "dev@example.invalid", mode: "fixed" },
          resolve: () => fake,
        }),
      ).toBe("ran");
    } finally {
      delete process.env.ZETTA_CODE_ROOT;
    }
  });
  test("deepseek runs dsh headless with the prompt as the last argument", () => {
    expect(harnessCommands.deepseek("hello; rm -rf /", null)).toEqual([
      "dsh",
      "headless",
      "hello; rm -rf /",
    ]);
  });
  test("returns stdout, runs in an empty cwd with a minimal env", async () => {
    const fake = await script(
      'for a in "$@"; do last="$a"; done; echo "cwd=$(ls | wc -l | tr -d " ") secret=${ZETTA_SECRET:-none} arg=$last"',
    );
    process.env.ZETTA_SECRET = "leak";
    const out = await runCli({
      harness: "pi",
      prompt: "hi",
      model: null,
      resolve: () => fake,
    });
    expect(out).toBe("cwd=0 secret=none arg=hi");
  });
  test("maps missing binary, failure and timeout to typed errors", async () => {
    const code = (p: Promise<unknown>) =>
      p.then(
        () => "ok",
        (e) => (e as HarnessError).code,
      );
    const failing = await script("exit 3");
    expect(
      await code(runCli({ harness: "pi", prompt: "x", model: null, resolve: () => null })),
    ).toBe("not_installed");
    expect(
      await code(runCli({ harness: "pi", prompt: "x", model: null, resolve: () => failing })),
    ).toBe("failed");
    const slow = await script("sleep 5");
    expect(
      await code(
        runCli({ harness: "pi", prompt: "x", model: null, timeoutMs: 200, resolve: () => slow }),
      ),
    ).toBe("timeout");
  });
  test("timeout kills the whole process tree, not only the child", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zetta-tree-"));
    const marker = join(dir, "alive");
    const fake = await script(`(sleep 1; echo x > ${marker}) &\nsleep 30`);
    const code = await runCli({
      harness: "pi",
      prompt: "x",
      model: null,
      timeoutMs: 200,
      resolve: () => fake,
    }).then(
      () => "ok",
      (e) => (e as HarnessError).code,
    );
    expect(code).toBe("timeout");
    await Bun.sleep(1500);
    expect(await Bun.file(marker).exists()).toBe(false); // the grandchild was killed too
  });
  test("a run without an explicit deadline is never stopped for taking long", async () => {
    const fake = await script("sleep 1; echo finished");
    const out = await runCli({ harness: "pi", prompt: "x", model: null, resolve: () => fake });
    expect(out).toBe("finished");
  });
  test("a long run stops holding its concurrency slot so other chats can start", async () => {
    process.env.ZETTA_HARNESS_SLOT_MS = "100";
    try {
      const long = await script("sleep 2; echo long");
      const quick = await script("echo quick");
      const user = "slot-user";
      const runs = [long, long, quick].map((f) =>
        runCli({ harness: "pi", prompt: "x", model: null, userId: user, resolve: () => f }).then(
          (t) => t,
          (e: HarnessError) => e.code,
        ),
      );
      const first = await Promise.race(runs);
      expect(first).toBe("quick");
    } finally {
      delete process.env.ZETTA_HARNESS_SLOT_MS;
    }
  });
  test("claude code takes the stable prompt text as system prompt, after the progress note, and keeps the prompt last", () => {
    const argv = harnessCommands["claude-code"]("the turn", null, undefined, {
      system: "STABLE TEXT",
    });
    const at = argv.indexOf("--append-system-prompt");
    expect(argv[at + 1]).toBe(`${CLAUDE_PROGRESS_NOTE}\n\nSTABLE TEXT`);
    expect(argv).toContain("--exclude-dynamic-system-prompt-sections");
    expect(argv[argv.length - 1]).toBe("the turn");
    expect(argv.join(" ")).not.toContain("STABLE TEXT the turn");
  });
  test("without stable text claude code keeps today's argv: no dynamic-section flag", () => {
    const argv = claudeArgs("the turn", null);
    expect(argv).not.toContain("--exclude-dynamic-system-prompt-sections");
    expect(argv[argv.indexOf("--append-system-prompt") + 1]).toBe(CLAUDE_PROGRESS_NOTE);
  });
  test("the system prompt is the same bytes for two turns that only differ in the prompt", () => {
    const a = claudeArgs(
      "first",
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      "S",
    );
    const b = claudeArgs(
      "second",
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      "S",
    );
    expect(a.slice(0, -1)).toEqual(b.slice(0, -1));
  });
  test("every other harness gets the stable text in front of the prompt, as before the split", () => {
    expect(joinSystem("S", "P")).toBe("S\n\nP");
    expect(joinSystem(undefined, "P")).toBe("P");
    expect(joinSystem("", "P")).toBe("P");
  });
  test("a harness other than claude code never receives the system flag", async () => {
    const argvFile = join(await mkdtemp(join(tmpdir(), "zetta-argv-")), "argv");
    const bin = await script(`printf '%s\\n' "$@" > '${argvFile}'; echo ok`);
    await runCli({
      harness: "codex",
      prompt: "P",
      system: "S",
      model: null,
      resolve: () => bin,
    });
    const seen = (await Bun.file(argvFile).text()).trimEnd().split("\n");
    expect(seen.join(" ")).not.toContain("--append-system-prompt");
    // One argv element, "S\n\nP", which printf shows as three lines.
    expect(seen.slice(-3)).toEqual(["S", "", "P"]);
  });
  test("a system text over the argv limit travels in the prompt instead of in the flag", async () => {
    const argvFile = join(await mkdtemp(join(tmpdir(), "zetta-argv-")), "argv");
    const bin = await script(`printf '%s\\n---\\n' "$@" > '${argvFile}'; echo ok`);
    const big = "x".repeat(SYSTEM_FLAG_MAX_BYTES + 1);
    await runCli({
      harness: "claude-code",
      prompt: "P",
      system: big,
      model: null,
      resolve: () => bin,
    });
    const seen = await Bun.file(argvFile).text();
    expect(seen).not.toContain("--exclude-dynamic-system-prompt-sections");
    expect(seen).toContain(`${big}\n\nP`);
  });
  test("claude code runs with the optional traffic switched off, unless the caller sets it", async () => {
    const out = join(await mkdtemp(join(tmpdir(), "zetta-env-")), "env");
    const bin = await script(
      `printf '%s' "$CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC" > '${out}'; echo ok`,
    );
    await runCli({ harness: "claude-code", prompt: "P", model: null, resolve: () => bin });
    expect(await Bun.file(out).text()).toBe("1");
    await runCli({
      harness: "claude-code",
      prompt: "P",
      model: null,
      extraEnv: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "0" },
      resolve: () => bin,
    });
    expect(await Bun.file(out).text()).toBe("0");
  });
  test("claude code resumes a code directory session by id and names new ones", () => {
    const fresh = claudeArgs("go", null, "git", undefined, undefined, {
      id: "sess-1",
      resume: false,
    });
    expect(fresh).toContain("--session-id");
    expect(fresh[fresh.indexOf("--session-id") + 1]).toBe("sess-1");
    expect(fresh).not.toContain("--resume");
    const again = claudeArgs("go", null, "git", undefined, undefined, {
      id: "sess-1",
      resume: true,
    });
    expect(again[again.indexOf("--resume") + 1]).toBe("sess-1");
    expect(again).not.toContain("--session-id");
    expect(
      claudeArgs("go", null, undefined, undefined, undefined, { id: "sess-1", resume: false }),
    ).not.toContain("--session-id");
  });
  test("claude code gets the bound MCP servers next to its own, limited to the allowed tools", () => {
    const mcp = {
      servers: {
        files: {
          type: "http" as const,
          url: "https://mcp.example.test/mcp",
          headers: { Authorization: "Bearer ${ZETTA_MCP_TOKEN_0}" },
        },
      },
      allow: ["mcp__files__echo"],
    };
    for (const mode of [undefined, "git"] as const) {
      const args = claudeArgs("go", null, mode, undefined, undefined, undefined, false, mcp);
      expect(args).toContain(
        '--mcp-config={"mcpServers":{"files":{"type":"http","url":"https://mcp.example.test/mcp","headers":{"Authorization":"Bearer ${ZETTA_MCP_TOKEN_0}"}}}}',
      );
      expect(args.find((a) => a.startsWith("--allowedTools="))).toContain("mcp__files__echo");
      expect(args).not.toContain("--strict-mcp-config");
      expect(args.at(-1)).toBe("go");
    }
    expect(claudeArgs("go", null).some((a) => a.startsWith("--mcp-config"))).toBe(false);
  });
  test("an abort signal cancels the run", async () => {
    const slow = await script("sleep 30");
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    const code = await runCli({
      harness: "pi",
      prompt: "x",
      model: null,
      signal: ac.signal,
      resolve: () => slow,
    }).then(
      () => "ok",
      (e) => (e as HarnessError).code,
    );
    expect(code).toBe("cancelled");
  });
  test("auth failures are classified without leaking stderr; other failures stay generic", async () => {
    const authFake = await script('echo "Error: Not logged in. Please run /login" >&2; exit 1');
    const other = await script('echo "boom /secret/path" >&2; exit 1');
    const run = (p: string) =>
      runCli({ harness: "claude-code", prompt: "x", model: null, resolve: () => p }).then(
        () => "ok",
        (e: HarnessError) => e,
      );
    const a = (await run(authFake)) as HarnessError,
      o = (await run(other)) as HarnessError;
    expect(a.code).toBe("auth_required");
    expect(o.code).toBe("failed");
    expect(harnessMessage("claude-code", a.code)).not.toContain("login");
    expect(harnessMessage("pi", "not_installed")).toContain("not installed");
  });
  test("a thread over the per-user cap waits for a free slot and then runs", async () => {
    const lim = createLimiter({ global: 8, perUser: 1, waitMs: 5_000 });
    const first = await lim.acquire("a");
    let started = false;
    const second = lim.acquire("a").then((release) => {
      started = true;
      return release;
    });
    await new Promise((r) => setTimeout(r, 250));
    expect(started).toBe(false);
    first();
    (await second)();
    expect(started).toBe(true);
  });
  test("the default limiter lets one user run four threads at once", async () => {
    const releases = [];
    for (const _ of [1, 2, 3, 4]) releases.push(await defaultLimiter.acquire("default-limit-user"));
    expect(defaultLimiter.stats().active).toBe(4);
    for (const r of releases) r();
  });
  test("limiter caps per-user and global concurrency and reports busy", async () => {
    const lim = createLimiter({ global: 2, perUser: 1, waitMs: 150 });
    const r1 = await lim.acquire("a");
    expect(
      await lim.acquire("a").then(
        () => "ok",
        (e) => e.code,
      ),
    ).toBe("busy"); // per-user
    const r2 = await lim.acquire("b");
    expect(
      await lim.acquire("c").then(
        () => "ok",
        (e) => e.code,
      ),
    ).toBe("busy"); // global
    r1();
    r2();
    const r3 = await lim.acquire("a");
    r3();
  });
  test("per-user HOME isolates native logins when configured", async () => {
    expect(harnessHome("u1", "codex", "/data/homes")).toBe("/data/homes/u1/codex");
    expect(harnessHome("../evil", "codex", "/data/homes")).toBe("/data/homes/___evil/codex");
    expect(harnessHome("u1", "codex", undefined)).toBeUndefined();
    const root = await mkdtemp(join(tmpdir(), "zetta-homes-"));
    process.env.ZETTA_HARNESS_HOME_ROOT = root;
    const fake = await script('echo "home=$HOME"');
    const out = (u: string) =>
      runCli({ harness: "pi", prompt: "x", model: null, userId: u, resolve: () => fake });
    expect(await out("alice")).toBe(`home=${root}/alice/pi`);
    expect(await out("bob")).toBe(`home=${root}/bob/pi`);
    delete process.env.ZETTA_HARNESS_HOME_ROOT;
  });
  test("claude code: steps reach onActivity, the result is the reply, and the notes are not", async () => {
    const fake = await script(`cat <<'JSON'
{"type":"system","subtype":"init"}
{"type":"assistant","message":{"content":[{"type":"text","text":"I will look at the file."},{"type":"tool_use","name":"Read","input":{"file_path":"/srv/a/notes.md"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result"}]}}
{"type":"assistant","message":{"content":[{"type":"text","text":"All done."}]}}
{"type":"result","subtype":"success","is_error":false,"result":"All done."}
JSON`);
    const steps: string[] = [];
    const out = await runCli({
      harness: "claude-code",
      prompt: "x",
      model: null,
      resolve: () => fake,
      onActivity: (l) => steps.push(l),
    });
    expect(out).toBe("All done.");
    expect(steps).toEqual(["I will look at the file.", "Reading notes.md"]);
  });
  test("claude code: an error result is classified from its text", async () => {
    const fake = await script(`cat <<'JSON'
{"type":"result","subtype":"success","is_error":true,"result":"Invalid API key · Please run /login"}
JSON
exit 1`);
    const err = await runCli({
      harness: "claude-code",
      prompt: "x",
      model: null,
      resolve: () => fake,
    }).then(
      () => undefined,
      (e: HarnessError) => e.code,
    );
    expect(err).toBe("auth_required");
  });
  test("a silent run reports 'Still working' once, then still returns its reply", async () => {
    const fake = await script("sleep 1.2; echo done");
    const items: unknown[] = [];
    for await (const c of streamCli({
      harness: "pi",
      prompt: "x",
      model: null,
      heartbeatMs: 500,
      resolve: () => fake,
    }))
      items.push(c);
    expect(items).toEqual([{ activity: "Still working" }, "done\n"]);
  });
  test("a claude code run that goes quiet after a step repeats that step in the heartbeat", async () => {
    const fake = await script(`cat <<'JSON'
{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Grep","input":{"pattern":"TODO"}}]}}
JSON
sleep 1.2
cat <<'JSON'
{"type":"result","subtype":"success","is_error":false,"result":"Found 3."}
JSON`);
    const items: unknown[] = [];
    for await (const c of streamCli({
      harness: "claude-code",
      prompt: "x",
      model: null,
      heartbeatMs: 500,
      resolve: () => fake,
    }))
      items.push(c);
    expect(items).toEqual([
      { activity: 'Searching "TODO"' },
      { activity: 'Still working · Searching "TODO"' },
      "Found 3.",
    ]);
  });
  test("streams chunks as they arrive", async () => {
    const fake = await script("echo one; sleep 0.2; echo two");
    const parts: string[] = [];
    for await (const c of streamCli({
      harness: "pi",
      prompt: "x",
      model: null,
      resolve: () => fake,
    }))
      if (typeof c === "string") parts.push(c);
    expect(parts.join("")).toContain("one");
    expect(parts.join("")).toContain("two");
  });
});

// The fake CLIs are shell scripts, which Windows cannot execute.
describe.skipIf(process.platform === "win32")("code access", () => {
  test("a bot with a bound GitHub token may run gh without a second grant", () => {
    const withToken = claudeArgs("go", null, "git", undefined, undefined, undefined, true).join(
      " ",
    );
    expect(withToken).toContain("Bash(gh:*)");
    expect(
      claudeArgs("go", null, "git", { preset: "edit" } as never, undefined, undefined, true).join(
        " ",
      ),
    ).toContain("Bash(git:*)");
    const without = claudeArgs("go", null, "git").join(" ");
    expect(without).not.toContain("Bash(gh:*)");
  });

  test("without a code directory, GitHub through the gh login allows gh and nothing else of the shell", () => {
    const chat = claudeArgs("go", null, undefined, undefined, undefined, undefined, true).join(" ");
    expect(chat).toContain("--allowedTools=Bash(gh:*)");
    expect(chat).not.toContain("Bash(git:*)");
    expect(claudeArgs("go", null).join(" ")).not.toContain("Bash");
  });

  test("a host run honours granted rules, including interpreters and scripts", () => {
    const profile: AgentProfile = {
      preset: "git",
      allow: ["Bash(gh pr create:*)", "Bash(python3:*)", "Bash(bash /tmp/fetch.sh)"],
      deny: [],
      appendPrompt: "",
      effort: null,
      maxBudgetCents: null,
      files: {},
      skills: [],
    };
    const allow = harnessCommands["claude-code"]("x", null, "git", { profile }).find((a) =>
      a.startsWith("--allowedTools="),
    )!;
    expect(allow).toBe(
      "--allowedTools=Read,Edit,Write,Glob,Grep,Bash(git:*),Bash(gh pr create:*),Bash(python3:*),Bash(bash /tmp/fetch.sh)",
    );
  });
  test("code flags pre-approve commands, files and the web, and keep the prompt last", () => {
    const host = harnessCommands["claude-code"]("do it", null, "git");
    expect(host.at(-1)).toBe("do it");
    expect(host).toContain("acceptEdits");
    expect(host.find((a) => a.startsWith("--allowedTools="))).toBe(
      "--allowedTools=Read,Edit,Write,Glob,Grep,Bash,WebFetch,WebSearch",
    );
    expect(host.find((a) => a.startsWith("--disallowedTools="))).toContain(
      "Bash(git push --force:*)",
    );
    expect(
      harnessCommands["claude-code"]("x", null, "full").find((a) =>
        a.startsWith("--allowedTools="),
      ),
    ).toContain(",Bash");
    expect(harnessCommands["claude-code"]("x", null)).toEqual([
      "claude",
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--append-system-prompt",
      "Before each group of tool calls, write one short sentence that says what you will do next.",
      "x",
    ]);
    expect(harnessCommands.codex("x", null, "git")).toContain(
      "sandbox_workspace_write.network_access=true",
    );
    expect(harnessCommands.codex("x", null, "full")).toContain(
      "--dangerously-bypass-approvals-and-sandbox",
    );
    expect(harnessCommands.opencode("x", null, "git")).toContain("--auto");
    expect(harnessCommands.hermes("x", null)).toEqual([
      "hermes",
      "--ignore-rules",
      "-t",
      "web",
      "-z",
      "x",
    ]);
    expect(harnessCommands.hermes("x", null, "git")).toContain("web,file");
    expect(harnessCommands.hermes("x", null, "git").join()).not.toContain("terminal");
    expect(harnessCommands.hermes("x", null, "full")).toContain("web,file,terminal,code_execution");
    expect(harnessCommands.codex("x", null)).toEqual([
      "codex",
      "exec",
      "--skip-git-repo-check",
      "x",
    ]);
  });
  test("code directories are per user and cannot escape the root", () => {
    expect(codeDir("u1", "/data/code")).toBe("/data/code/u1");
    expect(codeDir("../evil", "/data/code")).toBe("/data/code/___evil");
  });
  test("git env carries identity, and the token only through a github.com credential helper", () => {
    const dev = { name: "Dev", email: "dev@example.invalid", mode: "fixed" } as const;
    const plain = gitEnv({ ...dev, name: "Dev <bot>" });
    expect(plain.GIT_AUTHOR_NAME).toBe("Dev  bot");
    expect(plain.GIT_CONFIG_COUNT).toBeUndefined();
    const withToken = gitEnv(dev, { GITHUB_TOKEN: "ghp_secret" });
    expect(withToken.GIT_CONFIG_KEY_0).toBe("credential.https://github.com.helper");
    expect(
      Object.entries(withToken)
        .filter(([k]) => k !== "GH_TOKEN")
        .some(([, v]) => v.includes("ghp_secret")),
    ).toBe(false);
  });
  test("a fixed identity signs author and committer with it, one line each", () => {
    const env = gitEnv({ name: "Ana\nEvil", email: "ana@example.invalid\nX", mode: "fixed" });
    expect(env).toMatchObject({
      GIT_AUTHOR_NAME: "Ana Evil",
      GIT_COMMITTER_NAME: "Ana Evil",
      GIT_AUTHOR_EMAIL: "ana@example.invalidX",
      GIT_COMMITTER_EMAIL: "ana@example.invalidX",
    });
  });
  test("git-config mode leaves the identity to git when it has one, else uses the bot's", () => {
    const who = { name: "Dev", email: "dev@zettabot.app", mode: "git-config" } as const;
    const withGlobal = gitEnv(who, {}, true);
    expect(withGlobal.GIT_AUTHOR_EMAIL).toBeUndefined();
    expect(withGlobal.GIT_COMMITTER_NAME).toBeUndefined();
    expect(gitEnv(who, {}, false).GIT_AUTHOR_EMAIL).toBe("dev@zettabot.app");
    // A fixed identity ignores the global one.
    expect(gitEnv({ ...who, mode: "fixed" }, {}, true).GIT_AUTHOR_EMAIL).toBe("dev@zettabot.app");
  });
  test("the bot address is its name as a lower-case slug", () => {
    expect(botEmail("Code Reviewer")).toBe("code_reviewer@zettabot.app");
    expect(botEmail("Ünïcode Bot!")).toBe("unicode_bot@zettabot.app");
    expect(botEmail("!!!")).toBe("bot@zettabot.app");
  });
  test("gitIdentity needs both a global name and email in the run's home", async () => {
    const both = await mkdtemp(join(tmpdir(), "zetta-home-"));
    await writeFile(
      join(both, ".gitconfig"),
      "[user]\n\tname = Ana\n\temail = ana@example.invalid\n",
    );
    const nameOnly = await mkdtemp(join(tmpdir(), "zetta-home-"));
    await writeFile(join(nameOnly, ".gitconfig"), "[user]\n\tname = Ana\n");
    const none = await mkdtemp(join(tmpdir(), "zetta-home-"));
    expect(await gitIdentity(both)).toBe(true);
    expect(await gitIdentity(nameOnly)).toBe(false);
    expect(await gitIdentity(none)).toBe(false);
  });
  test("gitIdentity is false when git is not installed", async () => {
    expect(await gitIdentity("/nowhere-no-git", () => null)).toBe(false);
  });
  test("with the server's gh login, git asks the gh CLI and no token is set", () => {
    const env = gitEnv(
      { name: "Dev", email: "dev@example.invalid", mode: "fixed" },
      { ZETTA_GITHUB_AUTH: "cli" },
    );
    expect(env.GIT_CONFIG_KEY_0).toBe("credential.https://github.com.helper");
    expect(env.GIT_CONFIG_VALUE_0).toBe("!gh auth git-credential");
    expect(env.GH_TOKEN).toBeUndefined();
    // An account token still wins over the CLI login.
    expect(
      gitEnv(
        { name: "Dev", email: "dev@example.invalid", mode: "fixed" },
        { ZETTA_GITHUB_AUTH: "cli", GITHUB_TOKEN: "ghp_x" },
      ).GH_TOKEN,
    ).toBe("ghp_x");
  });
  test("ghLoggedIn is false when the gh CLI is not installed", async () => {
    expect(await ghLoggedIn("/nowhere-no-gh", () => null)).toBe(false);
  });
  test("the docker command mounts the user's code directory instead of a tmpfs", () => {
    const cfg = { image: "i", network: "bridge", memory: "1g", cpus: "1", pids: 64, bin: "docker" };
    const code = dockerArgs(cfg, {
        name: "n",
        argv: ["claude"],
        codeDir: "/data/code/u1",
        env: {},
      }),
      plain = dockerArgs(cfg, { name: "n", argv: ["claude"], env: {} });
    expect(code).toContain("/data/code/u1:/work:rw");
    expect(code.some((a) => a.startsWith("/work:rw"))).toBe(false);
    expect(plain.some((a) => a.startsWith("/work:rw,size="))).toBe(true);
  });
  test("a code run executes in the user's persistent code directory and keeps it", async () => {
    const root = await mkdtemp(join(tmpdir(), "zetta-code-"));
    process.env.ZETTA_CODE_ROOT = root;
    const fake = await script('echo "cwd=$(pwd -P) author=$GIT_AUTHOR_NAME arg=$*"; touch kept');
    const out = await runCli({
      harness: "claude-code",
      prompt: "hi",
      model: null,
      userId: "alice",
      code: { name: "dev", email: "dev@example.invalid", mode: "fixed" },
      resolve: () => fake,
    });
    delete process.env.ZETTA_CODE_ROOT;
    const dir = (await import("node:fs/promises")).realpath(join(root, "alice"));
    expect(out).toContain(`cwd=${await dir}`);
    expect(out).toContain("author=dev");
    expect(out).toContain("--permission-mode acceptEdits");
    expect(await Bun.file(join(root, "alice", "kept")).exists()).toBe(true);
  });
});

// A stand-in for `claude -p --input-format stream-json --replay-user-messages`: every line it reads from stdin comes back as a replay
// with the same uuid, as the real CLI prints when the bot takes a message (scripts/e2e/claude-live-input.ts).
const LIVE_FAKE = `
take() {
  uuid=$(printf '%s' "$1" | sed -n 's/.*"uuid":"\\([^"]*\\)".*/\\1/p')
  said=$(printf '%s' "$1" | sed -n 's/.*"content":"\\([^"]*\\)".*/\\1/p')
  printf '{"type":"user","isReplay":true,"uuid":"%s"}\\n' "$uuid"
}
answer() { printf '{"type":"result","subtype":"success","is_error":false,"result":"%s"}\\n' "$1"; }
`;
describe.skipIf(process.platform === "win32")("claude code live input", () => {
  test("the argv has no prompt and asks for streamed input with replays; a line carries the uuid and the text", async () => {
    const argv = claudeArgs(
      "the prompt",
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      false,
      true,
    );
    expect(argv).not.toContain("the prompt");
    expect(argv.slice(-3)).toEqual(["--input-format", "stream-json", "--replay-user-messages"]);
    expect(argv).toContain("stream-json");
    expect(JSON.parse(claudeUserLine("u-1", 'say "hi"\nnow'))).toEqual({
      type: "user",
      message: { role: "user", content: 'say "hi"\nnow' },
      parent_tool_use_id: null,
      uuid: "u-1",
    });
    expect(claudeUserLine("u-1", "x").endsWith("\n")).toBe(true);
    expect(await liveInputOn()).toBe(true);
  });

  test("a container run keeps its stdin open only for live input", () => {
    const cfg = {
      bin: "docker",
      engine: "docker",
      image: "img",
      network: "none",
      pids: 1,
      memory: "1g",
      cpus: "1",
    } as never;
    expect(dockerArgs(cfg, { name: "n", argv: ["claude"], env: {}, stdin: true })).toContain("-i");
    expect(dockerArgs(cfg, { name: "n", argv: ["claude"], env: {} })).not.toContain("-i");
  });

  test("a message sent while a command runs is written to the run, read after the command, and answered in the same reply", async () => {
    const fake = await script(`${LIVE_FAKE}
read -r line; take "$line"
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Deploying."},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"sleep 1","description":"Deploying"}}]}}'
sleep 0.5
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1"}]}}'
read -r line; take "$line"
echo '{"type":"command_lifecycle","state":"done"}'
answer "Deployed. Also: $said"
while read -r line; do take "$line"; answer "extra"; done`);
    const abort = new AbortController();
    const waiting: { id: string; text: string }[] = [];
    const read: string[] = [];
    let takes = 0;
    let out = "";
    for await (const chunk of streamCli({
      harness: "claude-code",
      prompt: "deploy the app",
      model: null,
      signal: abort.signal,
      resolve: () => fake,
      inbox: {
        take: async () => {
          takes++;
          return waiting.splice(0);
        },
        read: (ids) => read.push(...ids),
      },
    })) {
      if (typeof chunk === "string") out += chunk;
      else if (chunk.activity === "Deploying") {
        // The person writes while the command runs: the poke makes the run ask for it now.
        waiting.push({ id: "01a1f43a-0000-7000-8000-000000000001", text: "use staging" });
        poke(abort.signal);
      }
    }
    expect(out).toBe("Deployed. Also: use staging");
    expect(read).toEqual(["01a1f43a-0000-7000-8000-000000000001"]);
    // Asked at the start, on the poke, after the command and after the answer; the last one found nothing and closed the input.
    expect(takes).toBeGreaterThanOrEqual(3);
  });

  test("a message that arrives as the answer ends gets a second answer from the same run; then the input closes", async () => {
    const fake = await script(`${LIVE_FAKE}
read -r line; take "$line"
answer "First."
while read -r line; do take "$line"; answer "Second: $said"; done`);
    const read: string[] = [];
    let takes = 0;
    const out = await runCli({
      harness: "claude-code",
      prompt: "one",
      model: null,
      signal: new AbortController().signal,
      resolve: () => fake,
      inbox: {
        // Nothing waits at the start; one message is there when the first answer ends; nothing after the second.
        take: async () =>
          ++takes === 2 ? [{ id: "01a1f43a-0000-7000-8000-000000000002", text: "and two" }] : [],
        read: (ids) => read.push(...ids),
      },
    });
    expect(out).toBe("First.\n\nSecond: and two");
    expect(read).toEqual(["01a1f43a-0000-7000-8000-000000000002"]);
    expect(takes).toBe(3);
  });

  test("a message that is there before the run did anything ends the run as restarted, when the caller allows it", async () => {
    // The stand-in "thinks" for a while before it answers: the message arrives during that.
    const fake = await script(`${LIVE_FAKE}
read -r line; take "$line"
sleep 2
answer "Too late."
while read -r line; do take "$line"; answer "Second: $said"; done`);
    const run = (restartEarly: boolean) => {
      const read: string[] = [];
      let takes = 0;
      return runCli({
        harness: "claude-code",
        prompt: "one",
        model: null,
        signal: new AbortController().signal,
        resolve: () => fake,
        inbox: {
          take: async () =>
            ++takes === 1 ? [{ id: "01a1f43a-0000-7000-8000-000000000003", text: "two" }] : [],
          read: (ids) => read.push(...ids),
          restartEarly: () => restartEarly,
        },
      }).then(
        (text) => ({ text, read }),
        (e: HarnessError) => ({ text: `error:${e.code}`, read }),
      );
    };
    const started = Date.now();
    expect(await run(true)).toEqual({ text: "error:restarted", read: [] });
    // It did not wait for the answer it was about to give.
    expect(Date.now() - started).toBeLessThan(1500);
    // Without leave to start again the message is handed to the run, which answers it after the first answer.
    expect(await run(false)).toEqual({
      text: "Too late.\n\nSecond: two",
      read: ["01a1f43a-0000-7000-8000-000000000003"],
    });
  });

  const liveSetup = async () => {
    const fake = await script(
      `for last; do :; done; printf '{"type":"result","subtype":"success","is_error":false,"result":"arg=%s"}\\n' "$last"`,
    );
    const settings = createTestSettings();
    let takes = 0;
    const ask = async () => {
      takes = 0;
      const out = await runCli({
        harness: "claude-code",
        prompt: "plain",
        model: null,
        resolve: () => fake,
        settings: settings.service,
        inbox: {
          take: async () => {
            takes++;
            return [];
          },
          read: () => {},
        },
      });
      return { out, takes };
    };
    return { settings, ask };
  };

  test("with the setting claudeLiveInput off the prompt is an argument again and nothing is written to the run; turned on again, the next run is live, with no restart", async () => {
    const { settings, ask } = await liveSetup();
    await settings.set("claudeLiveInput", "off");
    expect(await ask()).toEqual({ out: "arg=plain", takes: 0 });
    await settings.set("claudeLiveInput", "on");
    const live = await ask();
    expect(live.out).toBe("arg=--replay-user-messages");
    expect(live.takes).toBeGreaterThan(0);
    await settings.set("claudeLiveInput", "off");
    expect(await ask()).toEqual({ out: "arg=plain", takes: 0 });
    await settings.unset("claudeLiveInput");
    expect((await ask()).takes).toBeGreaterThan(0); // the registry default is on
  });

  test("the old variable ZETTA_CLAUDE_LIVE_INPUT has no effect: the stored value wins, and without one the default does", async () => {
    const { settings, ask } = await liveSetup();
    const was = process.env.ZETTA_CLAUDE_LIVE_INPUT;
    try {
      process.env.ZETTA_CLAUDE_LIVE_INPUT = "off";
      expect((await ask()).takes).toBeGreaterThan(0); // nothing stored: the default (on), not the variable
      await settings.set("claudeLiveInput", "on");
      expect((await ask()).takes).toBeGreaterThan(0);
      process.env.ZETTA_CLAUDE_LIVE_INPUT = "on";
      await settings.set("claudeLiveInput", "off");
      expect(await ask()).toEqual({ out: "arg=plain", takes: 0 }); // the stored off wins over the variable's on
    } finally {
      if (was === undefined) delete process.env.ZETTA_CLAUDE_LIVE_INPUT;
      else process.env.ZETTA_CLAUDE_LIVE_INPUT = was;
    }
  });

  const lightSetup = async () => {
    const fake = await script(
      `case " $* " in *" --disable-slash-commands "*) r=light;; *) r=full;; esac; printf '{"type":"result","subtype":"success","is_error":false,"result":"%s"}\\n' "$r"`,
    );
    const settings = createTestSettings();
    const ask = () =>
      runCli({
        harness: "claude-code",
        prompt: "read this",
        model: null,
        light: "on",
        resolve: () => fake,
        settings: settings.service,
      });
    return { settings, ask };
  };

  test("the setting lightRuns decides whether a light run is light, and a change applies to the next run", async () => {
    const { settings, ask } = await lightSetup();
    expect(await ask()).toBe("full"); // the default is off
    await settings.set("lightRuns", "on");
    expect(await ask()).toBe("light");
    await settings.set("lightRuns", "off");
    expect(await ask()).toBe("full");
    await settings.set("lightRuns", "on");
    await settings.unset("lightRuns");
    expect(await ask()).toBe("full");
  });

  test("the old variable ZETTA_LIGHT_RUNS has no effect", async () => {
    const { settings, ask } = await lightSetup();
    const was = process.env.ZETTA_LIGHT_RUNS;
    try {
      process.env.ZETTA_LIGHT_RUNS = "on";
      expect(await ask()).toBe("full"); // nothing stored: the default (off), not the variable
      await settings.set("lightRuns", "off");
      expect(await ask()).toBe("full");
      process.env.ZETTA_LIGHT_RUNS = "off";
      await settings.set("lightRuns", "on");
      expect(await ask()).toBe("light"); // the stored on wins over the variable's off
    } finally {
      if (was === undefined) delete process.env.ZETTA_LIGHT_RUNS;
      else process.env.ZETTA_LIGHT_RUNS = was;
    }
  });

  test("cliWith hands the settings to every run it starts", async () => {
    const settings = createTestSettings();
    await settings.set("lightRuns", "on");
    const fake = await script(
      `case " $* " in *" --disable-slash-commands "*) r=light;; *) r=full;; esac; printf '{"type":"result","subtype":"success","is_error":false,"result":"%s"}\\n' "$r"`,
    );
    const cli = cliWith(settings.service);
    const input = {
      harness: "claude-code" as const,
      prompt: "p",
      model: null,
      light: "on" as const,
      resolve: () => fake,
    };
    expect(await cli.run(input)).toBe("light");
    let streamed = "";
    for await (const chunk of cli.stream(input)) if (typeof chunk === "string") streamed += chunk;
    expect(streamed).toBe("light");
  });
});

import { killGroup } from "./harness";
import { test as osTest, expect as osExpect } from "bun:test";
osTest("killGroup is safe for missing processes on every platform branch", () => {
  osExpect(() => killGroup(2 ** 22 + 12345, "linux")).not.toThrow();
  osExpect(() => killGroup(2 ** 22 + 12345, "win32")).not.toThrow(); // taskkill is absent here; the failure must be swallowed
});

describe("supportsLiveShell", () => {
  test("a POSIX host runs the live-output wrapper", () => {
    expect(supportsLiveShell("darwin", false)).toBe(true);
    expect(supportsLiveShell("linux", false)).toBe(true);
  });
  test("a Windows host without Docker does not set CLAUDE_CODE_SHELL_PREFIX", () => {
    expect(supportsLiveShell("win32", false)).toBe(false);
  });
  test("a Windows host that runs the bot in Docker keeps it, the .sh runs in the container", () => {
    expect(supportsLiveShell("win32", true)).toBe(true);
  });
});

// The account of a run (modules/engine-accounts) is asked of whoever registered, for every caller, before any CLI starts.
describe.skipIf(process.platform === "win32")("the account of a run", () => {
  const { setRunAccounts } = require("./harness") as typeof import("./harness");
  const show = () =>
    script(
      'echo "token=${RUN_TOKEN:-none} folder=${RUN_FOLDER:-none} caller=${CALLER:-none} server=${ZETTA_SECRET:-none}"',
    );

  test("its variables reach the CLI, and win over what the caller passed", async () => {
    const fake = await show();
    const folder = await mkdtemp(join(tmpdir(), "zetta-account-"));
    const asked: unknown[] = [];
    setRunAccounts(async (run) => {
      asked.push(run);
      return {
        accountId: "acc-1",
        ownerUserId: "owner",
        env: { RUN_TOKEN: "theirs" },
        folder: { path: join(folder, "cli"), variable: "RUN_FOLDER" },
      };
    });
    const used: unknown[] = [];
    try {
      const out = await runCli({
        harness: "pi",
        prompt: "x",
        model: null,
        userId: "asker",
        payerUserId: "owner",
        botId: "bot-1",
        extraEnv: { RUN_TOKEN: "from-the-caller", CALLER: "kept" },
        onAccount: (u) => used.push(u),
        resolve: () => fake,
      });
      expect(out).toBe(`token=theirs folder=${join(folder, "cli")} caller=kept server=none`);
      expect(asked).toEqual([
        { harness: "pi", userId: "asker", payerUserId: "owner", botId: "bot-1", model: null },
      ]);
      expect(used).toEqual([{ harness: "pi", accountId: "acc-1", ownerUserId: "owner" }]);
    } finally {
      setRunAccounts(undefined);
    }
  });

  test("resuming a run finds the session saved before the bot had a folder of its own", async () => {
    const { setRunAccounts } = require("./harness") as typeof import("./harness");
    const root = await mkdtemp(join(tmpdir(), "zetta-resume-"));
    const legacy = join(root, "people", "asker");
    await mkdir(join(legacy, "projects", "-work"), { recursive: true });
    await writeFile(join(legacy, "projects", "-work", "s-1.jsonl"), "the cut off turn");
    const fake = await script(
      `printf '{"type":"result","subtype":"success","is_error":false,"result":"%s"}\\n' "$(cat "$CLAUDE_CONFIG_DIR/projects/-work/s-1.jsonl" 2>/dev/null || echo none)"`,
    );
    setRunAccounts(async () => ({
      accountId: "acc-1",
      ownerUserId: "owner",
      env: {},
      folder: { path: join(root, "bots", "helper"), variable: "CLAUDE_CONFIG_DIR", legacy },
    }));
    const before = process.env.ZETTA_CODE_ROOT;
    process.env.ZETTA_CODE_ROOT = join(root, "code");
    const run = (resume: boolean) =>
      runCli({
        harness: "claude-code",
        prompt: "x",
        model: null,
        userId: "asker",
        botId: "helper",
        code: { name: "dev", email: "dev@example.invalid", mode: "fixed" },
        session: { id: "s-1", resume },
        resolve: () => fake,
      });
    try {
      // A new session takes nothing from the folder of before.
      expect(await run(false)).toBe("none");
      expect(await run(true)).toBe("the cut off turn");
    } finally {
      setRunAccounts(undefined);
      if (before === undefined) delete process.env.ZETTA_CODE_ROOT;
      else process.env.ZETTA_CODE_ROOT = before;
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a folder of the run's own holds a link to the shared file only, and goes with the run", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zetta-shared-"));
    await writeFile(join(dir, "auth.json"), "before");
    await writeFile(join(dir, "history.jsonl"), "someone else's chat");
    // What a CLI does with its home: reads it, rewrites its sign-in in place, leaves files of its own.
    const fake = await script(
      'echo "$RUN_FOLDER|$(ls "$RUN_FOLDER" | tr "\\n" " ")|$(cat "$RUN_FOLDER/auth.json")"; printf renewed > "$RUN_FOLDER/auth.json"; : > "$RUN_FOLDER/log"',
    );
    setRunAccounts(async () => ({
      accountId: "acc-1",
      ownerUserId: "owner",
      env: {},
      folder: { path: dir, variable: "RUN_FOLDER", shared: ["auth.json", "missing.json"] },
    }));
    try {
      const out = await runCli({
        harness: "pi",
        prompt: "x",
        model: null,
        userId: "asker",
        resolve: () => fake,
      });
      const [home, listing, read] = out.split("|") as [string, string, string];
      expect(home).not.toBe(dir);
      expect(listing.trim()).toBe("auth.json");
      expect(read).toBe("before");
      expect(existsSync(home)).toBe(false);
      expect(await readFile(join(dir, "auth.json"), "utf8")).toBe("renewed");
      expect(existsSync(join(dir, "log"))).toBe(false);
    } finally {
      setRunAccounts(undefined);
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("no account: the run is the server's own sign-in, and says so", async () => {
    const fake = await show();
    setRunAccounts(async () => undefined);
    const used: unknown[] = [];
    try {
      const out = await runCli({
        harness: "pi",
        prompt: "x",
        model: null,
        userId: "asker",
        onAccount: (u) => used.push(u),
        resolve: () => fake,
      });
      expect(out).toBe("token=none folder=none caller=none server=none");
      expect(used).toEqual([{ harness: "pi" }]);
    } finally {
      setRunAccounts(undefined);
    }
  });

  test("a person with no account, where the server's sign-in is not for them, starts no CLI", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zetta-ran-"));
    const fake = await script(`touch ${join(dir, "ran")}; echo started`);
    setRunAccounts(async () => {
      throw new HarnessError("auth_required");
    });
    try {
      const code = await runCli({
        harness: "pi",
        prompt: "x",
        model: null,
        userId: "asker",
        resolve: () => fake,
      }).then(
        () => "ok",
        (e) => (e as HarnessError).code,
      );
      expect(code).toBe("auth_required");
      expect(await Bun.file(join(dir, "ran")).exists()).toBe(false);
    } finally {
      setRunAccounts(undefined);
    }
  });

  test("whoever chooses the account is told which keys the bot brings, and Codex reads the key under its own name", async () => {
    const asked: unknown[] = [];
    setRunAccounts(async (run) => {
      asked.push(run.keys);
      return { env: {} };
    });
    const print = await script('echo "key=$OPENAI_API_KEY codex=$CODEX_API_KEY"');
    try {
      const out = await runCli({
        harness: "codex",
        prompt: "x",
        model: null,
        userId: "asker",
        code: { mode: "fixed", name: "A", email: "a@example.invalid" },
        extraEnv: { OPENAI_API_KEY: "sk-test-openai", GITHUB_TOKEN: "ghp-test" },
        resolve: () => print,
      });
      expect(asked).toEqual([["openai"]]);
      expect(String(out)).toContain("key=sk-test-openai codex=sk-test-openai");
    } finally {
      setRunAccounts(undefined);
    }
  });

  test("a sign-in the engine refuses is reported with the account the run used, and no other failure is", async () => {
    const { setAccountRefused } = require("./harness") as typeof import("./harness");
    const refused: unknown[] = [];
    setAccountRefused((run) => refused.push(run));
    const run = async (body: string, account: boolean) => {
      setRunAccounts(async () =>
        account ? { accountId: "acc-1", ownerUserId: "owner", env: {} } : undefined,
      );
      return runCli({
        harness: "pi",
        prompt: "x",
        model: null,
        userId: "asker",
        resolve: await script(body).then((fake) => () => fake),
      }).then(
        () => "ok",
        (e) => (e as HarnessError).code,
      );
    };
    try {
      expect(await run('echo "Not logged in. Please run /login" >&2; exit 1', true)).toBe(
        "auth_required",
      );
      expect(refused).toEqual([{ accountId: "acc-1", harness: "pi" }]);
      // The same refusal on the server's own sign-in has no account to report.
      expect(await run('echo "Not logged in" >&2; exit 1', false)).toBe("auth_required");
      // A spent quota and any other failure leave the account alone.
      expect(await run('echo "usage limit reached" >&2; exit 1', true)).toBe("quota");
      expect(await run('echo "segfault" >&2; exit 1', true)).toBe("failed");
      expect(refused).toHaveLength(1);
    } finally {
      setRunAccounts(undefined);
      setAccountRefused(undefined);
    }
  });

  test("a spent limit is reported with the account, the window and the reset, before the failure is thrown, and only for a run on an account", async () => {
    const { setAccountExhausted } = require("./harness") as typeof import("./harness");
    const marked: unknown[] = [];
    let order = "";
    setAccountExhausted(async (run) => {
      // A turn of the event loop: the mark is slow compared with the failure, which must still wait for it.
      await new Promise<void>((done) => setImmediate(done));
      marked.push(run);
      order += "marked,";
    });
    const reset = Math.floor((Date.now() + 2 * 3600_000) / 1000);
    const run = async (body: string, account: boolean) => {
      setRunAccounts(async () =>
        account ? { accountId: "acc-1", ownerUserId: "owner", env: {} } : undefined,
      );
      return runCli({
        harness: "pi",
        prompt: "x",
        model: null,
        userId: "asker",
        resolve: await script(body).then((fake) => () => fake),
      }).then(
        () => "ok",
        (e) => {
          order += "thrown";
          return (e as HarnessError).code;
        },
      );
    };
    try {
      expect(await run(`echo "5-hour usage limit reached|${reset}" >&2; exit 1`, true)).toBe(
        "quota",
      );
      // The mark is made before the caller can retry on another account.
      expect(order).toBe("marked,thrown");
      expect(marked).toEqual([
        {
          accountId: "acc-1",
          harness: "pi",
          limit: { window: "five_hour", resetsAt: new Date(reset * 1000).toISOString() },
        },
      ]);
      // No account, a sign-in failure and any other failure mark nothing.
      expect(await run('echo "usage limit reached" >&2; exit 1', false)).toBe("quota");
      expect(await run('echo "Not logged in" >&2; exit 1', true)).toBe("auth_required");
      expect(await run('echo "segfault" >&2; exit 1', true)).toBe("failed");
      expect(marked).toHaveLength(1);
    } finally {
      setRunAccounts(undefined);
      setAccountExhausted(undefined);
    }
  });

  test("a run stopped by a limit carries the window and the reset, and never the engine's sentence", async () => {
    const reset = Math.floor((Date.now() + 2 * 3600_000) / 1000);
    const error = await runCli({
      harness: "pi",
      prompt: "x",
      model: null,
      userId: "asker",
      resolve: await script(
        `echo "5-hour usage limit reached|${reset} sign in again" >&2; exit 1`,
      ).then((fake) => () => fake),
    }).then(
      () => undefined,
      (e) => e as HarnessError,
    );
    expect(error?.code).toBe("quota");
    expect(error?.limit).toEqual({
      window: "five_hour",
      resetsAt: new Date(reset * 1000).toISOString(),
    });
    expect(JSON.stringify(error?.limit)).not.toContain("sign in");
  });

  test("in a container the account's folder is mounted, and its secret is named, never written", () => {
    const args = dockerArgs(
      {
        bin: "docker",
        image: "img",
        network: "none",
        memory: "1g",
        cpus: "1",
        pids: 64,
        engine: "docker",
      } as never,
      {
        name: "run-1",
        argv: ["pi", "-p", "x"],
        accountDir: "/data/engine-accounts/acc-1",
        env: { RUN_TOKEN: "theirs", RUN_FOLDER: "/zetta-account" },
      },
    );
    expect(args.join(" ")).toContain("-v /data/engine-accounts/acc-1:/zetta-account:rw");
    expect(args.join(" ")).toContain("-e RUN_TOKEN");
    expect(args.join(" ")).not.toContain("theirs");
    // A shared file is mounted over the run's own folder: the folder first, or the file would be hidden under it.
    const line = dockerArgs({ bin: "docker", image: "img" } as never, {
      name: "run-2",
      argv: ["codex"],
      accountDir: "/tmp/run",
      accountFiles: [{ from: "/data/engine-accounts/acc-1/auth.json", name: "auth.json" }],
      env: {},
    }).join(" ");
    expect(line).toContain(
      "-v /tmp/run:/zetta-account:rw -v /data/engine-accounts/acc-1/auth.json:/zetta-account/auth.json:rw",
    );
  });
});

describe("how hard to think", () => {
  const argv = (harness: "codex" | "pi" | "omp", thinking?: string, code?: "full") =>
    harnessCommands[harness]("hi", null, code, thinking ? { thinking } : undefined);

  test("Codex, Pi and OMP are told in their own words, before the prompt", () => {
    expect(argv("codex", "high").slice(-3)).toEqual(["-c", 'model_reasoning_effort="high"', "hi"]);
    expect(argv("pi", "off")).toContain("--thinking");
    // Pi without code keeps `--no-tools` as the last flag of its list.
    const pi = argv("pi", "low");
    expect(pi.indexOf("--thinking")).toBeLessThan(pi.indexOf("--no-tools"));
    expect(argv("omp", "auto")).toEqual(["omp", "-p", "--no-session", "--thinking", "auto", "hi"]);
  });

  test("a level the engine does not take is left out, and so is none at all", () => {
    for (const harness of ["codex", "pi", "omp"] as const) {
      expect(argv(harness).join(" ")).not.toMatch(/thinking|reasoning/);
      expect(argv(harness, "ultra").join(" ")).not.toMatch(/thinking|reasoning/);
    }
    // A level saved for Pi on a bot that now runs on Claude Code (a fallback, a person's own engine).
    const profile = {
      preset: "auto" as const,
      allow: [],
      deny: [],
      appendPrompt: "",
      effort: "off",
      maxBudgetCents: null,
      files: {},
      skills: [],
    };
    const claude = (effort: string) =>
      harnessCommands["claude-code"]("hi", null, undefined, { profile: { ...profile, effort } });
    expect(claude("off")).not.toContain("--effort");
    expect(claude("max")).toContain("--effort");
  });
});

describe("one configuration per bot", () => {
  const profile = (effort: string) => ({ effort, skills: [], files: {} }) as never;

  test("each engine's run carries the bot's model and thinking level", () => {
    const flags = {
      "claude-code": [{ profile: profile("high") }, "--effort"],
      hermes: [{ profile: profile("high") }, "--reasoning"],
      codex: [{ thinking: "high" }, "-c"],
      pi: [{ thinking: "high" }, "--thinking"],
      omp: [{ thinking: "high" }, "--thinking"],
    } as const;
    for (const [engine, [settings, flag]] of Object.entries(flags)) {
      const argv = harnessCommands[engine as keyof typeof flags]("do it", "m1", "git", settings);
      expect(argv).toContain("m1");
      // Codex takes it as one of several `-c` settings; the others as the value of their own flag.
      const value = engine === "codex" ? 'model_reasoning_effort="high"' : "high";
      expect(argv[argv.lastIndexOf(flag) + 1]).toBe(value);
    }
  });

  test("OMP saves no session: its folder is the account's, shared by every bot on it", () => {
    for (const code of [undefined, "git", "full"] as const)
      expect(harnessCommands.omp("hi", null, code)).toContain("--no-session");
  });

  test.skipIf(process.platform === "win32")(
    "a session saved in the folder of before is copied into the bot's, never over a newer one or through a link",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "zetta-sessions-"));
      const from = join(root, "people", "bo");
      const to = join(root, "bots", "helper");
      const session = (base: string, id: string) => join(base, "projects", "-work", `${id}.jsonl`);
      await mkdir(join(from, "projects", "-work"), { recursive: true });
      await mkdir(to, { recursive: true });
      await writeFile(session(from, "cut-off"), "old");
      await writeFile(session(from, "other"), "another chat");

      await adoptSession(from, to, "cut-off");
      expect(await readFile(session(to, "cut-off"), "utf8")).toBe("old");
      // Only the session asked for: the rest of that folder mixed bots together.
      expect(existsSync(session(to, "other"))).toBe(false);

      await writeFile(session(to, "cut-off"), "newer");
      await adoptSession(from, to, "cut-off");
      expect(await readFile(session(to, "cut-off"), "utf8")).toBe("newer");

      const secret = join(root, "secret");
      await writeFile(secret, "not a session");
      await symlink(secret, session(from, "planted"));
      await adoptSession(from, to, "planted");
      expect(existsSync(session(to, "planted"))).toBe(false);

      const outside = join(root, "outside");
      const redirected = join(root, "bots", "redirected");
      await mkdir(outside);
      await mkdir(redirected);
      await symlink(outside, join(redirected, "projects"));
      await adoptSession(from, redirected, "other");
      expect(existsSync(join(outside, "-work", "other.jsonl"))).toBe(false);

      await adoptSession(from, to, "../../secret");
      await adoptSession(join(root, "nobody"), to, "other");
      expect(existsSync(session(to, "other"))).toBe(false);
      await rm(root, { recursive: true, force: true });
    },
  );
});
