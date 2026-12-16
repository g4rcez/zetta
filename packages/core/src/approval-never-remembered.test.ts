import { describe, expect, test } from "bun:test";
import { NEVER_REMEMBERED, NEVER_REMEMBERED_TOOLS } from "./approval-never-remembered";

describe("never remembered approval cards", () => {
  test("the Chief tools are exactly the nine that need a decision each time", () => {
    for (const tool of [
      "engine",
      "phone",
      "setting",
      "org",
      "team:people",
      "workflow_gate",
      "mailbox",
      "account_use",
      "workspace_rule",
    ])
      expect(NEVER_REMEMBERED_TOOLS.has(tool)).toBe(true);
    expect(NEVER_REMEMBERED_TOOLS.size).toBe(9);
  });

  test("the card kinds are the six that are about one specific thing", () => {
    expect([...NEVER_REMEMBERED].sort()).toEqual(
      [
        "bot_permission",
        "create_vm",
        "discussion_brief",
        "install_skills",
        "publish_app",
        "tool_resume",
      ].sort(),
    );
  });
});
