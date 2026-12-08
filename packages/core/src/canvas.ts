/**
 * The creative canvas (docs/decisions/creative-canvas.md): one infinite board where chats, bots, images, notes, sketches, memory and
 * artifacts are nodes, and the wires between them mean something. Everything here is pure (no database, no web), so the server checks a
 * change with the same functions the web app uses to decide what a drag or a wire may do.
 */

export const CANVAS_NODE_KINDS = [
  "chat",
  "bot",
  "room",
  "image",
  "note",
  "sketch",
  "memory",
  "artifact",
  "frame",
  "plugin",
  "workflow",
  "routine",
] as const;
export type CanvasNodeKind = (typeof CANVAS_NODE_KINDS)[number];

/** `reference`: the source goes with the next message of the chat it points at. `link`: a drawn line that means nothing to the system. `flow`: a step of an automation (phase 3). */
export const CANVAS_EDGE_KINDS = ["link", "reference", "flow"] as const;
export type CanvasEdgeKind = (typeof CANVAS_EDGE_KINDS)[number];

export const CANVAS_VISIBILITIES = ["private", "people", "team"] as const;
export type CanvasVisibility = (typeof CANVAS_VISIBILITIES)[number];

/** What a person other than the owner may do on a canvas. */
export const CANVAS_SHARE_ROLES = ["view", "edit"] as const;
export type CanvasShareRole = (typeof CANVAS_SHARE_ROLES)[number];

/** `owner` also covers an administrator of the workspace on a canvas that is not private: both change the title, the sharing and delete it. */
export type CanvasRole = "owner" | CanvasShareRole | "none";

export const CANVAS_LIMITS = {
  canvasesPerPerson: 100,
  nodes: 500,
  edges: 1000,
  sharedPeople: 100,
  titleChars: 120,
  noteBytes: 32 * 1024,
  sketchBytes: 512 * 1024,
  /** Everything else a node keeps in `data` (a title, a colour, a caption). */
  dataBytes: 8 * 1024,
  assetBytes: 10 * 1024 * 1024,
  /** A node sits within this distance of the origin, so a bad client cannot place one where no screen reaches. */
  coordinate: 1_000_000,
  sizeMax: 20_000,
  /** What one chat node sends along with a message: the same ceiling the chat has for a message. */
  referencesPerSend: 5,
} as const;

/** The kinds whose content can go with a message when a wire leads from them into a chat. */
export const REFERENCE_SOURCES = [
  "image",
  "sketch",
  "note",
  "memory",
  "artifact",
] as const satisfies readonly CanvasNodeKind[];
export type ReferenceSource = (typeof REFERENCE_SOURCES)[number];
export const isReferenceSource = (kind: CanvasNodeKind): kind is ReferenceSource =>
  (REFERENCE_SOURCES as readonly string[]).includes(kind);

export const isCanvasNodeKind = (value: unknown): value is CanvasNodeKind =>
  (CANVAS_NODE_KINDS as readonly unknown[]).includes(value);
export const isCanvasEdgeKind = (value: unknown): value is CanvasEdgeKind =>
  (CANVAS_EDGE_KINDS as readonly unknown[]).includes(value);

/** Kinds whose node keeps a pointer to something that lives elsewhere (`ref_id`). Their content is always read through that thing's own routes. */
export const REF_KINDS = [
  "chat",
  "bot",
  "room",
  "memory",
  "artifact",
  "plugin",
  "workflow",
  "routine",
] as const satisfies readonly CanvasNodeKind[];
export const isRefKind = (kind: CanvasNodeKind) => (REF_KINDS as readonly string[]).includes(kind);
/** Kinds whose content is the file a person dropped on the board (`data.assetId`). */
export const ASSET_KINDS = ["image"] as const satisfies readonly CanvasNodeKind[];

