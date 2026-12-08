// What a client may send over `/api/canvases/:id/live`. Every frame is parsed here; nothing else reads the raw message.
import {
  CANVAS_EDGE_KINDS,
  CANVAS_LIMITS,
  CANVAS_NODE_KINDS,
  type CanvasClientMessage,
} from "@zetta/core/canvas";
import { z } from "zod";

/** The biggest frame the socket accepts: a sketch (512 KB) with its envelope. Bigger changes are refused before they are parsed. */
export const MAX_FRAME_BYTES = CANVAS_LIMITS.sketchBytes + 64 * 1024;

const id = z.string().uuid();
const coordinate = z.number().finite().min(-CANVAS_LIMITS.coordinate).max(CANVAS_LIMITS.coordinate);
const size = z.number().finite().min(1).max(CANVAS_LIMITS.sizeMax).nullable();
const data = z.record(z.string().max(100), z.unknown());
const ids = z.array(id).min(1).max(CANVAS_LIMITS.nodes);

const node = z.strictObject({
  id,
  kind: z.enum(CANVAS_NODE_KINDS),
  refId: z.string().min(1).max(200).nullable(),
  x: coordinate,
  y: coordinate,
  w: size,
  h: size,
  z: z.number().int().min(-100_000).max(100_000),
  parentId: id.nullable(),
  data: data.optional(),
});
const handle = z.string().min(1).max(100).nullable();
const edge = z.strictObject({
  id,
  source: id,
  sourceHandle: handle,
  target: id,
  targetHandle: handle,
  kind: z.enum(CANVAS_EDGE_KINDS),
  data: data.optional(),
});

const message = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("node.put"),
    node,
    baseRev: z.number().int().min(0).optional(),
  }),
  z.strictObject({
    type: z.literal("node.move"),
    moves: z
      .array(z.strictObject({ id, x: coordinate, y: coordinate }))
      .min(1)
      .max(200),
    final: z.boolean(),
  }),
  z.strictObject({ type: z.literal("node.remove"), ids }),
  z.strictObject({ type: z.literal("edge.put"), edge }),
  z.strictObject({ type: z.literal("edge.remove"), ids }),
  z.strictObject({ type: z.literal("cursor"), x: coordinate, y: coordinate }),
  z.strictObject({ type: z.literal("select"), ids: z.array(id).max(CANVAS_LIMITS.nodes) }),
  z.strictObject({ type: z.literal("editing"), nodeId: id.nullable() }),
]);

/** The message in a frame, or `undefined` when it is not one this server understands (the socket answers with an error and goes on). */
export function parseClientMessage(raw: unknown): CanvasClientMessage | undefined {
  let value = raw;
  if (typeof raw === "string") {
    if (raw.length > MAX_FRAME_BYTES) return undefined;
    try {
      value = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  const parsed = message.safeParse(value);
  return parsed.success ? (parsed.data as CanvasClientMessage) : undefined;
}
