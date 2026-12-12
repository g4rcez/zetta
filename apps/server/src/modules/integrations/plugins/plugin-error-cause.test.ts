import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { explain, problemForBot } from "../../chat/explain";
import { configureHomeAssistant, haFetch } from "./homeassistant";
import { PluginError, type PluginContext } from "./registry";
import { activate, actor, world } from "./test-world";
import { configureSlack, SLACK } from "./slack";
import { configureTelegram, TELEGRAM } from "./telegram";
import { configureWebhook } from "./webhook";
import { configureWhatsapp, WHATSAPP } from "./whatsapp";
import { rest } from "./rest";
import { configureVault, run as runVaultCommand, spawnExec } from "./vault/exec";
import { ONEPASSWORD } from "./vault/onepassword";
import { OPENBAO, resetOpenBaoState } from "./vault/openbao";
import { configureRedditForTests, rfetch } from "./reddit/oauth";

/** A secret in the shape the Telegram client really builds: the bot token sits in the path of the request. */
const URL_WITH_TOKEN = "http://api.example.invalid/bot123456:FAKE-TOKEN-VALUE/send";
const PIECES = ["bot123456", "FAKE-TOKEN-VALUE", "api.example.invalid", "123456:", "/send"];
const leaks = (text: string) => PIECES.filter((p) => text.includes(p));

/** What a failed fetch looks like when the platform put the request URL in the message (and in the cause chain). */
const fetchFailure = (code: string) =>
  Object.assign(
    new Error(`Unable to connect. Is the computer able to access the url? ${URL_WITH_TOKEN}`),
    {
      code,
      path: URL_WITH_TOKEN,
      cause: new Error(URL_WITH_TOKEN),
    },
  );

describe("PluginError keeps only a safe code of its cause", () => {
  test("the code of the cause is exposed and nothing else of it is", () => {
    const error = new PluginError("UNREACHABLE", "Telegram could not be reached.", undefined, {
      cause: fetchFailure("ECONNREFUSED"),
    });
    expect(error.causeCode).toBe("ECONNREFUSED");
    expect(error.code).toBe("UNREACHABLE");
    expect(error.message).toBe("UNREACHABLE (ECONNREFUSED)");
    expect(String(error)).toBe("Error: UNREACHABLE (ECONNREFUSED)");
    expect(error.safe).toBe("Telegram could not be reached.");
    for (const text of [
      String(error),
      error.message,
      error.stack ?? "",
      JSON.stringify(error),
      error.safe,
      error.fix ?? "",
      JSON.stringify({ ...error }),
      Object.keys(error).join(","),
    ])
      expect(leaks(text)).toEqual([]);
    expect(error.cause).toBeUndefined();
    expect(Object.keys(error)).not.toContain("causeCode");
    expect(Object.keys(error)).not.toContain("message");
    expect(JSON.stringify(error)).not.toContain("ECONNREFUSED");
  });

  test("a cause with no usable code falls back to its name, and a message or a URL is never taken as a code", () => {
    expect(
      new PluginError("UNREACHABLE", "x", undefined, {
        cause: new DOMException("t", "TimeoutError"),
      }).causeCode,
    ).toBe("TimeoutError");
    class Boom extends Error {
      override name = "AbortError";
    }
    expect(
      new PluginError("UNREACHABLE", "x", undefined, { cause: new Boom(URL_WITH_TOKEN) }).causeCode,
    ).toBe("AbortError");
    const bad = [
      { code: URL_WITH_TOKEN, name: "x y" },
      { code: "x".repeat(41) },
      { code: 7 },
      "text with a URL " + URL_WITH_TOKEN,
      null,
      undefined,
      { code: "", name: "" },
    ];
    for (const cause of bad) {
      const error = new PluginError("UNREACHABLE", "x", undefined, { cause });
      expect(error.causeCode).toBeUndefined();
      expect(error.message).toBe("UNREACHABLE");
      expect(leaks(JSON.stringify(error) + String(error) + (error.stack ?? ""))).toEqual([]);
    }
    const none = new PluginError("UNREACHABLE", "x");
    expect(none.causeCode).toBeUndefined();
    expect(none.message).toBe("UNREACHABLE");
    expect(String(none)).toBe("Error: UNREACHABLE");
  });

  test("the message carries the code of the cause for a name too, and never a URL-like or sentence-like value", () => {
    expect(
      new PluginError("TIMEOUT", "x", undefined, { cause: new DOMException("t", "TimeoutError") })
        .message,
    ).toBe("TIMEOUT (TimeoutError)");
    expect(
      new PluginError("UNREACHABLE", "x", undefined, {
        cause: { code: URL_WITH_TOKEN, name: "a sentence about the failure" },
      }).message,
    ).toBe("UNREACHABLE");
    expect(
      new PluginError("UNREACHABLE", "x", undefined, { cause: { code: "x".repeat(41) } }).message,
    ).toBe("UNREACHABLE");
  });
});

