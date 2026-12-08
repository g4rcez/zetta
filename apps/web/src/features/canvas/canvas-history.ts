import type { CanvasClientMessage, CanvasNodeRow } from "@zetta/core/canvas";
import type { BoardState } from "./canvas-state";

/** The message that puts a row back as it is. */
export const putOf = (row: CanvasNodeRow): CanvasClientMessage => ({
  type: "node.put",
  node: {
    id: row.id,
    kind: row.kind,
    refId: row.refId,
    x: row.x,
    y: row.y,
    w: row.w,
    h: row.h,
    z: row.z,
    parentId: row.parentId,
    data: row.data,
  },
});

/**
 * The messages that undo `msg` on `state`, in the order to send them. A pure function of the board before the message: an undo is itself
 * undone (redo) by asking for its inverse on the board it was applied to.
 */
export function inverseOf(state: BoardState, msg: CanvasClientMessage): CanvasClientMessage[] {
  switch (msg.type) {
    case "node.put": {
      const before = state.nodes[msg.node.id];
      return before ? [putOf(before)] : [{ type: "node.remove", ids: [msg.node.id] }];
    }
    case "node.move": {
      const back = msg.moves.flatMap((m) => {
        const before = state.nodes[m.id];
        return before ? [{ id: m.id, x: before.x, y: before.y }] : [];
      });
      return back.length ? [{ type: "node.move", moves: back, final: true }] : [];
    }
    case "node.remove": {
      const gone = new Set(msg.ids);
      const nodes = msg.ids.flatMap((id) => (state.nodes[id] ? [putOf(state.nodes[id]!)] : []));
      // Removing a frame frees what sat in it, so putting the frame back is not enough: its members go back in it, after it exists.
      const members = Object.values(state.nodes)
        .filter((n) => n.parentId && gone.has(n.parentId) && !gone.has(n.id))
        .map(putOf);
      // The nodes first, then their wires: a wire needs both ends.
      const wires = Object.values(state.edges)
        .filter((e) => gone.has(e.source) || gone.has(e.target))
        .map((e): CanvasClientMessage => ({ type: "edge.put", edge: e }));
      return [...nodes, ...members, ...wires];
    }
    case "edge.put": {
      const before = state.edges[msg.edge.id];
      return before
        ? [{ type: "edge.put", edge: before }]
        : [{ type: "edge.remove", ids: [msg.edge.id] }];
    }
    case "edge.remove":
      return msg.ids.flatMap((id) =>
        state.edges[id] ? [{ type: "edge.put" as const, edge: state.edges[id]! }] : [],
      );
    default:
      return [];
  }
}

/** One thing the person did: the messages that undo it. */
export type HistoryEntry = readonly CanvasClientMessage[];
export const HISTORY_LIMIT = 100;

/**
 * The person's own undo and redo. Only what they did: somebody else's change is never undone by them. The stacks are values, so a hook can
 * keep them in a ref and a test can read them.
 */
export function createHistory() {
  let undo: HistoryEntry[] = [];
  let redo: HistoryEntry[] = [];
  return {
    /** Records an action by the inverse of its messages, taken on the board as it was before them. A new action ends the redo line. */
    record(before: BoardState, actions: readonly CanvasClientMessage[]) {
      const inverse = [...actions].reverse().flatMap((m) => inverseOf(before, m));
      if (!inverse.length) return;
      undo = [...undo, inverse].slice(-HISTORY_LIMIT);
      redo = [];
    },
    /** The messages that undo the last action, or none. `now` is the board they are applied to, to be able to redo. */
    undo(now: BoardState): CanvasClientMessage[] {
      const entry = undo.at(-1);
      if (!entry) return [];
      undo = undo.slice(0, -1);
      redo = [...redo, [...entry].reverse().flatMap((m) => inverseOf(now, m))];
      return [...entry];
    },
    redo(now: BoardState): CanvasClientMessage[] {
      const entry = redo.at(-1);
      if (!entry) return [];
      redo = redo.slice(0, -1);
      undo = [...undo, [...entry].reverse().flatMap((m) => inverseOf(now, m))];
      return [...entry];
    },
    canUndo: () => undo.length > 0,
    canRedo: () => redo.length > 0,
    clear() {
      undo = [];
      redo = [];
    },
  };
}
export type History = ReturnType<typeof createHistory>;
