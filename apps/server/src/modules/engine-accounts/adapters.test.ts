import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { ENGINE_SIGN_IN, signInMethod } from "@zetta/core/engine-accounts";

import { accountFolder, attach, botFolder, guidedRun, keyPlace, loginCheck } from "./adapters";
import { plain } from "./sign-in";

const guided = (engine: Parameters<typeof guidedRun>[0], id: string) => {
  const method = signInMethod(engine, id);
  if (method?.way !== "guided") throw new Error("not guided");
  return guidedRun(engine, method);
};
const account = (over: Partial<Parameters<typeof attach>[0]>) => ({
  id: "0192f3a0-0000-7000-8000-0000000000aa",
  ownerUserId: "ana",
  engine: "claude-code" as const,
  kind: "token" as const,
  provider: null,
  ...over,
});

describe("what a sign-in command prints", () => {
  // The texts are what each CLI printed on 2026-11-26 (claude 2.1.332, codex 0.163.0, omp 18.6.1), with the secrets replaced.
  test("Claude Code in a terminal: the link, then the token", () => {
    const run = guided("claude-code", "subscription");
    expect(run.terminal).toBe(true);
    const screen =
      "Thiswillguideyouthroughlong-lived(1-year)authtokensetup · Browser didn't open?Use the URLbelowtosignin(c to copy) https://claude.ai/oauth/authorize?ID8tEL9FKiexW4GuXdVC1jm Pastecodehereifprompted ╭────";
    expect(run.read(screen)).toEqual({
      url: "https://claude.ai/oauth/authorize?ID8tEL9FKiexW4GuXdVC1jm",
      token: undefined,
    });
    const token = `sk-ant-oat01-${"a1B2_c3-".repeat(6)}`;
    expect(
      run.read(`${screen} Your OAuth token (valid for 1 year): ${token} Store this`).token,
    ).toBe(token);
    // The screen arrives in pieces: the first part of a token is not the token.
    expect(run.read(`${screen} Your OAuth token: ${token.slice(0, 40)}`).token).toBeUndefined();
    expect(run.env("/acc")).toEqual({ CLAUDE_CONFIG_DIR: "/acc" });
  });

  test("Claude Code 2.1.312, the version the images pin, prints another address", () => {
    const link = "https://claude.com/cai/oauth/authorize?code=true&client_id=x&state=y";
    const screen = `Browser didn't open? Use the url below to sign in (c to copy) ${link} Paste code here if prompted >`;
    expect(guided("claude-code", "subscription").read(screen).url).toBe(link);
    expect(
      guided("claude-code", "subscription").read("https://claude.com/other/oauth/authorize?a").url,
    ).toBeUndefined();
  });

  test("Claude Code refusing a code is read, however its words are laid out", () => {
    const run = guided("claude-code", "subscription");
    // As 2.1.312 draws it, once the terminal marks are taken off.
    const refused = run.read(
      plain(
        "\x1b[4AOAuth error: That code wasn't accepted. It may\x1b[49Gbe\x1b[52Gincomplete.\r\x1b[1BPress\x1b[8GEnter\x1b[14Gto\x1b[17Gretry.",
      ),
    ).refused;
    expect(refused).toContain("did not accept that code");
    expect(run.read("OAutherror:Invalid code").refused).toBe(refused);
    expect(run.read("Paste code here if prompted >").refused).toBeUndefined();
  });

  test("Pi: every plan sign-in is a link and a whole one-time code, as its screens print them", () => {
    const screens = {
      "openai-codex": ["https://auth.openai.com/codex/device", "HZRF-PS181"],
      xai: ["https://accounts.x.ai/oauth2/device?user_code=NXYJ-D4V7", "NXYJ-D4V7"],
      "kimi-coding": [
        "https://www.kimi.com/code/authorize_device?user_code=HQGF-XCVX",
        "HQGF-XCVX",
      ],
      meta: ["https://auth.meta.com/oauth/device/?code=FKRP-QKGH", "FKRP-QKGH"],
      "github-copilot": ["https://github.com/login/device", "BDA8-AC5B"],
    };
    const plans = ENGINE_SIGN_IN.pi.filter((m) => m.way === "guided");
    expect(plans.map((m) => m.provider).sort()).toEqual(Object.keys(screens).sort());
    for (const method of plans) {
      const [url, code] = screens[method.provider as keyof typeof screens]!;
      const run = guidedRun("pi", method);
      expect(run.argv).toEqual(["pi", "auth", "login", method.provider!, "--no-browser"]);
      expect(run.terminal).toBe(true);
      expect(run.env("/f")).toEqual({ PI_CODING_AGENT_DIR: "/f" });
      expect(
        run.read(`Open ${url} and enter code: ${code}\r\nWaiting for authentication...`),
      ).toEqual({ url, code });
      // Half a code is not a code.
      expect(run.read(`Open ${url} and enter code: ${code!.slice(0, -2)}`).code).toBeUndefined();
    }
  });

  test("Pi: Copilot's question about an Enterprise domain is answered with a blank line", () => {
    const run = guided("pi", "subscription-copilot");
    expect(
      run.read("GitHub Enterprise URL/domain (blank for github.com) (company.ghe.com):"),
    ).toEqual({ url: undefined, code: undefined, answer: "" });
  });

  test("Pi: signed in is what `pi auth check` says", () => {
    const check = loginCheck("pi", "xai")!;
    expect(check.argv).toEqual(["pi", "auth", "check", "--provider", "xai", "--json"]);
    expect(check.signedIn('{"status":"ready","provider":"xai"}', 0)).toBe(true);
    expect(check.signedIn('{"status":"not_ready","reason":"credentials_not_configured"}', 1)).toBe(
      false,
    );
  });

  test("Codex: a link and a one-time code, and nothing to type", () => {
    const run = guided("codex", "subscription");
    expect(run.terminal).toBe(false);
    const text = plain(
      "Welcome to Codex [v\x1b[90m0.163.0\x1b[0m]\n1. Open this link in your browser and sign in to your account\n   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\n\n2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m\n   \x1b[94mAB12-CD345\x1b[0m\n",
    );
    expect(run.read(text)).toEqual({
      url: "https://auth.openai.com/codex/device",
      code: "AB12-CD345",
    });
    expect(run.env("/acc")).toEqual({ CODEX_HOME: "/acc" });
  });

  test("OMP: the link after its own line, for the provider asked", () => {
    const run = guided("omp", "subscription-openai");
    expect(run.argv).toEqual(["omp", "login", "openai-codex"]);
    const text =
      "See https://example.invalid/docs first.\nOpen this URL in your browser:\nhttps://claude.ai/oauth/authorize?client_id=x&state=y\nLocal shortcut (this machine only): http://localhost:54545/launch\n";
    expect(run.read(text).url).toBe("https://claude.ai/oauth/authorize?client_id=x&state=y");
    expect(run.env("/acc")).toEqual({ PI_CODING_AGENT_DIR: "/acc" });
  });

  test("a terminal's own marks are taken off, and a link inside a hyperlink wrapper is kept", () => {
    expect(plain("\x1b[1mBold\x1b[0m \x1b[2K\x1b[10;4Hmoved")).toBe(" Bold    moved");
    expect(
      plain(
        "visit:\n\x1b]8;;https://claude.ai/oauth/authorize?abc\x07link text\x1b]8;;\x07 done",
      ).replace(/\s+/g, " "),
    ).toBe("visit: https://claude.ai/oauth/authorize?abc link text done");
  });
});

