import { describe, expect, test } from "bun:test";
import { parseTools } from "./tools";

const ID = "0190aaaa-0000-7000-8000-000000000001";
const OTHER = "0190aaaa-0000-7000-8000-000000000002";
const block = (json: unknown) => `Done.\n\`\`\`zetta:review\n${JSON.stringify(json)}\n\`\`\``;

describe("zetta:review", () => {
  test("each action parses with its own fields", () => {
    const created = parseTools(block({ action: "create", artifactId: ID, title: "Reel" }));
    expect(created.calls).toEqual([
      { kind: "review", args: { action: "create", artifactId: ID, title: "Reel" } },
    ]);
    expect(parseTools(block({ action: "notes", reviewId: ID })).calls[0]).toEqual({
      kind: "review",
      args: { action: "notes", reviewId: ID },
    });
    expect(
      parseTools(block({ action: "resolve", reviewId: ID, noteId: OTHER })).calls,
    ).toHaveLength(1);
    expect(
      parseTools(
        block({ action: "version", reviewId: ID, artifactId: OTHER, changeNote: "New track" }),
      ).calls[0],
    ).toEqual({
      kind: "review",
      args: { action: "version", reviewId: ID, artifactId: OTHER, changeNote: "New track" },
    });
  });

  test("the block is removed from the reply text", () => {
    expect(parseTools(block({ action: "notes", reviewId: ID })).text).toBe("Done.");
  });

  test("a bad id, a missing field or an extra field is rejected, never run", () => {
    for (const bad of [
      { action: "notes", reviewId: "not-a-uuid" },
      { action: "resolve", reviewId: ID },
      { action: "version", reviewId: ID },
      { action: "notes", reviewId: ID, extra: true },
      { action: "delete", reviewId: ID },
    ]) {
      const parsed = parseTools(block(bad));
      expect(parsed.calls).toEqual([]);
      expect(parsed.rejected).toHaveLength(1);
      expect(parsed.rejected[0]!.kind).toBe("review");
    }
  });
});
