import type { CanvasClientMessage, CanvasEdgeRow, CanvasNodeRow } from "@zetta/core/canvas";
import { describe, expect, test } from "bun:test";
import { createHistory, HISTORY_LIMIT, inverseOf, putOf } from "./canvas-history";
import { applyChange, localChange, type BoardState } from "./canvas-state";

const node = (id: string, over: Partial<CanvasNodeRow> = {}): CanvasNodeRow => ({
  id,
  kind: "note",
  refId: null,
  x: 0,
  y: 0,
  w: 10,
  h: 10,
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
const board = (nodes: CanvasNodeRow[], edges: CanvasEdgeRow[] = []): BoardState => ({
  seq: 0,
  nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  edges: Object.fromEntries(edges.map((e) => [e.id, e])),
});
/** What the board is after the messages, the way the screen shows it. */
const run = (state: BoardState, msgs: readonly CanvasClientMessage[]) =>
  msgs.reduce((s, m) => {
    const c = localChange(s, m);
    return c ? applyChange(s, c) : s;
  }, state);
const shape = (s: BoardState) => ({
  nodes: Object.values(s.nodes)
    .map((n) => ({ id: n.id, x: n.x, y: n.y, parentId: n.parentId, data: n.data }))
    .sort((a, b) => a.id.localeCompare(b.id)),
  edges: Object.keys(s.edges).sort(),
});

describe("the message that undoes another", () => {
  test("a put of a new node is undone by removing it; a put over an old one by putting the old one back", () => {
    const start = board([node("a", { x: 1, data: { text: "old" } })]);
    expect(inverseOf(start, putOf(node("new")))).toEqual([{ type: "node.remove", ids: ["new"] }]);
    expect(inverseOf(start, { ...putOf(node("a", { x: 9 })) })).toEqual([putOf(start.nodes.a!)]);
  });

  test("a move is undone by moving back; one for a node that is gone is not undone", () => {
    const start = board([node("a", { x: 1, y: 2 })]);
    expect(
      inverseOf(start, {
        type: "node.move",
        moves: [
          { id: "a", x: 50, y: 60 },
          { id: "gone", x: 1, y: 1 },
        ],
        final: true,
      }),
    ).toEqual([{ type: "node.move", moves: [{ id: "a", x: 1, y: 2 }], final: true }]);
    expect(
      inverseOf(start, { type: "node.move", moves: [{ id: "gone", x: 1, y: 1 }], final: true }),
    ).toEqual([]);
  });

  test("removing a node is undone by putting it back and then its wires", () => {
    const start = board([node("a"), node("b")], [edge("e", "a", "b")]);
    const back = inverseOf(start, { type: "node.remove", ids: ["a"] });
    expect(back.map((m) => m.type)).toEqual(["node.put", "edge.put"]);
    expect(shape(run(run(start, [{ type: "node.remove", ids: ["a"] }]), back))).toEqual(
      shape(start),
    );
  });

  test("a wire is undone by removing it, and a removed wire by putting it back", () => {
    const start = board([node("a"), node("b")], [edge("e", "a", "b")]);
    expect(inverseOf(start, { type: "edge.put", edge: edge("n", "a", "b") })).toEqual([
      { type: "edge.remove", ids: ["n"] },
    ]);
    expect(inverseOf(start, { type: "edge.remove", ids: ["e", "gone"] })).toEqual([
      { type: "edge.put", edge: edge("e", "a", "b") },
    ]);
  });

  test("a cursor or a selection has nothing to undo", () => {
    expect(inverseOf(board([]), { type: "cursor", x: 1, y: 1 })).toEqual([]);
  });
});

describe("the person's undo and redo", () => {
  test("undoing an action restores the board, and redoing it does it again", () => {
    const history = createHistory();
    const start = board([node("a", { x: 1 })]);
    const action: CanvasClientMessage[] = [
      { type: "node.move", moves: [{ id: "a", x: 100, y: 100 }], final: true },
    ];
    history.record(start, action);
    const moved = run(start, action);
    expect(history.canUndo()).toBe(true);
    const undone = run(moved, history.undo(moved));
    expect(shape(undone)).toEqual(shape(start));
    expect(history.canRedo()).toBe(true);
    expect(shape(run(undone, history.redo(undone)))).toEqual(shape(moved));
  });

  test("several messages of one action are undone together, in reverse", () => {
    const history = createHistory();
    const start = board([node("a")]);
    const action: CanvasClientMessage[] = [
      putOf(node("b")),
      { type: "edge.put", edge: edge("e", "a", "b") },
    ];
    history.record(start, action);
    const done = run(start, action);
    expect(shape(done).edges).toEqual(["e"]);
    expect(shape(run(done, history.undo(done)))).toEqual(shape(start));
  });

  test("undoing the removal of a frame puts its members back in it", () => {
    const history = createHistory();
    const start = board([
      node("frame", { kind: "frame" }),
      node("a", { parentId: "frame" }),
      node("b", { parentId: "frame" }),
    ]);
    const action: CanvasClientMessage[] = [{ type: "node.remove", ids: ["frame"] }];
    history.record(start, action);
    const removed = run(start, action);
    // Removing the frame frees what sat in it, in place.
    expect(removed.nodes.a?.parentId).toBeNull();
    expect(shape(run(removed, history.undo(removed)))).toEqual(shape(start));
  });

  test("a new action ends what could be redone", () => {
    const history = createHistory();
    const start = board([node("a")]);
    history.record(start, [putOf(node("b"))]);
    const one = run(start, [putOf(node("b"))]);
    history.undo(one);
    expect(history.canRedo()).toBe(true);
    history.record(start, [putOf(node("c"))]);
    expect(history.canRedo()).toBe(false);
  });

  test("with nothing to undo or redo it sends nothing, and it keeps only so many steps", () => {
    const history = createHistory();
    expect(history.undo(board([]))).toEqual([]);
    expect(history.redo(board([]))).toEqual([]);
    for (let i = 0; i < HISTORY_LIMIT + 20; i++) history.record(board([]), [putOf(node(`n${i}`))]);
    let steps = 0;
    while (history.undo(board([])).length) steps++;
    expect(steps).toBe(HISTORY_LIMIT);
  });

  test("an action that cannot be undone is not recorded", () => {
    const history = createHistory();
    history.record(board([]), [{ type: "cursor", x: 1, y: 1 }]);
    expect(history.canUndo()).toBe(false);
  });
});
