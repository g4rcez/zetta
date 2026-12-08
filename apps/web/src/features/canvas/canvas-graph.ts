import type { Edge, Node } from "@xyflow/react";
import { uuidv7 } from "@zetta/core/uuid";
import {
  CANVAS_LIMITS,
  DEFAULT_NODE_SIZE,
  clampCoordinate,
  wireKind,
  type CanvasEdgeKind,
  type CanvasEdgeRow,
  type CanvasNodeKind,
  type CanvasNodeRow,
} from "@zetta/core/canvas";

/** What a node of the board carries into its component: the row, and what only the screen knows. */
export type BoardNodeData = {
  row: CanvasNodeRow;
  /** Somebody else is typing in this node right now. */
  editedBy?: string;
  [key: string]: unknown;
};
export type BoardNode = Node<BoardNodeData>;
export type BoardEdgeData = { kind: CanvasEdgeKind; [key: string]: unknown };
export type BoardEdge = Edge<BoardEdgeData>;

/** The size a new node starts with, in board units (shared with the server, which places nodes for bots). */
export const DEFAULT_SIZE = DEFAULT_NODE_SIZE;
/** A frame sits behind what is in it. */
const Z: Partial<Record<CanvasNodeKind, number>> = { frame: -10 };
export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 2;

/** A new node, with its id made here (a UUID v7), so it shows before the server answers. */
export function newNodeRow(
  kind: CanvasNodeKind,
  at: { x: number; y: number },
  extra: Partial<Pick<CanvasNodeRow, "refId" | "data" | "w" | "h" | "parentId">> = {},
): CanvasNodeRow {
  const size = DEFAULT_SIZE[kind];
  return {
    id: uuidv7(),
    kind,
    refId: extra.refId ?? null,
    x: clampCoordinate(at.x),
    y: clampCoordinate(at.y),
    w: extra.w ?? size.w,
    h: extra.h ?? size.h,
    z: Z[kind] ?? 0,
    parentId: extra.parentId ?? null,
    data: extra.data ?? {},
    rev: 1,
  };
}

/** The top-left corner for a node of `kind` centred on `center`, moved aside while another node already sits there. */
export function spotFor(
  kind: CanvasNodeKind,
  center: { x: number; y: number },
  taken: readonly Pick<CanvasNodeRow, "x" | "y">[],
) {
  const { w, h } = DEFAULT_SIZE[kind];
  let x = center.x - w / 2;
  let y = center.y - h / 2;
  while (taken.some((n) => Math.abs(n.x - x) < 24 && Math.abs(n.y - y) < 24)) {
    x += 32;
    y += 32;
  }
  return { x, y };
}

type Rect = Pick<CanvasNodeRow, "x" | "y" | "w" | "h" | "kind">;
const GAP = 32;

/**
 * Moves a rectangle of `size` that starts at `at` down, below whatever it would cover, until it is free. A frame is a box that holds nodes,
 * so it is not an obstacle. At most 40 steps: on a board this crowded the last place tried is used.
 */
export function clearSpot(
  nodes: readonly Rect[],
  at: { x: number; y: number },
  size: { w: number; h: number },
) {
  const y0 = at.y;
  let y = y0;
  for (let step = 0; step < 40; step++) {
    const hit = nodes.filter(
      (n) =>
        n.kind !== "frame" &&
        n.x < at.x + size.w &&
        n.x + (n.w ?? DEFAULT_SIZE[n.kind].w) > at.x &&
        n.y < y + size.h &&
        n.y + (n.h ?? DEFAULT_SIZE[n.kind].h) > y,
    );
    if (!hit.length) break;
    y = Math.max(...hit.map((n) => n.y + (n.h ?? DEFAULT_SIZE[n.kind].h))) + GAP;
  }
  return { x: at.x, y };
}

/** Whether a wire from one kind to another may be drawn. */
export const canConnect = (source: CanvasNodeKind, target: CanvasNodeKind) =>
  wireKind(source, target) !== null;

