import { describe, expect, test } from "bun:test";
import { CanvasError } from "../canvas/service";
import { runCanvasTool, type CanvasToolbox } from "./canvas-tool";
import { parseTools } from "./tools";

const actor = { userId: "u", isAdmin: false, workspaceId: "w" } as never;
const ID = "0198a3b1-7c2e-7a4f-9d11-3c5b8e2f6a10";
const OTHER = "0198a3b1-7c2e-7a4f-9d11-3c5b8e2f6a11";
const fence = (body: unknown) => `text\n\`\`\`zetta:canvas\n${JSON.stringify(body)}\n\`\`\``;

describe("the zetta:canvas block", () => {
  test("each action parses, and a block with a wrong field or a bad kind is refused with the reason", () => {
    for (const body of [
      { action: "list" },
      { action: "read", id: ID },
      { action: "note", canvasId: ID, text: "A thought" },
      { action: "add", canvasId: ID, kind: "memory", refId: OTHER, title: "Brief" },
      { action: "connect", canvasId: ID, from: ID, to: OTHER },
    ])
      expect(parseTools(fence(body)).calls).toEqual([{ kind: "canvas", args: body }] as never);
    const bad = parseTools(fence({ action: "add", canvasId: ID, kind: "frame", refId: OTHER }));
    expect(bad.calls).toEqual([]);
    expect(bad.rejected[0]).toMatchObject({ kind: "canvas" });
    expect(parseTools(fence({ action: "note", canvasId: "x", text: "y" })).calls).toEqual([]);
    expect(parseTools(fence({ action: "wipe", canvasId: ID })).calls).toEqual([]);
  });
});

describe("what the tool does", () => {
  const calls: string[] = [];
  const box = {
    list: async () => ({ items: [{ id: ID, title: "Launch plan" }], nextCursor: null }),
    snapshot: async () => ({
      canvas: { title: "Launch plan" },
      role: "edit",
      nodes: [
        { id: ID, kind: "note", refId: null, data: { text: "x".repeat(500) } },
        { id: OTHER, kind: "chat", refId: ID, data: { title: "Hero chat" } },
      ],
      edges: [{ id: "e", source: ID, target: OTHER, kind: "reference" }],
    }),
    agent: {
      addNote: async (_a: unknown, canvas: string, text: string) => {
        calls.push(`note ${canvas} ${text}`);
        return { id: "n1" };
      },
      addReference: async (_a: unknown, canvas: string, i: { kind: string; refId: string }) => {
        calls.push(`add ${canvas} ${i.kind} ${i.refId}`);
        return { id: "n2" };
      },
      connect: async (_a: unknown, canvas: string, from: string, to: string) => {
        if (from === to) throw new CanvasError("INVALID", "A node cannot be wired to itself.");
        calls.push(`wire ${canvas} ${from} ${to}`);
        return { id: "w1", kind: "reference" };
      },
    },
  } as unknown as CanvasToolbox;

  test("it lists boards with ids, and reads one with nodes, a cut note text and wires", async () => {
    expect((await runCanvasTool(box, actor, { action: "list" })).result).toBe(
      `${ID} · Launch plan`,
    );
    const read = await runCanvasTool(box, actor, { action: "read", id: ID });
    expect(read.result).toContain("Launch plan (your role: edit)");
    expect(read.result).toContain(`${OTHER} · chat · ${ID} · Hero chat`);
    expect(read.result).toContain(`${ID} -> ${OTHER} (reference)`);
    // A long note is cut, so a board cannot fill the prompt.
    expect(read.result.length).toBeLessThan(700);
  });

  test("it adds, points and wires through the agent, and tells the bot the new ids", async () => {
    expect(
      (await runCanvasTool(box, actor, { action: "note", canvasId: ID, text: "Hi" })).result,
    ).toBe("added note n1");
    expect(
      (await runCanvasTool(box, actor, { action: "add", canvasId: ID, kind: "bot", refId: OTHER }))
        .result,
    ).toBe("added bot n2");
    expect(
      (await runCanvasTool(box, actor, { action: "connect", canvasId: ID, from: ID, to: OTHER }))
        .result,
    ).toBe("wire w1 (reference)");
    expect(calls).toEqual([`note ${ID} Hi`, `add ${ID} bot ${OTHER}`, `wire ${ID} ${ID} ${OTHER}`]);
  });

  test("a refusal from the board (no access, too large, a bad wire) comes back as text for the bot, not as a crash", async () => {
    const r = await runCanvasTool(box, actor, {
      action: "connect",
      canvasId: ID,
      from: ID,
      to: ID,
    });
    expect(r.note).toContain("A node cannot be wired to itself.");
    expect(r.result).toContain("canvas failed");
  });
});