describe("what the bot and the person are told", () => {
  test("a cause with a token in its message leaves no part of it in the explanation, the bot text or the audit shape", () => {
    const error = new PluginError(
      "UNREACHABLE",
      "Telegram could not be reached from the server.",
      "Try again.",
      {
        cause: fetchFailure("ECONNRESET"),
      },
    );
    const problem = explain("Telegram: send message", error);
    const everything = [JSON.stringify(problem), problemForBot(problem)];
    for (const text of everything) {
      expect(leaks(text)).toEqual([]);
      expect(text).not.toContain("ECONNRESET");
    }
    expect(problem.code).toBe("UNREACHABLE");
    expect(problem.why).toBe("Telegram could not be reached from the server.");
  });
});

describe("Home Assistant keeps the network failure code", () => {
  beforeAll(() => configureHomeAssistant({ allowPrivate: true }));
  afterAll(() => configureHomeAssistant({}));

  test("a stand-in that is no longer listening gives UNREACHABLE, the same words, and the refusal code of the platform", async () => {
    const stub = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("{}") });
    const baseUrl = `http://127.0.0.1:${stub.port}`;
    await stub.stop(true);
    const ctx = {
      userId: "u",
      setConfig: async () => {},
      config: { baseUrl, token: "t" },
    } as never;
    const error = await haFetch(ctx, "/api/").then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(PluginError);
    const failure = error as PluginError;
    expect(failure.code).toBe("UNREACHABLE");
    expect(failure.safe).toBe("Home Assistant could not be reached.");
    expect(failure.fix).toBe("Check the address and that the server is running.");
    expect(failure.causeCode).toMatch(/ECONNREFUSED|ConnectionRefused/);
    expect(failure.message).toMatch(/^UNREACHABLE \((ECONNREFUSED|ConnectionRefused)\)$/);
    expect(JSON.stringify(failure)).not.toContain(String(stub.port));
  });
});

/** The address of a loopback port nothing listens on: a real refused connection, no stand-in needed. */
async function closedBase() {
  const stub = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("{}") });
  const base = `http://127.0.0.1:${stub.port}`;
  await stub.stop(true);
  return base;
}
const failure = async (run: () => Promise<unknown>) => {
  const error = await run().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PluginError);
  return error as PluginError;
};
const REFUSED = /ECONNREFUSED|ConnectionRefused/;
const REFUSED_MESSAGE = /^UNREACHABLE \((ECONNREFUSED|ConnectionRefused)\)$/;
const plain = (config: Record<string, string> = {}): PluginContext => ({
  userId: "u",
  config,
  setConfig: async () => {},
});

describe("every family keeps the code of a refused connection", () => {
  test("a plain REST call (Trello, Vercel, ElevenLabs, ...)", async () => {
    const base = await closedBase();
    const error = await failure(() => rest({ service: "Trello", url: `${base}/x`, keyHint: "k" }));
    expect(error.code).toBe("UNREACHABLE");
    expect(error.safe).toBe("Trello could not be reached.");
    expect(error.causeCode).toMatch(REFUSED);
    expect(error.message).toMatch(REFUSED_MESSAGE);
  });

  test("Telegram, whose request URL holds the bot token", async () => {
    const base = await closedBase();
    configureTelegram({ apiBase: base });
    try {
      const token = `123456789:${"x".repeat(35)}`;
      const error = await failure(() => TELEGRAM.install!(plain({ token })));
      expect(error.code).toBe("UNREACHABLE");
      expect(error.safe).toBe("Telegram could not be reached from the server.");
      expect(error.causeCode).toMatch(REFUSED);
      expect(error.message).toMatch(REFUSED_MESSAGE);
      for (const text of [String(error), error.stack ?? "", JSON.stringify(error)])
        expect(text).not.toContain(token);
    } finally {
      configureTelegram({});
    }
  });

  test("Slack", async () => {
    const base = await closedBase();
    configureSlack({ apiBase: base });
    try {
      const error = await failure(() =>
        SLACK.install!(plain({ botToken: "xoxb-1234567890-test", signingSecret: "s" })),
      );
      expect(error.code).toBe("UNREACHABLE");
      expect(error.causeCode).toMatch(REFUSED);
      expect(error.message).toMatch(REFUSED_MESSAGE);
    } finally {
      configureSlack({});
    }
  });

  test("WhatsApp (WAHA)", async () => {
    const base = await closedBase();
    configureWhatsapp({ allowPrivate: true });
    try {
      const chats = WHATSAPP.tools!.find((t) => t.name === "list_chats")!;
      const error = await failure(() => chats.handler(plain({ baseUrl: base }), {}));
      expect(error.code).toBe("UNREACHABLE");
      expect(error.safe).toBe("WAHA could not be reached.");
      expect(error.causeCode).toMatch(REFUSED);
      expect(error.message).toMatch(REFUSED_MESSAGE);
    } finally {
      configureWhatsapp({});
    }
  });

  test("the webhook plugin, through the transport it was given", async () => {
    configureWebhook({
      assertPublic: async () => {},
      fetch: async () => {
        throw fetchFailure("ECONNRESET");
      },
    });
    try {
      const { webhookPlugin } = await import("./webhook");
      const post = webhookPlugin.tools!.find((t) => t.name === "post")!;
      const error = await failure(() => post.handler(plain(), { url: URL_WITH_TOKEN, text: "x" }));
      expect(error.code).toBe("UNREACHABLE");
      expect(error.causeCode).toBe("ECONNRESET");
      expect(error.message).toBe("UNREACHABLE (ECONNRESET)");
    } finally {
      configureWebhook({});
    }
  });
});