/** Whether a wire may run from one kind to another, and what it means. `null`: not allowed. */
export function wireKind(source: CanvasNodeKind, target: CanvasNodeKind): CanvasEdgeKind | null {
  if (source === "frame" || target === "frame") return null;
  if (source === target && !isRefKind(source) && source !== "note") return "link";
  if (target === "chat" && isReferenceSource(source)) return "reference";
  // A note wired into a workflow is what its next run starts with.
  if (target === "workflow" && source === "note") return "reference";
  return "link";
}

/**
 * The role a person has on a canvas. One rule for the routes and the socket. A person who is neither the owner, shared with, nor in a team
 * canvas has none; a private canvas is closed to everyone but its owner, administrators included.
 */
export function resolveCanvasRole(input: {
  isOwner: boolean;
  isAdmin: boolean;
  visibility: CanvasVisibility;
  teamRole: CanvasShareRole;
  /** The person's own row in `canvas_share`, when there is one. */
  shareRole: CanvasShareRole | null;
}): CanvasRole {
  if (input.isOwner) return "owner";
  if (input.visibility === "private") return "none";
  if (input.isAdmin) return "owner";
  if (input.visibility === "people") return input.shareRole ?? "none";
  return input.teamRole;
}
export const canView = (role: CanvasRole) => role !== "none";
export const canEdit = (role: CanvasRole) => role === "owner" || role === "edit";
export const canManage = (role: CanvasRole) => role === "owner";

/** What happened to one thing wired into a chat when its next message was prepared. */
export const SEND_STATUSES = ["sent", "unavailable", "unsupported", "too_many", "empty"] as const;
export type SendStatus = (typeof SEND_STATUSES)[number];
export type SendItem = { nodeId: string; kind: ReferenceSource; label: string; status: SendStatus };
/** What goes with the next message of a chat node: pass `attachmentIds` and `memoryIds` to the chat's send. */
export type SendContext = { attachmentIds: string[]; memoryIds: string[]; items: SendItem[] };

/** The size a new node of each kind starts with, in board units. */
export const DEFAULT_NODE_SIZE: Record<CanvasNodeKind, { w: number; h: number }> = {
  chat: { w: 400, h: 540 },
  bot: { w: 240, h: 96 },
  room: { w: 340, h: 220 },
  image: { w: 280, h: 220 },
  note: { w: 260, h: 170 },
  sketch: { w: 320, h: 240 },
  memory: { w: 280, h: 150 },
  artifact: { w: 280, h: 150 },
  frame: { w: 560, h: 380 },
  plugin: { w: 240, h: 96 },
  workflow: { w: 480, h: 320 },
  routine: { w: 360, h: 300 },
};

type Box = { x: number; y: number; w: number | null; h: number | null };
const GAP = 48;

/**
 * Where a program (a bot, an MCP client) puts a new node when nobody pointed at a place: to the right of everything on the board, at the
 * height of its top. An empty board starts at the origin.
 */
export function spotAfter(nodes: readonly Box[], kind: CanvasNodeKind): { x: number; y: number } {
  if (!nodes.length) return { x: 0, y: 0 };
  void kind;
  const right = Math.max(...nodes.map((n) => n.x + (n.w ?? 0)));
  const top = Math.min(...nodes.map((n) => n.y));
  return { x: right + GAP, y: top };
}

/**
 * Where a node that came out of another one goes (a file a bot delivered in a chat): to its right, below the ones already there, so the
 * results of one chat stack up beside it.
 */
export function spotBeside(
  parent: Box,
  siblings: readonly Box[],
  kind: CanvasNodeKind,
): { x: number; y: number } {
  const x = parent.x + (parent.w ?? DEFAULT_NODE_SIZE.chat.w) + GAP;
  const taken = siblings.filter((n) => Math.abs(n.x - x) < GAP);
  const bottom = taken.length
    ? Math.max(...taken.map((n) => n.y + (n.h ?? DEFAULT_NODE_SIZE[kind].h))) + GAP
    : parent.y;
  return { x, y: Math.max(parent.y, bottom) };
}

