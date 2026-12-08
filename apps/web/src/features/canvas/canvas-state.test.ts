import type { CanvasEdgeRow, CanvasNodeRow, CanvasSnapshot } from "@zetta/core/canvas";
import { describe, expect, test } from "bun:test";
import {
  applyChange,
  applyRemote,
  EMPTY_BOARD,
  fromSnapshot,
  isSaved,
  localChange,
  replay,
  type BoardState,
} from "./canvas-state";

const node = (id: string, over: Partial<CanvasNodeRow> = {}): CanvasNodeRow => ({
  id,
  kind: "note",
  refId: null,
  x: 0,
  y: 0,
  w: 100,
  h: 80,
  z: 0,
  parentId: null,
  data: {},
  rev: 1,
  ...over,
});
const edge = (id: string, source: string, target: string): CanvasEdgeRow => ({
  id,
  source,
  sourceHandle: null,
  target,
  targetHandle: null,
  kind: "link",
  data: {},
});
const board = (nodes: CanvasNodeRow[], edges: CanvasEdgeRow[] = [], seq = 0): BoardState => ({
  seq,
  nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  edges: Object.fromEntries(edges.map((e) => [e.id, e])),
});

describe("a board loaded from the server", () => {
  test("holds the rows by id and the revision of the snapshot", () => {
    const snapshot = {
      canvas: { seq: 7 },
      nodes: [node("a"), node("b")],
      edges: [edge("e", "a", "b")],
    } as unknown as CanvasSnapshot;
    const state = fromSnapshot(snapshot);
    expect(state.seq).toBe(7);
    expect(Object.keys(state.nodes)).toEqual(["a", "b"]);
    expect(state.edges.e!.source).toBe("a");
  });
});

describe("changes the server saved", () => {
  test("the next one is applied and moves the revision on", () => {
    const { state, gap } = applyRemote(board([], [], 4), 5, {
      op: "node.put",
      node: node("a", { x: 9 }),
    });
    expect(gap).toBe(false);
    expect(state.seq).toBe(5);
    expect(state.nodes.a!.x).toBe(9);
  });

  test("one already seen (an echo of the person's own change) is dropped", () => {
    const before = board([node("a")], [], 5);
    const { state, gap } = applyRemote(before, 5, { op: "node.put", node: node("a", { x: 1 }) });
    expect(gap).toBe(false);
    expect(state).toBe(before);
  });

  test("a change that skips one means a missed change: nothing is applied and the caller loads again", () => {
    const before = board([], [], 5);
    const { state, gap } = applyRemote(before, 7, { op: "node.put", node: node("a") });
    expect(gap).toBe(true);
    expect(state).toBe(before);
  });

  test("a move keeps the node and takes the new place and revision", () => {
    const next = applyChange(board([node("a")]), {
      op: "node.move",
      moves: [
        { id: "a", x: 5, y: 6, rev: 3 },
        { id: "gone", x: 1, y: 1, rev: 1 },
      ],
    });
    expect(next.nodes.a).toMatchObject({ x: 5, y: 6, rev: 3, w: 100 });
    expect(next.nodes.gone).toBeUndefined();
  });

  test("removing a node takes its wires, and frees what sat in a removed frame", () => {
    const start = board(
      [node("frame", { kind: "frame" }), node("a", { parentId: "frame" }), node("b")],
      [edge("e1", "a", "b"), edge("e2", "b", "frame")],
    );
    const next = applyChange(start, { op: "node.remove", ids: ["frame"], edgeIds: ["e2"] });
    expect(Object.keys(next.nodes).sort()).toEqual(["a", "b"]);
    expect(next.nodes.a!.parentId).toBeNull();
    expect(Object.keys(next.edges)).toEqual(["e1"]);
    // A wire the server did not list still goes when its node does.
    const stray = applyChange(start, { op: "node.remove", ids: ["b"], edgeIds: [] });
    expect(Object.keys(stray.edges)).toEqual([]);
  });

  test("wires are put and removed", () => {
    const put = applyChange(board([node("a"), node("b")]), {
      op: "edge.put",
      edge: edge("e", "a", "b"),
    });
    expect(Object.keys(put.edges)).toEqual(["e"]);
    expect(Object.keys(applyChange(put, { op: "edge.remove", ids: ["e"] }).edges)).toEqual([]);
  });
});

describe("what the person sees before the server answers", () => {
  test("a put keeps the data it does not mention, and the revision it is based on", () => {
    const state = board([node("a", { data: { text: "kept" }, rev: 4 })]);
    const change = localChange(state, {
      type: "node.put",
      node: { id: "a", kind: "note", refId: null, x: 3, y: 3, w: 1, h: 1, z: 0, parentId: null },
    });
    expect(change).toMatchObject({
      op: "node.put",
      node: { x: 3, data: { text: "kept" }, rev: 4 },
    });
  });

  test("a wire means what the two ends are, as the server decides it", () => {
    const state = board([node("n"), node("c", { kind: "chat", refId: "x" })]);
    const change = localChange(state, {
      type: "edge.put",
      edge: {
        id: "e",
        source: "n",
        sourceHandle: null,
        target: "c",
        targetHandle: null,
        kind: "link",
      },
    });
    expect(change).toMatchObject({ op: "edge.put", edge: { kind: "reference" } });
  });

  test("a removed node lists the wires that go with it", () => {
    const state = board([node("a"), node("b")], [edge("e", "a", "b")]);
    expect(localChange(state, { type: "node.remove", ids: ["a"] })).toEqual({
      op: "node.remove",
      ids: ["a"],
      edgeIds: ["e"],
    });
  });

  test("a cursor, a selection and who is typing change nothing on the board", () => {
    expect(localChange(EMPTY_BOARD, { type: "cursor", x: 1, y: 1 })).toBeNull();
    expect(localChange(EMPTY_BOARD, { type: "select", ids: [] })).toBeNull();
    expect(localChange(EMPTY_BOARD, { type: "editing", nodeId: null })).toBeNull();
  });

  test("only what the server saves waits for a connection: a drag does not, a drop does", () => {
    expect(isSaved({ type: "node.move", moves: [{ id: "a", x: 1, y: 1 }], final: false })).toBe(
      false,
    );
    expect(isSaved({ type: "node.move", moves: [{ id: "a", x: 1, y: 1 }], final: true })).toBe(
      true,
    );
    expect(isSaved({ type: "cursor", x: 1, y: 1 })).toBe(false);
    expect(isSaved({ type: "edge.remove", ids: ["e"] })).toBe(true);
  });

  test("changes made while offline are put back on a board loaded again, in order", () => {
    const loaded = board([node("a")], [], 9);
    const next = replay(loaded, [
      {
        type: "node.put",
        node: { id: "b", kind: "note", refId: null, x: 1, y: 1, w: 1, h: 1, z: 0, parentId: null },
      },
      { type: "node.move", moves: [{ id: "a", x: 40, y: 40 }], final: true },
      { type: "node.remove", ids: ["b"] },
    ]);
    expect(next.nodes.a).toMatchObject({ x: 40, y: 40 });
    expect(next.nodes.b).toBeUndefined();
    expect(next.seq).toBe(9);
  });
});