describe("the real call path (plugin service, audit rows, bot result)", () => {
  test("a cause whose message holds a URL with a token reaches no error text, no audit row and no bot text", async () => {
    const inserted: unknown[] = [];
    const db = {
      insert: () => ({
        values: async (row: unknown) => {
          inserted.push(row);
        },
      }),
    };
    configureWebhook({
      assertPublic: async () => {},
      fetch: async () => {
        throw fetchFailure("ECONNREFUSED");
      },
    });
    try {
      const { plugins } = world({ db });
      await activate(plugins, "u-cause", "webhook", "bot-cause");
      const thrown = await failure(() =>
        plugins.callTool(actor("u-cause"), "bot-cause", "webhook", "post", {
          url: URL_WITH_TOKEN,
          text: "x",
        }),
      );
      expect(thrown.code).toBe("UNREACHABLE");
      expect(thrown.causeCode).toBe("ECONNREFUSED");
      expect(thrown.message).toBe("UNREACHABLE (ECONNREFUSED)");

      const problem = explain("Webhook: post", thrown);
      const seen = [
        String(thrown),
        thrown.message,
        thrown.stack ?? "",
        JSON.stringify(thrown),
        thrown.safe,
        thrown.fix ?? "",
        JSON.stringify(problem),
        problemForBot(problem),
        JSON.stringify(inserted),
      ];
      for (const text of seen) {
        expect(leaks(text)).toEqual([]);
        expect(text).not.toContain("causeCode");
      }
      // The audit row was written (the failure is recorded) and holds only its closed tokens.
      expect(inserted.length).toBeGreaterThan(0);
      expect(JSON.stringify(inserted)).not.toContain("ECONNREFUSED");
      expect(JSON.stringify(inserted)).toContain("failed");
    } finally {
      configureWebhook({});
    }
  });
});

describe("the sites plan 056 converted keep the failure code and leak no secret", () => {
  const SECRET = "sk-test-0000000000000000";
  const withSecret = (code: string) =>
    Object.assign(new Error(`failed for http://127.0.0.1:1/${SECRET}`), {
      code,
      path: `http://127.0.0.1:1/${SECRET}`,
    });
  const everything = (e: PluginError) =>
    [String(e), e.message, e.safe, e.fix ?? "", e.stack ?? "", JSON.stringify(e)].join("\n");
  const expectCause = (e: unknown, code: string) => {
    expect(e).toBeInstanceOf(PluginError);
    const error = e as PluginError;
    expect(error.code).toBe("UNREACHABLE");
    expect(error.causeCode).toBe(code);
    expect(error.message).toBe(`UNREACHABLE (${code})`);
    expect(everything(error)).not.toContain(SECRET);
  };
  const vaultCtx = (config: Record<string, string>): PluginContext => ({
    userId: "u1",
    config,
    async setConfig() {},
  });
  afterAll(() => {
    configureVault({ exec: spawnExec, fetch, allowPrivate: false });
    configureRedditForTests({});
    resetOpenBaoState();
  });

  test("a vault command that could not be run", async () => {
    configureVault({
      exec: async () => {
        throw withSecret("EACCES");
      },
    });
    expectCause(await runVaultCommand("op", "1Password", ["x"], {}).catch((e) => e), "EACCES");
  });

  test("1Password Connect that cannot be reached", async () => {
    configureVault({
      allowPrivate: true,
      fetch: (async () => {
        throw withSecret("ECONNREFUSED");
      }) as never,
    });
    const c = vaultCtx({
      connectUrl: `http://127.0.0.1:1/${SECRET}`,
      connectToken: "conn-tok",
    });
    expectCause(await ONEPASSWORD.connect!(c, { browse: {} }).catch((e) => e), "ECONNREFUSED");
  });

  test("OpenBao that cannot be reached", async () => {
    resetOpenBaoState();
    configureVault({
      allowPrivate: true,
      fetch: (async () => {
        throw withSecret("ECONNRESET");
      }) as never,
    });
    const c = vaultCtx({ baseUrl: `http://127.0.0.1:1/${SECRET}`, token: "tok" });
    expectCause(await OPENBAO.connect!(c, { browse: {} }).catch((e) => e), "ECONNRESET");
  });

  test("Reddit that cannot be reached", async () => {
    configureRedditForTests({
      apiBase: `http://127.0.0.1:1/${SECRET}`,
      fetch: (async () => {
        throw withSecret("ECONNREFUSED");
      }) as never,
    });
    const c = vaultCtx({
      clientId: "cid_1234567890",
      clientSecret: "csecret",
      refreshToken: "r",
      accessToken: "a",
      expiresAt: String(Date.now() + 3_600_000),
    });
    expectCause(await rfetch(c, "/api/v1/me").catch((e) => e), "ECONNREFUSED");
  });
});
