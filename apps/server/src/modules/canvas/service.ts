// The creative canvas (docs/decisions/creative-canvas.md): boards of nodes and wires that a person owns and may share like a bot.
//
// Reading and changing a board goes through one role (`resolveCanvasRole` in @zetta/core/canvas), for the routes and for the socket alike.
// Every saved change is one transaction that first bumps the board's `seq` (which also locks the row, so changes apply one at a time and
// `seq` follows commit order) and is broadcast after it commits.
import { topics } from "@zetta/core/live-topics";
import {
  CANVAS_LIMITS,
  canEdit,
  canManage,
  canView,
  isRefKind,
  resolveCanvasRole,
  wireKind,
  type CanvasChange,
  type CanvasClientMessage,
  type CanvasEdgeRow,
  type CanvasNodeKind,
  type CanvasNodeRow,
  type CanvasRole,
  type CanvasShareRole,
  type CanvasSnapshot,
  type CanvasVisibility,
  CANVAS_SHARE_ROLES,
  CANVAS_VISIBILITIES,
} from "@zetta/core/canvas";
import type { Database } from "@zetta/db";
import { and, eq, inArray, notInArray, or, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import {
  canvas,
  canvasAsset,
  canvasEdge,
  canvasNode,
  canvasShare,
  type Canvas,
  type CanvasEdge,
  type CanvasNode,
} from "@zetta/db/schema/canvas";
import { membership } from "@zetta/db/schema/identity";
import { workspaceMember } from "@zetta/db/schema/workspaces";
import { imagePath, isImageType, MAX_IMAGE_BYTES, saveImage, sniffImage } from "../chat/images";
import { events } from "../events/bus";
import { AccessError, type ActiveActor } from "../identity/access";
import { keyset, type PageInput } from "../pagination";
import type { CanvasHub } from "./live";
import { buildSendContext, type ReferenceDeps } from "./references";

export const CANVAS_ERRORS = {
  CONFLICT: [409, "The canvas changed since you opened it. Reload and try again."],
  INVALID: [400, "Check the details and try again."],
  LIMIT: [409, "The canvas is full. Remove something and try again."],
  TOO_LARGE: [413, "That is too large for a canvas."],
  READ_ONLY: [403, "You can look at this canvas but not change it."],
} as const;
export type CanvasErrorCode = keyof typeof CANVAS_ERRORS;

export class CanvasError extends Error {
  constructor(
    public readonly code: CanvasErrorCode,
    public readonly detail?: string,
  ) {
    super(detail ?? CANVAS_ERRORS[code][1]);
  }
}

export const CANVAS_SCOPES = ["mine", "shared", "all"] as const;
export type CanvasScope = (typeof CANVAS_SCOPES)[number];

type Reader = Pick<Database, "select">;
type Lines = {
  lines(ids: readonly string[]): Promise<Map<string, { avatar: unknown; title: string }>>;
};

const LIKE_ESCAPE = /[\\%_]/g;
/** The field of a node whose content may be larger than the rest of its `data`: a note's text, a sketch's scene. */
const BIG_FIELD: Partial<Record<CanvasNodeKind, { key: string; max: number }>> = {
  note: { key: "text", max: CANVAS_LIMITS.noteBytes },
  sketch: { key: "scene", max: CANVAS_LIMITS.sketchBytes },
};
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value ?? null)).length;

/** Whether `data` fits what a node of this kind may hold. */
export function checkNodeData(kind: CanvasNodeKind, data: Record<string, unknown>) {
  const big = BIG_FIELD[kind];
  const { [big?.key ?? ""]: content, ...rest } = data;
  if (big && bytes(content) > big.max)
    throw new CanvasError("TOO_LARGE", `A ${kind} holds at most ${Math.floor(big.max / 1024)} KB.`);
  if (bytes(rest) > CANVAS_LIMITS.dataBytes) throw new CanvasError("TOO_LARGE");
}

const nodeRow = (n: CanvasNode): CanvasNodeRow => ({
  id: n.id,
  kind: n.kind,
  refId: n.refId,
  x: n.x,
  y: n.y,
  w: n.w,
  h: n.h,
  z: n.z,
  parentId: n.parentId,
  data: n.data,
  rev: n.rev,
});
const edgeRow = (e: CanvasEdge): CanvasEdgeRow => ({
  id: e.id,
  source: e.source,
  sourceHandle: e.sourceHandle,
  target: e.target,
  targetHandle: e.targetHandle,
  kind: e.kind,
  data: e.data,
});

