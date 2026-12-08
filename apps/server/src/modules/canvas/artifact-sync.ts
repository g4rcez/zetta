// A file a bot delivers in a chat that is on a board shows up on that board, beside the chat and wired to it: the person watching the board
// sees the work land without leaving it. Only boards of the person whose chat it is, and each file once per board.
import { spotBeside } from "@zetta/core/canvas";
import { uuidv7 } from "@zetta/core/uuid";
import type { Database } from "@zetta/db";
import { and, eq } from "@zetta/db/query";
import type { artifact } from "@zetta/db/schema/artifacts";
import { canvas, canvasNode } from "@zetta/db/schema/canvas";

import type { Canvases } from "./service";

/** At most this many boards get the file: a chat is not usually on more. */
const BOARDS_MAX = 10;

export function createArtifactSync(db: Database, canvases: Pick<Canvases, "snapshot" | "apply">) {
  return async function onPublished(row: typeof artifact.$inferSelect) {
    if (!row.conversationId) return;
    const places = await db
      .select({ canvasId: canvas.id, workspaceId: canvas.workspaceId, chat: canvasNode })
      .from(canvasNode)
      .innerJoin(canvas, eq(canvas.id, canvasNode.canvasId))
      .where(
        and(
          eq(canvasNode.kind, "chat"),
          eq(canvasNode.refId, row.conversationId),
          eq(canvas.ownerUserId, row.ownerUserId),
        ),
      )
      .limit(BOARDS_MAX);
    for (const place of places) {
      const actor = { userId: row.ownerUserId, isAdmin: false, workspaceId: place.workspaceId };
      const board = await canvases.snapshot(actor, place.canvasId);
      if (board.nodes.some((n) => n.kind === "artifact" && n.refId === row.id)) continue;
      const wired = new Set(
        board.edges.filter((e) => e.source === place.chat.id).map((e) => e.target),
      );
      const siblings = board.nodes.filter((n) => wired.has(n.id));
      const spot = spotBeside(place.chat, siblings, "artifact");
      const node = {
        id: uuidv7(),
        kind: "artifact" as const,
        refId: row.id,
        ...spot,
        w: 280,
        h: 150,
        z: 0,
        parentId: null,
        data: { title: row.title, kind: row.kind },
      };
      await canvases.apply(actor, place.canvasId, { type: "node.put", node });
      await canvases.apply(actor, place.canvasId, {
        type: "edge.put",
        edge: {
          id: uuidv7(),
          source: place.chat.id,
          sourceHandle: null,
          target: node.id,
          targetHandle: null,
          kind: "link",
        },
      });
    }
  };
}