export type Placement = { x: number; y: number; w: number | null; h: number | null; z: number };
export const clampCoordinate = (n: number) =>
  Math.max(
    -CANVAS_LIMITS.coordinate,
    Math.min(CANVAS_LIMITS.coordinate, Number.isFinite(n) ? n : 0),
  );
export const clampSize = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? null : Math.max(1, Math.min(CANVAS_LIMITS.sizeMax, n));

/** A colour for a person's cursor, the same for everyone who sees it: from the person's id, never stored. */
export function presenceColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  return `hsl(${hash % 360} 70% 45%)`;
}

/** A node as the socket and the snapshot carry it. */
export type CanvasNodeRow = {
  id: string;
  kind: CanvasNodeKind;
  refId: string | null;
  x: number;
  y: number;
  w: number | null;
  h: number | null;
  z: number;
  parentId: string | null;
  data: Record<string, unknown>;
  rev: number;
};
export type CanvasEdgeRow = {
  id: string;
  source: string;
  sourceHandle: string | null;
  target: string;
  targetHandle: string | null;
  kind: CanvasEdgeKind;
  data: Record<string, unknown>;
};

/** What a client sends over `/api/canvases/:id/live`. `baseRev` is the revision the client edited from: only a hint, the last write wins. */
export type CanvasClientMessage =
  | {
      type: "node.put";
      node: Omit<CanvasNodeRow, "rev" | "data"> & { data?: Record<string, unknown> };
      baseRev?: number;
    }
  /** While a node is dragged `final` is false: the move is shown to the others and never saved. The drop sends it again with `final: true`. */
  | { type: "node.move"; moves: { id: string; x: number; y: number }[]; final: boolean }
  | { type: "node.remove"; ids: string[] }
  | { type: "edge.put"; edge: Omit<CanvasEdgeRow, "data"> & { data?: Record<string, unknown> } }
  | { type: "edge.remove"; ids: string[] }
  | { type: "cursor"; x: number; y: number }
  | { type: "select"; ids: string[] }
  | { type: "editing"; nodeId: string | null };

/** How a board's socket closes. The client reopens after `reopen` (its access changed, or the board is gone) and stops after `noAccess`. */
export const CANVAS_CLOSE = { reopen: 4000, noAccess: 4403 } as const;

export type CanvasPerson = {
  userId: string;
  name: string;
  color: string;
  role: CanvasRole;
};
/** What a person is doing on the board right now, one per open tab (`connId`). Never stored. */
export type CanvasPresence = CanvasPerson & {
  connId: string;
  cursor: { x: number; y: number } | null;
  selected: string[];
  editing: string | null;
};

/** A change, in the order the server applied it (`seq`). A client that sees a gap in `seq` loads the snapshot again. */
export type CanvasChange =
  | { op: "node.put"; node: CanvasNodeRow }
  | { op: "node.move"; moves: { id: string; x: number; y: number; rev: number }[] }
  | { op: "node.remove"; ids: string[]; edgeIds: string[] }
  | { op: "edge.put"; edge: CanvasEdgeRow }
  | { op: "edge.remove"; ids: string[] };

export type CanvasServerMessage =
  | { type: "hello"; seq: number; role: CanvasRole; self: string }
  | { type: "change"; seq: number; by: string; change: CanvasChange }
  | { type: "presence"; people: CanvasPresence[] }
  /** Someone is dragging nodes: shown, never saved, no `seq`. */
  | { type: "drag"; by: string; moves: { id: string; x: number; y: number }[] }
  /** A change that did not fit between servers (a large note): load the snapshot again. */
  | { type: "reload" }
  | { type: "error"; code: string; message: string };

/** The snapshot a client loads: the whole board and the revision it is at. */
export type CanvasSnapshot = {
  canvas: {
    id: string;
    title: string;
    visibility: CanvasVisibility;
    teamRole: CanvasShareRole;
    ownerUserId: string;
    version: number;
    seq: number;
  };
  role: CanvasRole;
  nodes: CanvasNodeRow[];
  edges: CanvasEdgeRow[];
};
