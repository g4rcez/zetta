// What goes with the next message when something is wired into a chat node (docs/decisions/creative-canvas.md, "References").
//
// The source stays on the board; each send makes fresh attachments for the person who sends, because an attachment is used up by the
// message it joins. A picture is not copied: the new row points at the same stored file (content-addressed, so it costs nothing). What
// the sender may not read (another person's artifact, a memory item they cannot see) is left out and reported, never sent.
import {
  CANVAS_LIMITS,
  type ReferenceSource,
  type SendContext,
  type SendItem,
} from "@zetta/core/canvas";
import type { Database } from "@zetta/db";
import { and, asc, eq, inArray } from "@zetta/db/query";
import { attachment } from "@zetta/db/schema/features";
import { canvasAsset, canvasEdge, canvasNode, type CanvasNode } from "@zetta/db/schema/canvas";
import { artifact } from "@zetta/db/schema/artifacts";
import { isImageType, saveImage, sniffImage } from "../chat/images";
import type { ActiveActor } from "../identity/access";

export type ReferenceDeps = {
  /** The items of memory the person may read, of the ids asked for (the rule chat uses for `memoryIds`). */
  memory?: { byIds(userId: string, ids: readonly string[]): Promise<{ id: string }[]> };
  /** The person's own artifacts only: another person's artifact is not theirs to send. */
  artifacts?: {
    file(
      actor: ActiveActor,
      id: string,
    ): Promise<{ row: typeof artifact.$inferSelect; path: string }>;
  };
};

const TEXT_KINDS = new Set(["html", "markdown", "text", "code", "json", "csv"]);
const MAX_TEXT_BYTES = 256 * 1024;
const safeName = (name: string) => name.replace(/[\\/\0]/g, "_").slice(0, 200);
const dataOf = (n: CanvasNode) => n.data as { text?: unknown; assetId?: unknown; title?: unknown };

/** The things wired into a chat node, oldest wire first, the way the chat node lists them. */
export async function referencesOf(
  db: Pick<Database, "select">,
  canvasId: string,
  chatNodeId: string,
) {
  const rows = await db
    .select({ node: canvasNode })
    .from(canvasEdge)
    .innerJoin(
      canvasNode,
      and(eq(canvasNode.id, canvasEdge.source), eq(canvasNode.canvasId, canvasEdge.canvasId)),
    )
    .where(
      and(
        eq(canvasEdge.canvasId, canvasId),
        eq(canvasEdge.target, chatNodeId),
        eq(canvasEdge.kind, "reference"),
      ),
    )
    .orderBy(asc(canvasEdge.createdAt), asc(canvasEdge.id));
  return rows.map((r) => r.node);
}

export async function buildSendContext(
  db: Database,
  deps: ReferenceDeps,
  actor: ActiveActor,
  canvasId: string,
  chatNodeId: string,
  skip: readonly string[] = [],
): Promise<SendContext> {
  const nodes = (await referencesOf(db, canvasId, chatNodeId)).filter((n) => !skip.includes(n.id));
  const out: SendContext = { attachmentIds: [], memoryIds: [], items: [] };
  const add = (n: CanvasNode, label: string, status: SendItem["status"]) =>
    out.items.push({ nodeId: n.id, kind: n.kind as ReferenceSource, label, status });
  const keep = async (v: Omit<typeof attachment.$inferInsert, "ownerUserId">) => {
    const [row] = await db
      .insert(attachment)
      .values({ ...v, ownerUserId: actor.userId })
      .returning({ id: attachment.id });
    out.attachmentIds.push(row!.id);
  };
  const assets = new Map<string, typeof canvasAsset.$inferSelect>();
  const assetIds = nodes
    .map((n) => dataOf(n).assetId)
    .filter((id): id is string => typeof id === "string");
  if (assetIds.length)
    for (const a of await db
      .select()
      .from(canvasAsset)
      .where(and(eq(canvasAsset.canvasId, canvasId), inArray(canvasAsset.id, assetIds))))
      assets.set(a.id, a);

  let used = 0;
  for (const n of nodes) {
    const data = dataOf(n);
    const label = typeof data.title === "string" && data.title ? data.title : n.kind;
    if (used >= CANVAS_LIMITS.referencesPerSend) {
      add(n, label, "too_many");
      continue;
    }
    switch (n.kind) {
      case "image":
      case "sketch": {
        const asset = typeof data.assetId === "string" ? assets.get(data.assetId) : undefined;
        if (!asset) {
          add(n, label, "empty");
          break;
        }
        await keep({
          name: safeName(asset.name),
          mimeType: asset.mimeType,
          size: asset.size,
          path: asset.path,
        });
        add(n, asset.name, "sent");
        used++;
        break;
      }
      case "note": {
        const text = typeof data.text === "string" ? data.text.trim() : "";
        if (!text) {
          add(n, label, "empty");
          break;
        }
        const name = `${safeName(label === "note" ? "note" : label)}.md`;
        await keep({ name, mimeType: "text/plain", size: Buffer.byteLength(text), content: text });
        add(n, name, "sent");
        used++;
        break;
      }
      case "memory": {
        const found = n.refId ? await deps.memory?.byIds(actor.userId, [n.refId]) : undefined;
        if (!found?.length) {
          add(n, label, "unavailable");
          break;
        }
        out.memoryIds.push(found[0]!.id);
        add(n, label, "sent");
        used++;
        break;
      }
      case "artifact": {
        const file = n.refId
          ? await deps.artifacts?.file(actor, n.refId).catch(() => undefined)
          : undefined;
        if (!file) {
          add(n, label, "unavailable");
          break;
        }
        const { row, path } = file;
        const handle = Bun.file(path);
        if (!(await handle.exists())) {
          add(n, row.title, "unavailable");
          break;
        }
        if (isImageType(row.mimeType)) {
          const bytes = new Uint8Array(await handle.arrayBuffer());
          const type = sniffImage(bytes);
          if (!type) {
            add(n, row.title, "unsupported");
            break;
          }
          const { rel } = await saveImage(actor.userId, bytes, type);
          await keep({
            name: safeName(row.fileName),
            mimeType: type,
            size: bytes.length,
            path: rel,
          });
        } else if (TEXT_KINDS.has(row.kind) && row.size <= MAX_TEXT_BYTES) {
          const text = await handle.text();
          if (text.includes("\0")) {
            add(n, row.title, "unsupported");
            break;
          }
          await keep({
            name: safeName(row.fileName),
            mimeType: "text/plain",
            size: Buffer.byteLength(text),
            content: text,
          });
        } else {
          add(n, row.title, "unsupported");
          break;
        }
        add(n, row.title, "sent");
        used++;
        break;
      }
    }
  }
  return out;
}