/** The board's row as React Flow shows it. What the screen alone knows (selection, measured size) stays with `previous`. */
export function toFlowNode(row: CanvasNodeRow, previous?: BoardNode): BoardNode {
  return {
    ...previous,
    id: row.id,
    type: row.kind,
    position: { x: row.x, y: row.y },
    ...(row.w && row.h ? { width: row.w, height: row.h } : {}),
    zIndex: row.z,
    data: { ...previous?.data, row },
    // A frame is dragged by its title, never by its body, and its body lets the mouse through, so what is in it (and the empty space in
    // it) stays reachable. Its title and its resize handles take the mouse back (frame-node.tsx).
    ...(row.kind === "frame"
      ? {
          dragHandle: ".canvas-frame-handle",
          style: { ...previous?.style, pointerEvents: "none" as const },
        }
      : {}),
  };
}

/**
 * The rows as React Flow nodes, keeping what the screen knows about the nodes it already shows. A node being dragged here keeps the position
 * the person is giving it, whatever somebody else sends meanwhile.
 */
export function toFlowNodes(
  rows: readonly CanvasNodeRow[],
  previous: readonly BoardNode[],
  dragging: ReadonlySet<string> = new Set(),
): BoardNode[] {
  const before = new Map(previous.map((n) => [n.id, n]));
  return rows.map((row) => {
    const prev = before.get(row.id);
    const next = toFlowNode(row, prev);
    return prev && dragging.has(row.id) ? { ...next, position: prev.position } : next;
  });
}

export function toFlowEdges(edges: readonly CanvasEdgeRow[]): BoardEdge[] {
  return edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
    ...(e.targetHandle ? { targetHandle: e.targetHandle } : {}),
    type: "canvas",
    data: { kind: e.kind },
    animated: e.kind === "reference",
  }));
}

/** The frame a node's centre is inside, if any: the node then belongs to it. The smallest wins when frames overlap. */
export function frameAt(
  node: Pick<CanvasNodeRow, "id" | "x" | "y" | "w" | "h">,
  frames: readonly Pick<CanvasNodeRow, "id" | "x" | "y" | "w" | "h">[],
): string | null {
  const cx = node.x + (node.w ?? 0) / 2;
  const cy = node.y + (node.h ?? 0) / 2;
  const inside = frames
    .filter(
      (f) =>
        f.id !== node.id &&
        f.w &&
        f.h &&
        cx >= f.x &&
        cx <= f.x + f.w &&
        cy >= f.y &&
        cy <= f.y + f.h,
    )
    .sort((a, b) => (a.w ?? 0) * (a.h ?? 0) - (b.w ?? 0) * (b.h ?? 0));
  return inside[0]?.id ?? null;
}

/** Whether the board has room for another node (the server holds the line; this says so before the attempt). */
export const hasRoom = (nodes: number) => nodes < CANVAS_LIMITS.nodes;

/** The kinds a wire into a chat can carry, as the chat node lists them. */
export type WiredSource = { edgeId: string; node: CanvasNodeRow; label: string };

/** The text a source shows in the "sends with" line: its own name or title, the first words of a note, or what kind it is. */
export function sourceLabel(row: CanvasNodeRow, fallback: string): string {
  const data = row.data as { name?: unknown; title?: unknown; text?: unknown };
  if (typeof data.name === "string" && data.name) return data.name;
  if (typeof data.title === "string" && data.title) return data.title;
  if (row.kind === "note" && typeof data.text === "string") {
    const first = data.text.trim().split("\n")[0] ?? "";
    if (first) return first.length > 28 ? `${first.slice(0, 27)}…` : first;
  }
  return fallback;
}

/** What is wired into a chat node (its `reference` wires), oldest first: what goes with the next message. */
export function referencesInto(
  board: { nodes: Record<string, CanvasNodeRow>; edges: Record<string, CanvasEdgeRow> },
  chatId: string,
  fallback: (kind: CanvasNodeKind) => string = (kind) => kind,
): WiredSource[] {
  return Object.values(board.edges)
    .filter((e) => e.kind === "reference" && e.target === chatId && board.nodes[e.source])
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((e) => {
      const node = board.nodes[e.source]!;
      return { edgeId: e.id, node, label: sourceLabel(node, fallback(node.kind)) };
    });
}
