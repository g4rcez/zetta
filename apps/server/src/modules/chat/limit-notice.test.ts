import { describe, expect, test } from "bun:test";
import { failureCodeOf, limitOf } from "./harness";
import { limitFromEvent, parseLimitNotice } from "./limit-notice";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const IN_3H = Math.floor((NOW + 3 * 3600_000) / 1000);

describe("parseLimitNotice", () => {
  test("Claude's line with the reset as Unix seconds", () => {
    expect(parseLimitNotice(`Claude AI usage limit reached|${IN_3H}`, NOW)).toEqual({
      resetsAt: new Date(IN_3H * 1000).toISOString(),
    });
  });

  test("a window named in the sentence", () => {
    expect(parseLimitNotice("You have hit your 5-hour limit. Usage limit reached.", NOW)).toEqual({
      window: "five_hour",
    });
    expect(parseLimitNotice("Weekly usage limit reached for Opus", NOW)).toEqual({
      window: "weekly_opus",
    });
  });

  test("a date written out with its year", () => {
    const got = parseLimitNotice(
      "You've hit your usage limit. Try again at Dec 16th, 2026 3:10 PM.",
      NOW,
    );
    expect(got?.resetsAt).toBeString();
    expect(Date.parse(got!.resetsAt!)).toBeGreaterThan(NOW);
  });

  test("a time of day alone, a reset far away or already long gone are not read", () => {
    expect(parseLimitNotice("You've hit your limit · resets 3pm", NOW)).toEqual({});
    expect(parseLimitNotice(`usage limit reached|${IN_3H + 90 * 86400}`, NOW)).toEqual({});
    expect(parseLimitNotice(`usage limit reached|${IN_3H - 86400}`, NOW)).toEqual({});
  });

  test("a text that is not about a limit is nothing", () => {
    expect(parseLimitNotice("Error: ECONNRESET", NOW)).toBeNull();
    expect(parseLimitNotice("not logged in, please run /login", NOW)).toBeNull();
  });

  test("an enormous text is cut before it is read", () => {
    const big = `${"x".repeat(200_000)} usage limit reached|${IN_3H}`;
    expect(parseLimitNotice(big, NOW)).toBeNull();
  });
});

describe("limitFromEvent", () => {
  test("a rejected request names its window and reset", () => {
    expect(
      limitFromEvent(
        {
          type: "rate_limit_event",
          rate_limit_info: { status: "rejected", rateLimitType: "seven_day", resetsAt: IN_3H },
        },
        NOW,
      ),
    ).toEqual({ window: "weekly", resetsAt: new Date(IN_3H * 1000).toISOString() });
  });

  test("an allowed request, an empty event and other shapes are nothing", () => {
    expect(
      limitFromEvent({ rate_limit_info: { status: "allowed", resetsAt: IN_3H } }, NOW),
    ).toBeNull();
    expect(limitFromEvent({ rate_limit_info: {} }, NOW)).toBeNull();
    expect(limitFromEvent(null, NOW)).toBeNull();
    expect(
      limitFromEvent({ rate_limit_info: { status: "rejected", rateLimitType: "overage" } }, NOW),
    ).toEqual({});
  });
});

describe("failureCodeOf", () => {
  test("a limit message that also says sign in is a limit, not a sign-in failure", () => {
    expect(failureCodeOf("Usage limit reached. Sign in with another account or wait.")).toBe(
      "quota",
    );
  });

  test("the older rules still hold", () => {
    expect(failureCodeOf("monthly quota exceeded")).toBe("quota");
    expect(failureCodeOf("please run /login")).toBe("auth_required");
    expect(failureCodeOf("something broke")).toBe("failed");
  });

  test("a refused request seen in the event stream is a limit whatever the text says", () => {
    expect(failureCodeOf("", { window: "five_hour" })).toBe("quota");
  });

  test("limitOf prefers the engine's own event over the sentence", () => {
    expect(limitOf("usage limit reached 5-hour", { window: "weekly" })).toEqual({
      window: "weekly",
    });
    expect(limitOf("boom")).toBeUndefined();
  });
});
