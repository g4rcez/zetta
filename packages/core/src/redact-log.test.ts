import { describe, expect, test } from "bun:test";
import { redactLogLine } from "./redact-log";

describe("redactLogLine", () => {
  test.each([
    ["Authorization: Bearer abc.def-123_xyz", "Authorization: Bearer ***"],
    [
      "curl -H 'Authorization: Bearer fake-token-0000' http://x",
      "curl -H 'Authorization: Bearer ***' http://x",
    ],
    ["using sk-test-0000000000000000 for the model", "using sk-*** for the model"],
    ["token ghp_000000000000000000000000000000000000 leaked", "token ghp_*** leaked"],
    ["github_pat_0000000000_fakefakefake end", "github_pat_*** end"],
    ["slack xoxb-0000000000-fake-value here", "slack xox-*** here"],
    ["aws AKIA0000000000000000 here", "aws AKIA*** here"],
    [
      "DATABASE_URL=postgres://zetta:hunter2@db.example.invalid:5432/zetta",
      "DATABASE_URL=postgres://zetta:***@db.example.invalid:5432/zetta",
    ],
    ["connect postgresql://u:p4ss@h/db now", "connect postgresql://u:***@h/db now"],
    ["ZETTA_LAUNCHER_TOKEN=abcdef0123456789", "ZETTA_LAUNCHER_TOKEN=***"],
    ['export API_KEY="two words" next', "export API_KEY=*** next"],
    [
      "db_password=fake and BETTER_AUTH_SECRET='a b' done",
      "db_password=*** and BETTER_AUTH_SECRET=*** done",
    ],
  ])("%s", (line, expected) => {
    expect(redactLogLine(line)).toBe(expected);
  });

  test("a plain line is unchanged", () => {
    for (const line of [
      "== Switch to the new release  [deploy@203.0.113.7]",
      "Updated (aaaaaaaaaaaa -> bbbbbbbbbbbb)",
      'error: The step "build" failed with status 1.',
      "NODE_ENV=production",
      "see https://github.com/g4rcez/zetta.git",
      "",
    ])
      expect(redactLogLine(line)).toBe(line);
  });

  test("running it twice gives the same line", () => {
    const once = redactLogLine("TOKEN=abc Bearer xyz sk-test-0000000000000000");
    expect(redactLogLine(once)).toBe(once);
  });
});
