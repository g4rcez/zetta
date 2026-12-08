import {
  wireKind,
  type CanvasChange,
  type CanvasClientMessage,
  type CanvasEdgeRow,
  type CanvasNodeRow,
  type CanvasSnapshot,
} from "@zetta/core/canvas";

/** The board as the screen holds it: the rows by id, and the revision (`seq`) of the last saved change they include. */
export type BoardState = {
  seq: number;
  nodes: Record<string, CanvasNodeRow>;
  edges: Record<string, CanvasEdgeRow>;
};

export const EMPTY_BOARD: BoardState = { seq: 0, nodes: {}, edges: {} };

const byId = <T extends { id: string }>(rows: readonly T[]) =>
  Object.fromEntries(rows.map((r) => [r.id, r]));

export const fromSnapshot = (snapshot: CanvasSnapshot): BoardState => ({
  seq: snapshot.canvas.seq,
  nodes: byId(snapshot.nodes),
  edges: byId(snapshot.edges),
});

/** Applies one change to the rows. It does not touch `seq`: whether it is next in line is `applyRemote`'s question. */
export function applyChange(state: BoardState, change: CanvasChange): BoardState {
  switch (change.op) {
    case "node.put":
      return { ...state, nodes: { ...state.nodes, [change.node.id]: change.node } };
    case "node.move": {
      const nodes = { ...state.nodes };
      for (const m of change.moves) {
        const node = nodes[m.id];
        if (node) nodes[m.id] = { ...node, x: m.x, y: m.y, rev: m.rev };
      }
      return { ...state, nodes };
    }
    case "node.remove": {
      const gone = new Set(change.ids);
      const nodes = { ...state.nodes };
      for (const id of gone) delete nodes[id];
      const wires = new Set(change.edgeIds);
      const edges = Object.fromEntries(
        Object.entries(state.edges).filter(
          ([id, e]) => !wires.has(id) && !gone.has(e.source) && !gone.has(e.target),
        ),
      );
      // What sat in a removed frame is freed in place.
      for (const [id, n] of Object.entries(nodes))
        if (n.parentId && gone.has(n.parentId)) nodes[id] = { ...n, parentId: null };
      return { ...state, nodes, edges };
    }
    case "edge.put":
      return { ...state, edges: { ...state.edges, [change.edge.id]: change.edge } };
    case "edge.remove": {
      const edges = { ...state.edges };
      for (const id of change.ids) delete edges[id];
      return { ...state, edges };
    }
  }
}

/**
 * A change the server saved, in the order it was saved. The next one is applied; one already seen (an echo, or a change the snapshot holds)
 * is dropped; a gap means a change was missed, and only a fresh snapshot makes the board right again.
 */
export function applyRemote(
  state: BoardState,
  seq: number,
  change: CanvasChange,
): { state: BoardState; gap: boolean } {
  if (seq <= state.seq) return { state, gap: false };
  if (seq > state.seq + 1) return { state, gap: true };
  return { state: { ...applyChange(state, change), seq }, gap: false };
}

/** What the screen shows for a message of this person at once, before the server has answered. `null`: it changes nothing on the board. */
export function localChange(state: BoardState, msg: CanvasClientMessage): CanvasChange | null {
  switch (msg.type) {
    case "node.put": {
      const before = state.nodes[msg.node.id];
      return {
        op: "node.put",
        node: {
          ...msg.node,
          data: msg.node.data ?? before?.data ?? {},
          rev: before?.rev ?? 1,
        },
      };
    }
    case "node.move":
      return {
        op: "node.move",
        moves: msg.moves.map((m) => ({ ...m, rev: state.nodes[m.id]?.rev ?? 1 })),
      };
    case "node.remove": {
      const gone = new Set(msg.ids);
      const edgeIds = Object.values(state.edges)
        .filter((e) => gone.has(e.source) || gone.has(e.target))
        .map((e) => e.id);
      return { op: "node.remove", ids: msg.ids, edgeIds };
    }
    case "edge.put": {
      const from = state.nodes[msg.edge.source];
      const to = state.nodes[msg.edge.target];
      // The board decides what a wire means from what it joins, as the server does.
      return {
        op: "edge.put",
        edge: {
          ...msg.edge,
          data: msg.edge.data ?? {},
          kind: from && to ? (wireKind(from.kind, to.kind) ?? "link") : msg.edge.kind,
        },
      };
    }
    case "edge.remove":
      return { op: "edge.remove", ids: msg.ids };
    default:
      return null;
  }
}

/** The messages that are saved on the server (and so wait for a connection), as opposed to cursors and drags. */
export const isSaved = (msg: CanvasClientMessage) =>
  msg.type === "node.put" ||
  msg.type === "node.remove" ||
  msg.type === "edge.put" ||
  msg.type === "edge.remove" ||
  (msg.type === "node.move" && msg.final);

/**
 * Puts changes made while the connection was down back on a board loaded again: the person's own edits are not lost to a reload that
 * knows nothing of them. They are sent again after it.
 */
export const replay = (state: BoardState, pending: readonly CanvasClientMessage[]): BoardState =>
  pending.reduce((s, msg) => {
    const change = localChange(s, msg);
    return change ? applyChange(s, change) : s;
  }, state);
