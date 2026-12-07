import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";

import {
  chatgptSignIn,
  createAccountLimits,
  isoOf,
  type LimitTarget,
  parseClaudeHeaders,
  parseClaudeUsage,
  parseCodexUsage,
  parseCopilotUsage,
  readLimits,
} from "./limits";

// The bodies below have the shape each vendor sent on 2026-12-06, with the numbers made up and no secret in them.
const NOW = Date.parse("2030-01-01T00:00:00.000Z");
const target = (over: Partial<LimitTarget> = {}): LimitTarget => ({
  id: "0192f3a0-0000-7000-8000-0000000000aa",
  engine: "claude-code",
  kind: "token",
  provider: null,
  state: "active",
  folder: "/nowhere",
  secret: async () => "sk-ant-oat01-fake-token-for-test-only",
  ...over,
});
type Seen = { url: string; headers: Record<string, string>; body?: string };
const fakeFetch = (answer: (seen: Seen) => Response | undefined) => {
  const seen: Seen[] = [];
  const fetcher = async (url: string, init?: RequestInit) => {
    const one = {
      url,
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    seen.push(one);
    const res = answer(one);
    if (!res) throw new Error("offline");
    return res;
  };
  return { fetcher, seen };
};

describe("Claude", () => {
  test("oauth/usage: percentages and reset times, a window the plan lacks left out", () => {
    expect(
      parseClaudeUsage({
        five_hour: { utilization: 37.5, resets_at: "2030-01-01T03:00:00.000Z" },
        seven_day: { utilization: 12, resets_at: "2030-01-05T00:00:00+00:00" },
        seven_day_opus: null,
        seven_day_sonnet: { utilization: 140, resets_at: null },
      }),
    ).toEqual([
      {
        id: "five_hour",
        meter: "metered",
        usedPercent: 37.5,
        resetsAt: "2030-01-01T03:00:00.000Z",
      },
      { id: "weekly", meter: "metered", usedPercent: 12, resetsAt: "2030-01-05T00:00:00.000Z" },
      { id: "weekly_sonnet", meter: "metered", usedPercent: 100, resetsAt: null },
    ]);
    expect(parseClaudeUsage({ five_hour: null, seven_day: null })).toEqual([]);
    expect(parseClaudeUsage("nope")).toEqual([]);
  });

  test("the headers of a message: a fraction and a Unix time per window", () => {
    const headers = new Headers({
      "anthropic-ratelimit-unified-5h-utilization": "0.42",
      "anthropic-ratelimit-unified-5h-reset": "1893466800",
      "anthropic-ratelimit-unified-7d-utilization": "0.31",
      "anthropic-ratelimit-unified-7d-reset": "1893844800",
    });
    expect(parseClaudeHeaders(headers)).toEqual([
      { id: "five_hour", meter: "metered", usedPercent: 42, resetsAt: "2030-01-01T03:00:00.000Z" },
      { id: "weekly", meter: "metered", usedPercent: 31, resetsAt: "2030-01-05T12:00:00.000Z" },
    ]);
    expect(parseClaudeHeaders(new Headers())).toEqual([]);
  });

  test("a token the usage endpoint takes is read from it, and no message is sent", async () => {
    const { fetcher, seen } = fakeFetch(() =>
      Response.json({ five_hour: { utilization: 10, resets_at: "2030-01-01T03:00:00Z" } }),
    );
    const got = await readLimits(target(), fetcher);
    expect(got.state).toBe("ok");
    expect(got.windows?.[0]?.usedPercent).toBe(10);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://api.anthropic.com/api/oauth/usage");
    expect(seen[0]!.headers.authorization).toBe("Bearer sk-ant-oat01-fake-token-for-test-only");
    expect(seen[0]!.headers["anthropic-beta"]).toBe("oauth-2025-04-20");
  });

  test("a token it turns away gets one message of one token, and its headers are read", async () => {
    const { fetcher, seen } = fakeFetch((s) =>
      s.url.endsWith("/oauth/usage")
        ? new Response("{}", { status: 403 })
        : Response.json(
            {},
            {
              headers: {
                "anthropic-ratelimit-unified-5h-utilization": "0.5",
                "anthropic-ratelimit-unified-5h-reset": "1893466800",
              },
            },
          ),
    );
    const got = await readLimits(target(), fetcher);
    expect(got).toEqual({
      state: "ok",
      windows: [
        {
          id: "five_hour",
          meter: "metered",
          usedPercent: 50,
          resetsAt: "2030-01-01T03:00:00.000Z",
        },
      ],
    });
    expect(seen).toHaveLength(2);
    expect(JSON.parse(seen[1]!.body!).max_tokens).toBe(1);
  });

  test("a revoked token is signed out, a vendor with no headers is refused, no network is unreachable", async () => {
    const gone = fakeFetch(() => new Response("{}", { status: 401 }));
    expect((await readLimits(target(), gone.fetcher)).state).toBe("signed_out");
    const bare = fakeFetch((s) =>
      s.url.endsWith("/oauth/usage") ? new Response("{}", { status: 403 }) : Response.json({}),
    );
    expect((await readLimits(target(), bare.fetcher)).state).toBe("refused");
    const offline = fakeFetch(() => undefined);
    expect((await readLimits(target(), offline.fetcher)).state).toBe("unreachable");
  });
});

describe("ChatGPT", () => {
  const body = {
    plan_type: "plus",
    rate_limit: {
      primary_window: {
        used_percent: 21,
        limit_window_seconds: 18000,
        reset_after_seconds: 3600,
        reset_at: 1893459600,
      },
      secondary_window: {
        used_percent: 64,
        limit_window_seconds: 604800,
        reset_after_seconds: 86400,
      },
    },
  };

  test("windows are told by their length, with the reset from the Unix time or the seconds left", () => {
    expect(parseCodexUsage(body, NOW)).toEqual({
      state: "ok",
      plan: "plus",
      windows: [
        {
          id: "five_hour",
          meter: "metered",
          usedPercent: 21,
          resetsAt: "2030-01-01T01:00:00.000Z",
        },
        { id: "weekly", meter: "metered", usedPercent: 64, resetsAt: "2030-01-02T00:00:00.000Z" },
      ],
    });
    // Without the lengths, the first is the short window and the second the weekly one.
    const bare = parseCodexUsage({
      primary_window: { used_percent: 1 },
      secondary_window: { used_percent: 2 },
    });
    expect(bare.windows?.map((w) => w.id)).toEqual(["five_hour", "weekly"]);
    expect(parseCodexUsage({ plan_type: "free" }).state).toBe("refused");
  });

  test("Codex's own file and Pi's both give the token and the account", () => {
    expect(
      chatgptSignIn(
        { tokens: { access_token: "a", account_id: "acc", refresh_token: "r" } },
        "codex",
      ),
    ).toEqual({ token: "a", account: "acc" });
    expect(
      chatgptSignIn({ "openai-codex": { type: "oauth", access: "b", accountId: "acc2" } }, "pi"),
    ).toEqual({ token: "b", account: "acc2" });
    expect(chatgptSignIn({}, "codex")).toEqual({ token: null, account: null });
  });

  const folders: string[] = [];
  afterAll(() => Promise.all(folders.map((f) => rm(f, { recursive: true, force: true }))));
  const folderWith = async (file: object) => {
    const folder = await mkdtemp(join(tmpdir(), "zetta-limits-"));
    folders.push(folder);
    await writeFile(join(folder, "auth.json"), JSON.stringify(file));
    return folder;
  };

  test("a Codex sign-in is read from the account's folder and sent with its account", async () => {
    const folder = await folderWith({ tokens: { access_token: "tok", account_id: "acc" } });
    const { fetcher, seen } = fakeFetch(() => Response.json(body));
    const got = await readLimits(target({ engine: "codex", kind: "login", folder }), fetcher);
    expect(got.state).toBe("ok");
    expect(seen[0]!.url).toBe("https://chatgpt.com/backend-api/wham/usage");
    expect(seen[0]!.headers.authorization).toBe("Bearer tok");
    expect(seen[0]!.headers["chatgpt-account-id"]).toBe("acc");
  });

  test("an old access token is expired, a missing file too, and nothing was asked of the vendor without a token", async () => {
    const folder = await folderWith({ tokens: { access_token: "old" } });
    const refused = fakeFetch(() => new Response("{}", { status: 401 }));
    expect(
      (await readLimits(target({ engine: "codex", kind: "login", folder }), refused.fetcher)).state,
    ).toBe("expired");
    const never = fakeFetch(() => Response.json(body));
    expect(
      (
        await readLimits(
          target({ engine: "codex", kind: "login", folder: "/nowhere" }),
          never.fetcher,
        )
      ).state,
    ).toBe("expired");
    expect(never.seen).toHaveLength(0);
  });

  test("Pi's ChatGPT plan reads the same way", async () => {
    const folder = await folderWith({ "openai-codex": { access: "tok", accountId: "acc" } });
    const { fetcher } = fakeFetch(() => Response.json(body));
    const got = await readLimits(
      target({ engine: "pi", kind: "login", provider: "openai-codex", folder }),
      fetcher,
    );
    expect(got.state).toBe("ok");
  });
});

describe("Copilot", () => {
  test("premium requests: used, total, percent and the reset day", () => {
    expect(
      parseCopilotUsage({
        copilot_plan: "individual_pro",
        quota_reset_date: "2030-02-01",
        quota_snapshots: {
          chat: { unlimited: true },
          premium_interactions: { entitlement: 300, remaining: 120, percent_remaining: 40 },
        },
      }),
    ).toEqual({
      state: "ok",
      plan: "individual_pro",
      windows: [
        {
          id: "monthly_premium",
          meter: "metered",
          usedPercent: 60,
          resetsAt: "2030-02-01T00:00:00.000Z",
          used: 180,
          total: 300,
        },
      ],
    });
  });

  test("an unlimited plan has no percentage, and a body without the quota is refused", () => {
    const unlimited = parseCopilotUsage({
      quota_snapshots: { premium_interactions: { unlimited: true } },
    });
    expect(unlimited.windows).toEqual([
      { id: "monthly_premium", meter: "unlimited", usedPercent: 0, resetsAt: null },
    ]);
    expect(parseCopilotUsage({ copilot_plan: "free" })).toEqual({ state: "refused", plan: "free" });
  });

  test("Pi keeps the GitHub token as `refresh`, and that is the one sent", async () => {
    const folder = await mkdtemp(join(tmpdir(), "zetta-limits-"));
    try {
      await writeFile(
        join(folder, "auth.json"),
        JSON.stringify({ "github-copilot": { access: "tid=short", refresh: "ghu_fake" } }),
      );
      const { fetcher, seen } = fakeFetch(() =>
        Response.json({
          quota_snapshots: { premium_interactions: { entitlement: 10, remaining: 10 } },
        }),
      );
      const got = await readLimits(
        target({ engine: "pi", kind: "login", provider: "github-copilot", folder }),
        fetcher,
      );
      expect(got.windows?.[0]?.usedPercent).toBe(0);
      expect(seen[0]!.url).toBe("https://api.github.com/copilot_internal/user");
      expect(seen[0]!.headers.authorization).toBe("token ghu_fake");
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe("what has no limits to read", () => {
  const never = fakeFetch(() => Response.json({}));
  test("a key is billed per use, a signed-out account is signed out, other sign-ins are unsupported", async () => {
    expect((await readLimits(target({ kind: "api_key" }), never.fetcher)).state).toBe("per_use");
    expect((await readLimits(target({ state: "signed_out" }), never.fetcher)).state).toBe(
      "signed_out",
    );
    expect(
      (
        await readLimits(
          target({ engine: "omp", kind: "login", provider: "anthropic" }),
          never.fetcher,
        )
      ).state,
    ).toBe("unsupported");
    expect(
      (await readLimits(target({ engine: "pi", kind: "login", provider: "xai" }), never.fetcher))
        .state,
    ).toBe("unsupported");
    expect(never.seen).toHaveLength(0);
  });
});

describe("the reader", () => {
  test("a reading is kept for two minutes, `fresh` reads again, a failure is retried sooner", async () => {
    let clock = NOW;
    let calls = 0;
    let up = true;
    const { fetcher } = fakeFetch(() => {
      calls += 1;
      return up ? Response.json({ five_hour: { utilization: calls, resets_at: null } }) : undefined;
    });
    const limits = createAccountLimits({ fetch: fetcher, now: () => clock });
    const t = target();
    expect((await limits.forTargets([t]))[0]!.windows[0]!.usedPercent).toBe(1);
    clock += 60_000;
    expect((await limits.forTargets([t]))[0]!.windows[0]!.usedPercent).toBe(1);
    expect((await limits.forTargets([t], true))[0]!.windows[0]!.usedPercent).toBe(2);
    clock += 121_000;
    up = false;
    expect((await limits.forTargets([t]))[0]!.state).toBe("unreachable");
    const before = calls;
    clock += 5_000;
    await limits.forTargets([t]);
    expect(calls).toBe(before);
    clock += 20_000;
    up = true;
    expect((await limits.forTargets([t]))[0]!.state).toBe("ok");
  });

  test("an answer carries the account and the time, and never a secret", async () => {
    const { fetcher } = fakeFetch(() =>
      Response.json({ five_hour: { utilization: 5, resets_at: null } }),
    );
    const limits = createAccountLimits({ fetch: fetcher, now: () => NOW });
    const [got] = await limits.forTargets([target()]);
    expect(got).toEqual({
      accountId: "0192f3a0-0000-7000-8000-0000000000aa",
      state: "ok",
      windows: [{ id: "five_hour", meter: "metered", usedPercent: 5, resetsAt: null }],
      plan: null,
      checkedAt: "2030-01-01T00:00:00.000Z",
    });
    expect(JSON.stringify(got)).not.toContain("sk-ant");
  });

  test("a secret that cannot be opened reads as signed out, and the same account is read once at a time", async () => {
    const limits = createAccountLimits({ fetch: fakeFetch(() => Response.json({})).fetcher });
    const [got] = await limits.forTargets([
      target({
        secret: async () => {
          throw new Error("revoked");
        },
      }),
    ]);
    expect(got!.state).toBe("signed_out");
    let calls = 0;
    const slow = createAccountLimits({
      fetch: async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return Response.json({ five_hour: { utilization: 1, resets_at: null } });
      },
    });
    await Promise.all([slow.forTargets([target()], true), slow.forTargets([target()], true)]);
    expect(calls).toBe(1);
  });
});

test("a moment is read from an ISO text, seconds or milliseconds, and nothing else", () => {
  expect(isoOf("2030-01-01T00:00:00Z")).toBe("2030-01-01T00:00:00.000Z");
  expect(isoOf(1893456000)).toBe("2030-01-01T00:00:00.000Z");
  expect(isoOf(1893456000000)).toBe("2030-01-01T00:00:00.000Z");
  expect(isoOf("")).toBeNull();
  expect(isoOf("soon")).toBeNull();
  expect(isoOf(null)).toBeNull();
});