export function createCanvases(
  db: Database,
  deps: { hub: CanvasHub; people?: Lines } & ReferenceDeps,
) {
  const { hub } = deps;

  /** The board the actor may see, and the role they have on it. A board they have none on is not there for them. */
  async function load(tx: Reader, actor: ActiveActor, canvasId: string, lock = false) {
    const query = tx.select().from(canvas).where(eq(canvas.id, canvasId));
    const [row] = await (lock ? query.for("update") : query);
    if (!row) throw new AccessError("NOT_FOUND");
    const [share] =
      row.visibility === "people"
        ? await tx
            .select({ role: canvasShare.role })
            .from(canvasShare)
            .where(and(eq(canvasShare.canvasId, row.id), eq(canvasShare.userId, actor.userId)))
        : [];
    const role = resolveCanvasRole({
      isOwner: row.ownerUserId === actor.userId,
      isAdmin: actor.isAdmin,
      visibility: row.visibility,
      teamRole: row.teamRole,
      shareRole: share?.role ?? null,
    });
    if (!canView(role)) throw new AccessError("NOT_FOUND");
    return { row, role };
  }
  const needEdit = (role: CanvasRole) => {
    if (!canEdit(role)) throw new CanvasError("READ_ONLY");
  };
  const needManage = (role: CanvasRole) => {
    if (!canManage(role)) throw new AccessError("ACCESS_DENIED");
  };

  /** Everyone who may see the board, to tell them its list changed: the owner, the people it is shared with, or the whole workspace. */
  async function audience(tx: Reader, row: Canvas) {
    const ids = new Set([row.ownerUserId]);
    if (row.visibility === "people")
      for (const s of await tx
        .select({ id: canvasShare.userId })
        .from(canvasShare)
        .where(eq(canvasShare.canvasId, row.id)))
        ids.add(s.id);
    if (row.visibility === "team")
      for (const m of await tx
        .select({ id: workspaceMember.userId })
        .from(workspaceMember)
        .where(
          and(
            eq(workspaceMember.workspaceId, row.workspaceId),
            eq(workspaceMember.status, "active"),
          ),
        )
        .limit(1000))
        ids.add(m.id);
    return ids;
  }

  return {
    /** One page of the boards the actor owns, was given, or (an administrator) the workspace's, newest change first. */
    async list(actor: ActiveActor, input: PageInput & { scope?: CanvasScope; q?: string } = {}) {
      const scope = input.scope ?? "all";
      const mine = eq(canvas.ownerUserId, actor.userId);
      const given = actor.isAdmin
        ? sql`${canvas.visibility} <> 'private'`
        : sql`(${canvas.visibility} = 'team' or (${canvas.visibility} = 'people' and ${canvasShare.userId} is not null))`;
      const others = and(sql`${canvas.ownerUserId} <> ${actor.userId}`, given);
      const scoped = scope === "mine" ? mine : scope === "shared" ? others : or(mine, others);
      const text = input.q?.trim();
      const k = keyset(
        [
          { expr: canvas.updatedAt, type: "timestamptz" },
          { expr: canvas.id, type: "uuid" },
        ],
        "desc",
        input,
      );
      const rows = await db
        .select({
          id: canvas.id,
          title: canvas.title,
          visibility: canvas.visibility,
          teamRole: canvas.teamRole,
          ownerUserId: canvas.ownerUserId,
          ownerName: user.name,
          updatedAt: canvas.updatedAt,
          shareRole: canvasShare.role,
          nodes: sql<number>`(select count(*)::int from ${canvasNode} where ${canvasNode.canvasId} = ${canvas.id})`,
          cursorKey: k.key,
        })
        .from(canvas)
        .innerJoin(user, eq(user.id, canvas.ownerUserId))
        .leftJoin(
          canvasShare,
          and(eq(canvasShare.canvasId, canvas.id), eq(canvasShare.userId, actor.userId)),
        )
        .where(
          and(
            scoped,
            text
              ? sql`${canvas.title} ilike ${`%${text.replace(LIKE_ESCAPE, "\\$&")}%`} escape '\\'`
              : undefined,
            k.after,
          ),
        )
        .orderBy(...k.orderBy)
        .limit(k.limit);
      const page = k.page(rows);
      return {
        items: page.items.map(({ shareRole, ...c }) => ({
          ...c,
          role: resolveCanvasRole({
            isOwner: c.ownerUserId === actor.userId,
            isAdmin: actor.isAdmin,
            visibility: c.visibility,
            teamRole: c.teamRole,
            shareRole,
          }),
        })),
        nextCursor: page.nextCursor,
      };
    },

    async create(actor: ActiveActor, input: { title: string }) {
      const title = input.title.trim().slice(0, CANVAS_LIMITS.titleChars);
      if (!title) throw new CanvasError("INVALID", "Give the canvas a title.");
      const row = await db.transaction(async (tx) => {
        // The owner's row in `user` serializes two creations by the same person, so the count below cannot be passed by a race.
        await tx.execute(sql`select 1 from ${user} where ${user.id} = ${actor.userId} for update`);
        const [{ n } = { n: 0 }] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(canvas)
          .where(eq(canvas.ownerUserId, actor.userId));
        if (n >= CANVAS_LIMITS.canvasesPerPerson)
          throw new CanvasError(
            "LIMIT",
            `You can have at most ${CANVAS_LIMITS.canvasesPerPerson} canvases.`,
          );
        const [created] = await tx
          .insert(canvas)
          .values({ ownerUserId: actor.userId, title })
          .returning();
        return created!;
      });
      events.publish([actor.userId], topics.canvases);
      return { id: row.id, title: row.title, version: row.version };
    },

    /** The whole board and the revision it is at. A client that sees a gap in `seq` asks for this again. */
    async snapshot(actor: ActiveActor, canvasId: string): Promise<CanvasSnapshot> {
      // One transaction, so `seq` and the rows are of the same moment.
      return db.transaction(async (tx) => {
        const { row, role } = await load(tx, actor, canvasId);
        const [nodes, edges] = await Promise.all([
          tx
            .select()
            .from(canvasNode)
            .where(eq(canvasNode.canvasId, row.id))
            .orderBy(canvasNode.z, canvasNode.id),
          tx
            .select()
            .from(canvasEdge)
            .where(eq(canvasEdge.canvasId, row.id))
            .orderBy(canvasEdge.id),
        ]);
        return {
          canvas: {
            id: row.id,
            title: row.title,
            visibility: row.visibility,
            teamRole: row.teamRole,
            ownerUserId: row.ownerUserId,
            version: row.version,
            seq: row.seq,
          },
          role,
          nodes: nodes.map(nodeRow),
          edges: edges.map(edgeRow),
        };
      });
    },

    /** What a socket needs to open a board: the role now, the revision, and the name shown beside the cursor. */
    async connect(actor: ActiveActor, canvasId: string) {
      const { row, role } = await load(db, actor, canvasId);
      const [me] = await db.select({ name: user.name }).from(user).where(eq(user.id, actor.userId));
      return { role, seq: row.seq, name: me?.name ?? "" };
    },

    async rename(
      actor: ActiveActor,
      canvasId: string,
      input: { title: string; expectedVersion: number },
    ) {
      const title = input.title.trim().slice(0, CANVAS_LIMITS.titleChars);
      if (!title) throw new CanvasError("INVALID", "Give the canvas a title.");
      const outcome = await db.transaction(async (tx) => {
        const { row, role } = await load(tx, actor, canvasId, true);
        needManage(role);
        if (row.version !== input.expectedVersion) throw new CanvasError("CONFLICT");
        const [updated] = await tx
          .update(canvas)
          .set({ title, version: sql`${canvas.version} + 1`, updatedAt: new Date() })
          .where(and(eq(canvas.id, row.id), eq(canvas.version, row.version)))
          .returning();
        if (!updated) throw new CanvasError("CONFLICT");
        return { row: updated, to: await audience(tx, updated) };
      });
      events.publish(outcome.to, topics.canvases);
      // Whoever has the board open reads the new title: it is part of what a load brings.
      hub.broadcast(canvasId, { type: "reload" });
      return { id: outcome.row.id, title: outcome.row.title, version: outcome.row.version };
    },

    async remove(actor: ActiveActor, canvasId: string) {
      const to = await db.transaction(async (tx) => {
        const { row, role } = await load(tx, actor, canvasId, true);
        needManage(role);
        const people = await audience(tx, row);
        await tx.delete(canvas).where(eq(canvas.id, row.id));
        return people;
      });
      // Whoever has it open is sent back to the list: opening it again finds nothing.
      hub.refresh(canvasId);
      events.publish(to, topics.canvases);
      return { ok: true };
    },

    /** The visibility and one page of the people a canvas is shared with, by name. */
    async readSharing(actor: ActiveActor, canvasId: string, input: PageInput = {}) {
      const { row, role } = await load(db, actor, canvasId);
      needManage(role);
      const k = keyset(
        [
          { expr: user.name, type: "text" },
          { expr: user.id, type: "text" },
        ],
        "asc",
        input,
      );
      const page = k.page(
        await db
          .select({
            userId: canvasShare.userId,
            name: user.name,
            role: canvasShare.role,
            cursorKey: k.key,
          })
          .from(canvasShare)
          .innerJoin(user, eq(user.id, canvasShare.userId))
          .where(and(eq(canvasShare.canvasId, row.id), k.after))
          .orderBy(...k.orderBy)
          .limit(k.limit),
      );
      const lines = await deps.people?.lines(page.items.map((p) => p.userId));
      return {
        visibility: row.visibility,
        teamRole: row.teamRole,
        version: row.version,
        people: {
          items: page.items.map((p) => ({
            userId: p.userId,
            name: p.name,
            role: p.role,
            avatar: lines?.get(p.userId)?.avatar ?? null,
            title: lines?.get(p.userId)?.title ?? "",
          })),
          nextCursor: page.nextCursor,
        },
      };
    },

    /**
     * Sets who the canvas is shared with. `people` takes the whole list with a role each; `private` and `team` delete the list. Everyone who
     * has the board open is sent to open it again, so each gets the role they have now.
     */
    async setSharing(
      actor: ActiveActor,
      canvasId: string,
      input: {
        expectedVersion: number;
        visibility: CanvasVisibility;
        teamRole?: CanvasShareRole;
        people?: readonly { userId: string; role: CanvasShareRole }[];
      },
    ) {
      if (!CANVAS_VISIBILITIES.includes(input.visibility)) throw new CanvasError("INVALID");
      const outcome = await db.transaction(async (tx) => {
        const { row, role } = await load(tx, actor, canvasId, true);
        needManage(role);
        if (row.version !== input.expectedVersion) throw new CanvasError("CONFLICT");
        const people = new Map<string, CanvasShareRole>();
        for (const p of input.people ?? []) {
          if (!CANVAS_SHARE_ROLES.includes(p.role)) throw new CanvasError("INVALID");
          if (p.userId !== row.ownerUserId) people.set(p.userId, p.role);
        }
        const ids = [...people.keys()];
        if (input.visibility === "people") {
          if (!ids.length) throw new CanvasError("INVALID", "Pick at least one person.");
          if (ids.length > CANVAS_LIMITS.sharedPeople)
            throw new CanvasError(
              "INVALID",
              `A canvas is shared with at most ${CANVAS_LIMITS.sharedPeople} people.`,
            );
          const found = await tx
            .select({ id: workspaceMember.userId })
            .from(workspaceMember)
            .innerJoin(membership, eq(membership.userId, workspaceMember.userId))
            .where(
              and(
                eq(workspaceMember.workspaceId, row.workspaceId),
                eq(workspaceMember.status, "active"),
                eq(membership.status, "active"),
                inArray(workspaceMember.userId, ids),
              ),
            );
          if (found.length !== ids.length)
            throw new CanvasError(
              "INVALID",
              "Everyone on the list must be a member of this workspace.",
            );
        } else if (ids.length) {
          throw new CanvasError("INVALID", "Only a canvas shared with some people has a list.");
        }
        const before = await audience(tx, row);
        const [updated] = await tx
          .update(canvas)
          .set({
            visibility: input.visibility,
            teamRole: input.teamRole ?? row.teamRole,
            version: sql`${canvas.version} + 1`,
            updatedAt: new Date(),
          })
          .where(and(eq(canvas.id, row.id), eq(canvas.version, row.version)))
          .returning();
        if (!updated) throw new CanvasError("CONFLICT");
        await tx
          .delete(canvasShare)
          .where(
            ids.length
              ? and(eq(canvasShare.canvasId, row.id), notInArray(canvasShare.userId, ids))
              : eq(canvasShare.canvasId, row.id),
          );
        for (const [userId, shareRole] of people)
          await tx
            .insert(canvasShare)
            .values({
              canvasId: row.id,
              userId,
              role: shareRole,
              grantedByUserId: actor.userId,
              workspaceId: row.workspaceId,
            })
            .onConflictDoUpdate({
              target: [canvasShare.canvasId, canvasShare.userId],
              set: { role: shareRole },
            });
        return { row: updated, to: new Set([...before, ...(await audience(tx, updated))]) };
      });
      hub.refresh(canvasId);
      events.publish(outcome.to, topics.canvases);
      return {
        visibility: outcome.row.visibility,
        teamRole: outcome.row.teamRole,
        version: outcome.row.version,
      };
    },

    /**
     * Saves one change of a person who has the board open and returns it with the `seq` it got. Anything the person may not do, or that
     * would break a limit or the shape of the board, is refused and nothing is saved.
     */
    async apply(
      actor: ActiveActor,
      canvasId: string,
      msg: SavedMessage,
    ): Promise<{ seq: number; change: CanvasChange }> {
      // A move while dragging is only shown to the others; the socket never hands it here.
      if (msg.type === "node.move" && !msg.final) throw new CanvasError("INVALID");
      const outcome = await db.transaction(async (tx) => {
        // The bump comes first: it locks the board, so this change sees the last one's rows, and `seq` is in commit order.
        const [bumped] = await tx
          .update(canvas)
          .set({ seq: sql`${canvas.seq} + 1` })
          .where(eq(canvas.id, canvasId))
          .returning({ seq: canvas.seq });
        if (!bumped) throw new AccessError("NOT_FOUND");
        const { role } = await load(tx, actor, canvasId);
        needEdit(role);
        const change = await changeOf(tx, actor, canvasId, msg);
        await tx.update(canvas).set({ updatedAt: new Date() }).where(eq(canvas.id, canvasId));
        return { seq: bumped.seq, change };
      });
      hub.broadcast(canvasId, {
        type: "change",
        seq: outcome.seq,
        by: actor.userId,
        change: outcome.change,
      });
      return outcome;
    },

    /** Stores a picture dropped on the board. The bytes are kept like a chat's pictures: once, by their hash, for good. */
    async addAsset(
      actor: ActiveActor,
      canvasId: string,
      input: { name: string; mimeType: string; dataBase64: string },
    ) {
      const { row, role } = await load(db, actor, canvasId);
      needEdit(role);
      if (!isImageType(input.mimeType))
        throw new CanvasError("INVALID", "Only pictures can be dropped for now.");
      const data = Buffer.from(input.dataBase64, "base64");
      if (!data.length || data.length > Math.min(MAX_IMAGE_BYTES, CANVAS_LIMITS.assetBytes))
        throw new CanvasError("TOO_LARGE");
      if (sniffImage(data) !== input.mimeType)
        throw new CanvasError("INVALID", "That file is not the picture it says it is.");
      const { rel } = await saveImage(actor.userId, data, input.mimeType);
      const [asset] = await db
        .insert(canvasAsset)
        .values({
          canvasId: row.id,
          ownerUserId: actor.userId,
          name: input.name.replace(/[\\/\0]/g, "_").slice(0, 200) || "image",
          mimeType: input.mimeType,
          size: data.length,
          path: rel,
        })
        .returning();
      return { id: asset!.id, name: asset!.name, mimeType: asset!.mimeType, size: asset!.size };
    },

    /**
     * Prepares the next message of a chat node: fresh attachments (and memory ids) for what is wired into it, for the person who sends.
     * `skip` names the wired nodes this one message leaves out. The sources stay on the board.
     */
    async sendContext(
      actor: ActiveActor,
      canvasId: string,
      chatNodeId: string,
      skip: readonly string[] = [],
    ) {
      await load(db, actor, canvasId);
      const [chat] = await db
        .select({ kind: canvasNode.kind })
        .from(canvasNode)
        .where(and(eq(canvasNode.id, chatNodeId), eq(canvasNode.canvasId, canvasId)));
      if (chat?.kind !== "chat")
        throw new CanvasError("INVALID", "That is not a chat on this canvas.");
      return buildSendContext(db, deps, actor, canvasId, chatNodeId, skip);
    },

    /** The stored file of an asset, for whoever may see the board. */
    async assetFile(actor: ActiveActor, canvasId: string, assetId: string) {
      const { row } = await load(db, actor, canvasId);
      const [asset] = await db
        .select()
        .from(canvasAsset)
        .where(and(eq(canvasAsset.id, assetId), eq(canvasAsset.canvasId, row.id)));
      if (!asset) throw new AccessError("NOT_FOUND");
      return { path: imagePath(asset.path), mimeType: asset.mimeType, name: asset.name };
    },
  };
}
export type Canvases = ReturnType<typeof createCanvases>;

