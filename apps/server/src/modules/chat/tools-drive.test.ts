import { describe, expect, test } from "bun:test";
import { sharedVerdict } from "./shared-bot-policy";
import { parseTools } from "./tools";

const ID = "0190aaaa-0000-7000-8000-000000000001";
const block = (json: unknown) => `Done.\n\`\`\`zetta:drive\n${JSON.stringify(json)}\n\`\`\``;

describe("zetta:drive", () => {
  test("each action parses with its own fields", () => {
    for (const ok of [
      { action: "list" },
      { action: "list", parent: ID, q: "plan" },
      { action: "read", id: ID, max: 500 },
      { action: "write", parent: ID, name: "notes.md", content: "# hi" },
      { action: "mkdir", name: "Reports" },
      { action: "move", id: ID },
      { action: "move", id: ID, parent: ID },
      { action: "rename", id: ID, name: "new.md" },
    ])
      expect(parseTools(block(ok)).calls).toEqual([{ kind: "drive", args: ok }] as never);
  });

  test("a bad id, a missing or extra field, or a text over the limit is rejected and never run", () => {
    for (const bad of [
      { action: "read", id: "not-a-uuid" },
      { action: "read", id: ID, max: 10 },
      { action: "write", name: "x.md" },
      { action: "write", name: "x.md", content: "x".repeat(200_001) },
      { action: "mkdir", name: "" },
      { action: "move", parent: ID },
      { action: "rename", id: ID },
      { action: "list", extra: true },
      { action: "delete", id: ID },
    ]) {
      const parsed = parseTools(block(bad));
      expect(parsed.calls).toEqual([]);
      expect(parsed.rejected).toHaveLength(1);
      expect(parsed.rejected[0]!.kind).toBe("drive");
    }
  });

  test("the block is removed from the reply text", () => {
    expect(parseTools(block({ action: "list" })).text).toBe("Done.");
  });

  test("next to someone else's bot, listing and reading are allowed and every change waits", () => {
    for (const who of ["bot", "nearby"] as const) {
      for (const action of ["list", "read"])
        expect(sharedVerdict({ kind: "drive", args: { action } }, who)).toBe("allow");
      for (const action of ["write", "mkdir", "move", "rename"])
        expect(sharedVerdict({ kind: "drive", args: { action } }, who)).toBe("hold");
    }
  });
});
