// What a program does on a board for a person: a bot or an MCP client adds a note, points at something, wires two nodes. The same checks as
// a person's change apply (the role, the limits), and the node is placed where nobody is in the way, since the program cannot see the board.
import {
  CANVAS_LIMITS,
  DEFAULT_NODE_SIZE,
  canEdit,
  spotAfter,
  type CanvasNodeKind,
  type CanvasNodeRow,
} from "@zetta/core/canvas";
import { uuidv7 } from "@zetta/core/uuid";

import type { ActiveActor } from "../identity/access";
import { CanvasError, type Canvases } from "./service";

/** The kinds a program may point at: things that live elsewhere, which the board only names. */
export const REFERENCE_KINDS = [
  "memory",
  "artifact",
  "bot",
  "chat",
  "room",
  "workflow",
  "routine",
  "plugin",
] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

export function createCanvasAgent(canvases: Pick<Canvases, "snapshot" | "apply">) {
  async function put(
    actor: ActiveActor,
    canvasId: string,
    kind: CanvasNodeKind,
    extra: Pick<CanvasNodeRow, "refId" | "data">,
  ): Promise<CanvasNodeRow> {
    const board = await canvases.snapshot(actor, canvasId);
    if (!canEdit(board.role)) throw new CanvasError("READ_ONLY");
    const size = DEFAULT_NODE_SIZE[kind];
    const spot = spotAfter(board.nodes, kind);
    const node = {
      id: uuidv7(),
      kind,
      ...extra,
      ...spot,
      w: size.w,
      h: size.h,
      z: 0,
      parentId: null,
    };
    const { change } = await canvases.apply(actor, canvasId, { type: "node.put", node });
    if (change.op !== "node.put") throw new CanvasError("INVALID");
    return change.node;
  }
  return {
    /** A note with this text, after everything else on the board. */
    addNote: async (actor: ActiveActor, canvasId: string, text: string) => {
      if (new TextEncoder().encode(text).length > CANVAS_LIMITS.noteBytes)
        throw new CanvasError(
          "TOO_LARGE",
          `A note holds at most ${Math.floor(CANVAS_LIMITS.noteBytes / 1024)} KB.`,
        );
      return put(actor, canvasId, "note", { refId: null, data: { text } });
    },
    /** A node that names a memory item, artifact, bot, chat or room. `title` is only what the node shows until its own read answers. */
    addReference: (
      actor: ActiveActor,
      canvasId: string,
      input: { kind: ReferenceKind; refId: string; title?: string },
    ) =>
      put(actor, canvasId, input.kind, {
        refId: input.refId,
        data: input.title ? { title: input.title.slice(0, 120) } : {},
      }),
    /** A wire between two nodes of the board. The board decides what it means from what it joins. */
    async connect(actor: ActiveActor, canvasId: string, source: string, target: string) {
      const { change } = await canvases.apply(actor, canvasId, {
        type: "edge.put",
        edge: {
          id: uuidv7(),
          source,
          sourceHandle: null,
          target,
          targetHandle: null,
          kind: "link",
        },
      });
      if (change.op !== "edge.put") throw new CanvasError("INVALID");
      return change.edge;
    },
  };
}
export type CanvasAgent = ReturnType<typeof createCanvasAgent>;
