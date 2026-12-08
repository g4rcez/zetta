import type { CanvasNodeKind, CanvasNodeRow } from "@zetta/core/canvas";
import { CANVAS_LIMITS, CANVAS_NODE_KINDS } from "@zetta/core/canvas";
import { describe, expect, test } from "bun:test";
import {
  canConnect,
  referencesInto,
  sourceLabel,
  DEFAULT_SIZE,
  frameAt,
  hasRoom,
  newNodeRow,
  spotFor,
  toFlowEdges,
  toFlowNode,
  toFlowNodes,
  clearSpot,
} from "./canvas-graph";

const row = (id: string, over: Partial<CanvasNodeRow> = {}): CanvasNodeRow => ({
  id,
  kind: "note",
  refId: null,
  x: 10,
  y: 20,
  w: 100,
  h: 60,
  z: 0,
  parentId: null,
  data: {},
  rev: 1,
  ...over,
});

describe("new nodes", () => {
  test("every kind has a size to start with", () => {
    for (const kind of CANVAS_NODE_KINDS) {
      expect(DEFAULT_SIZE[kind].w).toBeGreaterThan(0);
      expect(DEFAULT_SIZE[kind].h).toBeGreaterThan(0);
    }
  });

  test("a new node has a UUID v7, the size of its kind, and a frame sits behind the rest", () => {
    const note = newNodeRow("note", { x: 5, y: 6 });
    const frame = newNodeRow("frame", { x: 0, y: 0 });
    expect(note.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
    expect(note).toMatchObject({
      x: 5,
      y: 6,
      w: DEFAULT_SIZE.note.w,
      h: DEFAULT_SIZE.note.h,
      rev: 1,
      parentId: null,
    });
    expect(frame.z).toBeLessThan(note.z);
  });

  test("a position outside the board is brought back", () => {
    expect(newNodeRow("note", { x: 1e12, y: -1e12 })).toMatchObject({
      x: CANVAS_LIMITS.coordinate,
      y: -CANVAS_LIMITS.coordinate,
    });
  });

  test("a node dropped where another sits is moved aside, so they do not hide each other", () => {
    const first = spotFor("note", { x: 500, y: 500 }, []);
    const second = spotFor("note", { x: 500, y: 500 }, [first]);
    expect(second).not.toEqual(first);
    expect(second.x - first.x).toBeGreaterThanOrEqual(24);
  });

  test("the board has room until it holds its limit", () => {
    expect(hasRoom(CANVAS_LIMITS.nodes - 1)).toBe(true);
    expect(hasRoom(CANVAS_LIMITS.nodes)).toBe(false);
  });
});

describe("which wires may be drawn", () => {
  test("anything but a frame can be wired to anything", () => {
    const kinds: CanvasNodeKind[] = ["chat", "bot", "image", "note", "memory", "artifact"];
    for (const a of kinds) for (const b of kinds) expect(canConnect(a, b)).toBe(true);
    expect(canConnect("frame", "chat")).toBe(false);
    expect(canConnect("note", "frame")).toBe(false);
  });
});

describe("rows as React Flow shows them", () => {
  test("a row becomes a node of its kind at its place and size", () => {
    const node = toFlowNode(row("a", { kind: "image", w: 300, h: 200 }));
    expect(node).toMatchObject({
      id: "a",
      type: "image",
      position: { x: 10, y: 20 },
      width: 300,
      height: 200,
    });
    expect(node.data.row.id).toBe("a");
  });

  test("a frame is dragged by its title only, and its body lets the mouse through to what is in it", () => {
    const frame = toFlowNode(row("f", { kind: "frame" }));
    expect(frame.dragHandle).toBe(".canvas-frame-handle");
    expect(frame.style).toMatchObject({ pointerEvents: "none" });
    const note = toFlowNode(row("n"));
    expect(note.dragHandle).toBeUndefined();
    expect(note.style).toBeUndefined();
  });

  test("what the screen alone knows survives a change from the server", () => {
    const shown = { ...toFlowNode(row("a")), selected: true, measured: { width: 100, height: 60 } };
    const next = toFlowNodes([row("a", { x: 99 })], [shown]);
    expect(next[0]).toMatchObject({
      selected: true,
      measured: { width: 100, height: 60 },
      position: { x: 99, y: 20 },
    });
  });

  test("a node the person is dragging keeps the place they give it, whatever somebody else sends", () => {
    const shown = { ...toFlowNode(row("a")), position: { x: 300, y: 300 } };
    const next = toFlowNodes([row("a", { x: 1, y: 1 })], [shown], new Set(["a"]));
    expect(next[0]!.position).toEqual({ x: 300, y: 300 });
    expect(next[0]!.data.row.x).toBe(1);
  });

  test("a reference wire moves; a plain line does not", () => {
    const [ref, link] = toFlowEdges([
      {
        id: "r",
        source: "a",
        sourceHandle: null,
        target: "c",
        targetHandle: null,
        kind: "reference",
        data: {},
      },
      {
        id: "l",
        source: "a",
        sourceHandle: null,
        target: "b",
        targetHandle: null,
        kind: "link",
        data: {},
      },
    ]);
    expect(ref).toMatchObject({ animated: true, data: { kind: "reference" } });
    expect(link).toMatchObject({ animated: false, data: { kind: "link" } });
  });
});

describe("which frame a node is in", () => {
  const outer = row("outer", { kind: "frame", x: 0, y: 0, w: 1000, h: 1000 });
  const inner = row("inner", { kind: "frame", x: 100, y: 100, w: 300, h: 300 });

  test("the one its centre is inside; the smallest when frames overlap; none outside", () => {
    expect(frameAt(row("n", { x: 150, y: 150, w: 40, h: 40 }), [outer, inner])).toBe("inner");
    expect(frameAt(row("n", { x: 600, y: 600, w: 40, h: 40 }), [outer, inner])).toBe("outer");
    expect(frameAt(row("n", { x: 5000, y: 5000, w: 40, h: 40 }), [outer, inner])).toBeNull();
  });

  test("a frame is never in itself", () => {
    expect(frameAt(outer, [outer])).toBeNull();
  });
});

describe("what is wired into a chat", () => {
  const nodes = {
    pic: row("pic", { kind: "image", data: { name: "mock.png" } }),
    memo: row("memo", { kind: "note", data: { text: "  First line of the brief\nsecond" } }),
    long: row("long", { kind: "note", data: { text: "x".repeat(60) } }),
    blank: row("blank", { kind: "note", data: { text: "   " } }),
    chat: row("chat", { kind: "chat", refId: "c" }),
    other: row("other", { kind: "chat", refId: "d" }),
  };
  const edge = (
    id: string,
    source: string,
    target: string,
    kind: "reference" | "link" = "reference",
  ) => ({
    id,
    source,
    sourceHandle: null,
    target,
    targetHandle: null,
    kind,
    data: {},
  });
  const board = {
    nodes,
    edges: {
      e1: edge("e1", "pic", "chat"),
      e2: edge("e2", "memo", "chat"),
      e3: edge("e3", "long", "other"),
      e4: edge("e4", "blank", "chat", "link"),
    },
  };

  test("the reference wires into that chat, oldest first, named as the chat node shows them", () => {
    const wired = referencesInto(board, "chat");
    expect(wired.map((w) => w.node.id)).toEqual(["pic", "memo"]);
    expect(wired.map((w) => w.label)).toEqual(["mock.png", "First line of the brief"]);
  });

  test("a plain line carries nothing, and what is wired into another chat is not this one's", () => {
    expect(referencesInto(board, "chat").some((w) => w.node.id === "blank")).toBe(false);
    expect(referencesInto(board, "other").map((w) => w.node.id)).toEqual(["long"]);
  });

  test("a long first line is cut, and a note with no text is named by its kind", () => {
    expect(sourceLabel(nodes.long, "Note")).toBe(`${"x".repeat(27)}…`);
    expect(sourceLabel(nodes.blank, "Note")).toBe("Note");
  });
});

describe("a free place for a new node", () => {
  const box = (x: number, y: number, w: number, h: number, kind: CanvasNodeRow["kind"] = "note") =>
    ({ x, y, w, h, kind }) as CanvasNodeRow;
  const size = { w: 340, h: 220 };

  test("an empty place is kept, and a frame under it is not in the way", () => {
    expect(clearSpot([], { x: 100, y: 50 }, size)).toEqual({ x: 100, y: 50 });
    expect(clearSpot([box(0, 0, 2000, 2000, "frame")], { x: 100, y: 50 }, size)).toEqual({
      x: 100,
      y: 50,
    });
  });

  test("a node in the way sends it below that node, and below the next one if that is taken too", () => {
    expect(clearSpot([box(80, 0, 400, 540)], { x: 100, y: 50 }, size)).toEqual({ x: 100, y: 572 });
    const stacked = [box(80, 0, 400, 540), box(100, 572, 340, 300)];
    expect(clearSpot(stacked, { x: 100, y: 50 }, size)).toEqual({ x: 100, y: 904 });
    // Beside it, not under it, nothing changes.
    expect(clearSpot([box(600, 0, 400, 540)], { x: 100, y: 50 }, size)).toEqual({ x: 100, y: 50 });
  });
});