type Tx = Pick<Database, "select" | "insert" | "update" | "delete">;
/** The messages that change the board: everything but cursor, selection and who is typing. */
export type SavedMessage = Exclude<CanvasClientMessage, { type: "cursor" | "select" | "editing" }>;

/** Applies one message to the rows and says what changed. Throws a `CanvasError` for anything the board must not hold. */
async function changeOf(
  tx: Tx,
  actor: ActiveActor,
  canvasId: string,
  msg: SavedMessage,
): Promise<CanvasChange> {
  const who = actor.userId;
  switch (msg.type) {
    case "node.put": {
      const n = msg.node;
      const data = n.data ?? {};
      if (isRefKind(n.kind) && !n.refId)
        throw new CanvasError("INVALID", `A ${n.kind} node points at something.`);
      if (n.kind === "frame" && n.parentId)
        throw new CanvasError("INVALID", "A frame cannot sit in another frame.");
      checkNodeData(n.kind, data);
      const [existing] = await tx
        .select({ id: canvasNode.id, canvasId: canvasNode.canvasId, kind: canvasNode.kind })
        .from(canvasNode)
        .where(eq(canvasNode.id, n.id));
      if (existing && (existing.canvasId !== canvasId || existing.kind !== n.kind))
        throw new CanvasError("INVALID", "That node cannot be changed this way.");
      if (!existing) {
        const [{ count } = { count: 0 }] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(canvasNode)
          .where(eq(canvasNode.canvasId, canvasId));
        if (count >= CANVAS_LIMITS.nodes)
          throw new CanvasError("LIMIT", `A canvas holds at most ${CANVAS_LIMITS.nodes} nodes.`);
      }
      if (n.parentId) {
        const [parent] = await tx
          .select({ kind: canvasNode.kind })
          .from(canvasNode)
          .where(and(eq(canvasNode.id, n.parentId), eq(canvasNode.canvasId, canvasId)));
        if (parent?.kind !== "frame")
          throw new CanvasError("INVALID", "A node can only sit in a frame of its canvas.");
      }
      if (n.kind === "image" && typeof data.assetId === "string") {
        const [asset] = await tx
          .select({ id: canvasAsset.id })
          .from(canvasAsset)
          .where(and(eq(canvasAsset.id, data.assetId), eq(canvasAsset.canvasId, canvasId)));
        if (!asset) throw new CanvasError("INVALID", "That picture is not on this canvas.");
      }
      const values = {
        canvasId,
        kind: n.kind,
        refId: n.refId,
        x: n.x,
        y: n.y,
        w: n.w,
        h: n.h,
        z: n.z,
        parentId: n.parentId,
        updatedByUserId: who,
        updatedAt: new Date(),
      };
      const [row] = await tx
        .insert(canvasNode)
        .values({ id: n.id, ...values, data })
        .onConflictDoUpdate({
          target: canvasNode.id,
          set: {
            ...values,
            ...(n.data ? { data: n.data } : {}),
            rev: sql`${canvasNode.rev} + 1`,
          },
          setWhere: and(eq(canvasNode.canvasId, canvasId), eq(canvasNode.kind, n.kind)),
        })
        .returning();
      if (!row) throw new CanvasError("INVALID", "That node cannot be changed this way.");
      return { op: "node.put", node: nodeRow(row) };
    }
    case "node.move": {
      const moves: { id: string; x: number; y: number; rev: number }[] = [];
      for (const m of msg.moves) {
        const [row] = await tx
          .update(canvasNode)
          .set({
            x: m.x,
            y: m.y,
            rev: sql`${canvasNode.rev} + 1`,
            updatedByUserId: who,
            updatedAt: new Date(),
          })
          .where(and(eq(canvasNode.id, m.id), eq(canvasNode.canvasId, canvasId)))
          .returning({ rev: canvasNode.rev });
        if (row) moves.push({ ...m, rev: row.rev });
      }
      if (!moves.length) throw new CanvasError("INVALID", "Those nodes are not on this canvas.");
      return { op: "node.move", moves };
    }
    case "node.remove": {
      const ids = [...new Set(msg.ids)];
      const gone = await tx
        .select({ id: canvasNode.id })
        .from(canvasNode)
        .where(and(inArray(canvasNode.id, ids), eq(canvasNode.canvasId, canvasId)));
      const goneIds = gone.map((g) => g.id);
      if (!goneIds.length) return { op: "node.remove", ids: [], edgeIds: [] };
      // The wires of a removed node go with it (the database cascades); the clients are told which, so they drop them too.
      const wires = await tx
        .select({ id: canvasEdge.id })
        .from(canvasEdge)
        .where(
          and(
            eq(canvasEdge.canvasId, canvasId),
            or(inArray(canvasEdge.source, goneIds), inArray(canvasEdge.target, goneIds)),
          ),
        );
      // What sat in a removed frame is freed in place.
      await tx
        .update(canvasNode)
        .set({ parentId: null, rev: sql`${canvasNode.rev} + 1` })
        .where(and(eq(canvasNode.canvasId, canvasId), inArray(canvasNode.parentId, goneIds)));
      await tx
        .delete(canvasNode)
        .where(and(inArray(canvasNode.id, goneIds), eq(canvasNode.canvasId, canvasId)));
      return { op: "node.remove", ids: goneIds, edgeIds: wires.map((w) => w.id) };
    }
    case "edge.put": {
      const e = msg.edge;
      if (e.source === e.target)
        throw new CanvasError("INVALID", "A wire joins two different nodes.");
      const ends = await tx
        .select({ id: canvasNode.id, kind: canvasNode.kind })
        .from(canvasNode)
        .where(
          and(inArray(canvasNode.id, [e.source, e.target]), eq(canvasNode.canvasId, canvasId)),
        );
      const from = ends.find((n) => n.id === e.source);
      const to = ends.find((n) => n.id === e.target);
      if (!from || !to) throw new CanvasError("INVALID", "A wire joins two nodes of this canvas.");
      // The board decides what a wire means, from the two kinds it joins, not the client.
      const kind = wireKind(from.kind, to.kind);
      if (!kind) throw new CanvasError("INVALID", "Those two cannot be wired together.");
      const [existing] = await tx
        .select({ id: canvasEdge.id, canvasId: canvasEdge.canvasId })
        .from(canvasEdge)
        .where(eq(canvasEdge.id, e.id));
      if (existing && existing.canvasId !== canvasId) throw new CanvasError("INVALID");
      if (!existing) {
        const [{ count } = { count: 0 }] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(canvasEdge)
          .where(eq(canvasEdge.canvasId, canvasId));
        if (count >= CANVAS_LIMITS.edges)
          throw new CanvasError("LIMIT", `A canvas holds at most ${CANVAS_LIMITS.edges} wires.`);
      }
      if (bytes(e.data) > CANVAS_LIMITS.dataBytes) throw new CanvasError("TOO_LARGE");
      const values = {
        canvasId,
        source: e.source,
        sourceHandle: e.sourceHandle,
        target: e.target,
        targetHandle: e.targetHandle,
        kind,
      };
      const [row] = await tx
        .insert(canvasEdge)
        .values({ id: e.id, ...values, data: e.data ?? {} })
        .onConflictDoUpdate({
          target: canvasEdge.id,
          set: { ...values, ...(e.data ? { data: e.data } : {}) },
          setWhere: eq(canvasEdge.canvasId, canvasId),
        })
        .returning();
      if (!row) throw new CanvasError("INVALID");
      return { op: "edge.put", edge: edgeRow(row) };
    }
    case "edge.remove": {
      const removed = await tx
        .delete(canvasEdge)
        .where(and(inArray(canvasEdge.id, msg.ids), eq(canvasEdge.canvasId, canvasId)))
        .returning({ id: canvasEdge.id });
      return { op: "edge.remove", ids: removed.map((r) => r.id) };
    }
  }
}