describe("whether a sign-in still holds", () => {
  test("Codex and OMP answer; Claude Code has a token and Pi a key, so nothing is asked", () => {
    const codex = loginCheck("codex", null)!;
    expect(codex.signedIn("Logged in using ChatGPT", 0)).toBe(true);
    expect(codex.signedIn("Not logged in", 0)).toBe(false);
    expect(codex.signedIn("Logged in using ChatGPT", 1)).toBe(false);
    const omp = loginCheck("omp", "anthropic")!;
    expect(omp.argv).toEqual(["omp", "token", "anthropic", "--list"]);
    expect(omp.signedIn('No OAuth accounts found for provider "anthropic".', 0)).toBe(false);
    expect(omp.signedIn("1  ana@example.invalid", 0)).toBe(true);
    expect(loginCheck("claude-code", null)).toBeUndefined();
    expect(loginCheck("pi", null)).toBeUndefined();
  });
});

describe("what a run gets from an account", () => {
  const id = account({}).id;
  const of = (userId: string, botId: string | undefined = "helper") => ({ userId, botId });

  test("a subscription token travels in the engine's own variable, with a config folder of the bot that runs", () => {
    expect(attach(account({}), "sk-ant-oat01-x", of("bo"))).toEqual({
      accountId: id,
      ownerUserId: "ana",
      env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-x" },
      folder: {
        path: botFolder(id, "helper"),
        legacy: join(accountFolder(id), "people", "bo"),
        variable: "CLAUDE_CONFIG_DIR",
      },
    });
    expect(botFolder(id, "helper")).toBe(join(accountFolder(id), "bots", "helper"));
    expect(botFolder(id, "../../x")).toBe(join(accountFolder(id), "bots", "______x"));
  });

  test("no two bots share a Claude Code folder, and everyone who talks to one bot does", () => {
    const folder = (userId: string, botId: string) =>
      attach(account({}), "sk-ant-oat01-x", of(userId, botId)).folder!.path;
    expect(folder("ana", "writer")).not.toBe(folder("ana", "coder"));
    expect(folder("ana", "writer")).toBe(folder("bo", "writer"));
  });

  test("a run of no bot gets a folder of its own, thrown away with it", () => {
    expect(
      attach(account({}), "sk-ant-oat01-x", { userId: "bo", botId: undefined }).folder,
    ).toEqual({ path: accountFolder(id), variable: "CLAUDE_CONFIG_DIR", shared: [] });
  });

  test("a key travels in its provider's variable", () => {
    expect(
      attach(account({ kind: "api_key", provider: "anthropic" }), "sk-ant-api", of("ana")).env,
    ).toEqual({ ANTHROPIC_API_KEY: "sk-ant-api" });
    expect(
      attach(account({ engine: "pi", kind: "api_key", provider: "google" }), "g-key", of("ana"))
        .env,
    ).toEqual({
      GEMINI_API_KEY: "g-key",
    });
  });

  test("Codex and Pi get a home of the run's own that shares only the sign-in; OMP the account's folder", () => {
    const key = attach(
      account({ engine: "codex", kind: "api_key", provider: "openai" }),
      "sk-openai",
      of("bo"),
    );
    expect(key.env).toEqual({ OPENAI_API_KEY: "sk-openai", CODEX_API_KEY: "sk-openai" });
    expect(key.folder).toEqual({
      path: accountFolder(id),
      variable: "CODEX_HOME",
      shared: ["auth.json"],
    });
    const login = attach(account({ engine: "codex", kind: "login" }), undefined, of("bo"));
    expect(login.env).toEqual({});
    expect(login.folder).toEqual(key.folder);
    expect(
      attach(account({ engine: "pi", kind: "login", provider: "xai" }), undefined, of("bo")).folder,
    ).toEqual({ path: accountFolder(id), variable: "PI_CODING_AGENT_DIR", shared: ["auth.json"] });
    expect(
      attach(account({ engine: "omp", kind: "login", provider: "anthropic" }), undefined, of("bo"))
        .folder,
    ).toEqual({ path: accountFolder(id), variable: "PI_CODING_AGENT_DIR" });
  });

  test("an account that cannot be used gives nothing, never half of a run", () => {
    expect(() => attach(account({}), undefined, of("ana"))).toThrow();
    expect(() => attach(account({ engine: "codex" }), "token", of("ana"))).toThrow();
    expect(() =>
      attach(account({ kind: "api_key", provider: "nobody" }), "key", of("ana")),
    ).toThrow();
    expect(() =>
      attach(account({ kind: "api_key", provider: "anthropic" }), undefined, of("ana")),
    ).toThrow();
  });

  test("an account's folder is named after it, inside the server's data folder", () => {
    expect(accountFolder("abc")).toEndWith(join("engine-accounts", "abc"));
  });
});

describe("a key chosen for one bot", () => {
  test("pays first where the engine can be billed to nothing else", () => {
    expect(keyPlace("claude-code", null, ["anthropic"])).toBe("first");
    expect(keyPlace("codex", "gpt-6", ["github", "openai"])).toBe("first");
    expect(keyPlace("pi", "anthropic/claude-opus-5-6", ["anthropic"])).toBe("first");
  });
  test("pays only without an account where it may be a key for the bot's tools", () => {
    expect(keyPlace("opencode", null, ["openai"])).toBe("without_account");
    expect(keyPlace("pi", null, ["openai"])).toBe("without_account");
  });
  test("is not for the engine when the engine does not read it", () => {
    expect(keyPlace("claude-code", null, ["openai", "github"])).toBe("unused");
    expect(keyPlace("pi", "xai/grok-4.7", ["anthropic"])).toBe("unused");
    expect(keyPlace("claude-code", null, [])).toBe("unused");
  });
});
