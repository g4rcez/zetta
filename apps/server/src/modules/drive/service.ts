/**
 * The workspace drive (plans/035, phase a): a tree of folders and files that people and bots share. A file is an artifact (its bytes, its
 * quota, its viewers); a node says where it sits and who sees it. The rules:
 *
 *  - A node is seen by its owner, by everyone in the workspace when it is `workspace`, and by the people in `drive_share` when it is
 *    `people`. Only the owner changes a node, and only the owner sees the trash.
 *  - A name is one per folder for one person's nodes, whatever its case. A name never holds a slash.
 *  - A folder never goes under itself, and the tree is at most `MAX_DEPTH` deep.
 *  - Sharing a folder shares what is in it, and what is added later takes the folder's visibility and people.
 *  - Deleting is soft and covers everything under the node; restoring undoes exactly that delete.
 */
import { topics } from "@zetta/core/live-topics";
import type { Database } from "@zetta/db";
import {
  and,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from "@zetta/db/query";
import { artifact } from "@zetta/db/schema/artifacts";
import { user } from "@zetta/db/schema/auth";
import {
  DRIVE_NAME_MAX,
  DRIVE_VISIBILITIES,
  driveDoc,
  driveNode,
  driveShare,
  type DriveRole,
  type DriveVisibility,
} from "@zetta/db/schema/drive";
import { workspaceMember } from "@zetta/db/schema/workspaces";
import { membership } from "@zetta/db/schema/identity";
import { ArtifactFileError } from "../artifacts/storage";
import type { ArtifactStore } from "../artifacts/store";
import { events } from "../events/bus";
import { audit } from "../features/audit";
import { AccessError, type ActiveActor } from "../identity/access";
import { keyset, type PageInput } from "../pagination";

export { DRIVE_NAME_MAX, DRIVE_VISIBILITIES };

/** The deepest a tree goes, counting the top as depth 1. It bounds every walk up or down the tree. */
export const MAX_DEPTH = 32;
/** The most people one node is shared with. */
export const SHARE_LIMIT = 50;
/** A text file a bot writes is at most this long, in characters (the artifact's own inline limit is in bytes). */
export const WRITE_TEXT_MAX = 200_000;

/** The drive cannot do that: the name is not valid, it is taken, the folder would go under itself, ... Never a lookup that failed. */
export class DriveError extends Error {
  constructor(
    readonly code:
      | "BAD_NAME"
      | "NAME_TAKEN"
      | "NOT_FOLDER"
      | "CYCLE"
      | "TOO_DEEP"
      | "NOT_DELETED"
      | "BAD_SHARE"
      | "NOT_FILE"
      | "TOO_LARGE"
      | "QUOTA"
      | "INVALID",
    message: string,
  ) {
    super(message);
  }
}

/** A name as it is stored: trimmed, no slash, no control character, not a dot name, within the limit. */
export function cleanName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.normalize("NFC").trim() : "";
  if (
    !name ||
    name.length > DRIVE_NAME_MAX ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f]/.test(name)
  )
    throw new DriveError(
      "BAD_NAME",
      `A name has 1 to ${DRIVE_NAME_MAX} characters, with no slash or control character.`,
    );
  return name;
}

type Node = typeof driveNode.$inferSelect;
export type DriveFilters = {
  /** The folder to list. Absent or null: the top. */
  parentId?: string | null | undefined;
  /** Part of a name, across every folder the person can see. */
  q?: string | undefined;
  /** The person's own deleted nodes. */
  trash?: boolean | undefined;
};

const likeOf = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;
const isUnique = (e: unknown) => {
  const code = (e as { code?: string; cause?: { code?: string } } | null) ?? {};
  return code.code === "23505" || code.cause?.code === "23505";
};

export function createDrive(
  db: Database,
  deps: { artifacts: Pick<ArtifactStore, "upload" | "publish" | "remove" | "pathOf"> },
) {
  const { artifacts } = deps;
  /** Set by the documents module: a write to a document goes in as an edit (so people typing in it keep theirs), not over the file. */
  let docWriter: ((a: ActiveActor, node: Node, text: string) => Promise<boolean>) | undefined;
  /** Told after every change of the tree or of who sees what: the open documents check their sockets again. */
  let afterChange: (() => void) | undefined;

  /** What the person may see: their own, the workspace's, and what was shared with them. */
  const visibleTo = (a: ActiveActor): SQL =>
    or(
      eq(driveNode.ownerUserId, a.userId),
      eq(driveNode.visibility, "workspace"),
      and(
        eq(driveNode.visibility, "people"),
        sql`exists (select 1 from ${driveShare} where ${driveShare.nodeId} = ${driveNode.id} and ${driveShare.userId} = ${a.userId})`,
      ),
    )!;

  /** Who hears of a change: the owner, and everyone who sees the node (the workspace, or the people it is shared with). */
  async function audience(node: Pick<Node, "id" | "ownerUserId" | "visibility" | "workspaceId">) {
    const ids = new Set([node.ownerUserId]);
    if (node.visibility === "workspace") {
      const members = await db
        .select({ id: workspaceMember.userId })
        .from(workspaceMember)
        .where(
          and(
            eq(workspaceMember.workspaceId, node.workspaceId),
            eq(workspaceMember.status, "active"),
          ),
        );
      for (const m of members) ids.add(m.id);
    } else if (node.visibility === "people") {
      const shared = await db
        .select({ id: driveShare.userId })
        .from(driveShare)
        .where(eq(driveShare.nodeId, node.id));
      for (const s of shared) ids.add(s.id);
    }
    return [...ids];
  }
  const changed = async (node: Node) => {
    afterChange?.();
    events.publish(await audience(node).catch(() => [node.ownerUserId]), topics.drive);
  };
  /** What a row is, for the page: a folder, a file, or a document edited together. */
  const format = sql<
    "folder" | "file" | "document"
  >`(case when ${driveNode.kind} = 'folder' then 'folder' when exists (select 1 from ${driveDoc} where ${driveDoc.nodeId} = ${driveNode.id}) then 'document' else 'file' end)`;

  const note = (a: ActiveActor, subjectId: string, detail: string) =>
    audit(db, a.userId, { kind: "drive", outcome: "ok", subjectId, detail });

  /** A node the person can see (live, or in their own trash when `deleted`), or not found: never a hint that it exists. */
  async function seen(a: ActiveActor, id: string, deleted = false): Promise<Node> {
    const [row] = await db
      .select()
      .from(driveNode)
      .where(
        and(
          eq(driveNode.id, id),
          deleted
            ? and(isNotNull(driveNode.deletedAt), eq(driveNode.ownerUserId, a.userId))
            : and(isNull(driveNode.deletedAt), visibleTo(a)),
        ),
      );
    if (!row) throw new AccessError("NOT_FOUND");
    return row;
  }
  /** A node the person owns (and so may change). */
  async function owned(a: ActiveActor, id: string, deleted = false): Promise<Node> {
    const row = await seen(a, id, deleted);
    if (row.ownerUserId !== a.userId) throw new AccessError("NOT_FOUND");
    return row;
  }
  /** The folder a new node goes in: one the person owns, live. Null is the top. */
  async function folderFor(a: ActiveActor, parentId: string | null | undefined) {
    if (!parentId) return null;
    const parent = await owned(a, parentId);
    if (parent.kind !== "folder")
      throw new DriveError("NOT_FOLDER", "That is a file, not a folder.");
    return parent;
  }

  /** How many folders deep a node is (the top is 0): its ancestors, counted. */
  async function depthOf(id: string | null): Promise<number> {
    if (!id) return 0;
    const r = await db.execute(sql`
      with recursive up(id, parent_id, d) as (
        select id, parent_id, 1 from ${driveNode} where id = ${id}
        union all
        select n.id, n.parent_id, up.d + 1 from ${driveNode} n join up on n.id = up.parent_id where up.d < ${MAX_DEPTH + 1}
      ) select max(d)::int as d from up`);
    return (r.rows as { d: number | null }[])[0]?.d ?? 0;
  }
  /** The ids of a node and everything under it. */
  /** `where` is raw SQL over the alias `n` (a node under another): `sql`n.deleted_at is null``. */
  async function subtree(id: string, where: SQL = sql`true`): Promise<string[]> {
    const r = await db.execute(sql`
      with recursive down(id) as (
        select id from ${driveNode} where id = ${id}
        union all
        select n.id from ${driveNode} n join down on n.parent_id = down.id where ${where}
      ) select id from down`);
    return (r.rows as { id: string }[]).map((x) => x.id);
  }
  /** How many levels a node's own subtree has, itself included. */
  async function heightOf(id: string): Promise<number> {
    const r = await db.execute(sql`
      with recursive down(id, h) as (
        select id, 1 from ${driveNode} where id = ${id}
        union all
        select n.id, down.h + 1 from ${driveNode} n join down on n.parent_id = down.id where down.h < ${MAX_DEPTH + 1}
      ) select max(h)::int as h from down`);
    return (r.rows as { h: number | null }[])[0]?.h ?? 1;
  }
  /** Whether `id` is `of` itself or one of its ancestors: a folder moved there would go under itself. */
  async function isAncestorOrSelf(id: string, of: string): Promise<boolean> {
    const r = await db.execute(sql`
      with recursive up(id, parent_id, d) as (
        select id, parent_id, 1 from ${driveNode} where id = ${of}
        union all
        select n.id, n.parent_id, up.d + 1 from ${driveNode} n join up on n.id = up.parent_id where up.d <= ${MAX_DEPTH + 1}
      ) select 1 as x from up where id = ${id} limit 1`);
    return r.rows.length > 0;
  }

  /** Whether the person already has a live node of that name in that folder (other than `except`). */
  async function taken(a: ActiveActor, parentId: string | null, name: string, except?: string) {
    const [row] = await db
      .select({ id: driveNode.id })
      .from(driveNode)
      .where(
        and(
          eq(driveNode.ownerUserId, a.userId),
          parentId ? eq(driveNode.parentId, parentId) : isNull(driveNode.parentId),
          isNull(driveNode.deletedAt),
          sql`lower(${driveNode.name}) = lower(${name})`,
          except ? sql`${driveNode.id} <> ${except}` : undefined,
        ),
      )
      .limit(1);
    return Boolean(row);
  }
  const NAME_TAKEN = (name: string) =>
    new DriveError("NAME_TAKEN", `There is already something called “${name}” in this folder.`);

  /** A new node's visibility and people: the folder's it goes into, else private. */
  async function inheritFrom(parent: Node | null) {
    if (!parent || parent.visibility === "private")
      return {
        visibility: "private" as DriveVisibility,
        people: [] as { userId: string; role: DriveRole }[],
      };
    const people =
      parent.visibility === "people"
        ? await db
            .select({ userId: driveShare.userId, role: driveShare.role })
            .from(driveShare)
            .where(eq(driveShare.nodeId, parent.id))
        : [];
    return { visibility: parent.visibility, people };
  }

  async function insertNode(
    a: ActiveActor,
    v: {
      parent: Node | null;
      kind: "folder" | "file";
      name: string;
      artifactId?: string;
      sizeBytes?: number;
    },
  ): Promise<Node> {
    if ((await depthOf(v.parent?.id ?? null)) >= MAX_DEPTH)
      throw new DriveError("TOO_DEEP", `Folders go at most ${MAX_DEPTH} levels deep.`);
    const { visibility, people } = await inheritFrom(v.parent);
    try {
      return await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(driveNode)
          .values({
            parentId: v.parent?.id ?? null,
            kind: v.kind,
            name: v.name,
            ownerUserId: a.userId,
            visibility,
            artifactId: v.artifactId ?? null,
            sizeBytes: v.sizeBytes ?? 0,
          })
          .returning();
        if (people.length)
          await tx
            .insert(driveShare)
            .values(people.map((p) => ({ nodeId: row!.id, userId: p.userId, role: p.role })));
        return row!;
      });
    } catch (e) {
      if (isUnique(e)) throw NAME_TAKEN(v.name);
      throw e;
    }
  }

  return {
    /** Whether the person already has a node of that name in that folder. */
    async nameTaken(a: ActiveActor, parentId: string | null, name: string) {
      return taken(a, parentId, cleanName(name));
    },

    /** The documents module plugs in here (it needs this service, so it is given to it after). */
    useDocs(hooks: {
      write: (a: ActiveActor, node: Node, text: string) => Promise<boolean>;
      changed: () => void;
    }) {
      docWriter = hooks.write;
      afterChange = hooks.changed;
    },

    /**
     * One page of a folder (folders first, then by name), of a search across everything the person sees, or of their own trash (the
     * nodes that were deleted, not what was under them).
     */
    async list(a: ActiveActor, f: DriveFilters = {}, input: PageInput = {}) {
      const q = f.q?.trim();
      if (f.trash) {
        const k = keyset(
          [
            { expr: driveNode.deletedAt, type: "timestamptz" },
            { expr: driveNode.id, type: "uuid" },
          ],
          "desc",
          input,
          "trash",
        );
        const parent = sql`(select p.deleted_at from ${driveNode} p where p.id = ${driveNode.parentId})`;
        const rows = await db
          .select({
            ...getTableColumns(driveNode),
            mimeType: artifact.mimeType,
            artifactKind: artifact.kind,
            format,
            ownerName: user.name,
            cursorKey: k.key,
          })
          .from(driveNode)
          .leftJoin(artifact, eq(artifact.id, driveNode.artifactId))
          .innerJoin(user, eq(user.id, driveNode.ownerUserId))
          .where(
            and(
              eq(driveNode.ownerUserId, a.userId),
              isNotNull(driveNode.deletedAt),
              // The top of a deleted tree: its parent is gone, or was not deleted with it.
              sql`${parent} is distinct from ${driveNode.deletedAt}`,
              q ? sql`${driveNode.name} ilike ${likeOf(q)}` : undefined,
              k.after,
            ),
          )
          .orderBy(...k.orderBy)
          .limit(k.limit);
        return k.page(rows);
      }
      if (f.parentId) await seen(a, f.parentId);
      const k = keyset(
        [
          { expr: sql`(case when ${driveNode.kind} = 'folder' then 0 else 1 end)`, type: "int" },
          { expr: sql`lower(${driveNode.name})`, type: "text" },
          { expr: driveNode.id, type: "uuid" },
        ],
        "asc",
        input,
        q ? "search" : "folder",
      );
      const rows = await db
        .select({
          ...getTableColumns(driveNode),
          mimeType: artifact.mimeType,
          artifactKind: artifact.kind,
          format,
          ownerName: user.name,
          cursorKey: k.key,
        })
        .from(driveNode)
        .leftJoin(artifact, eq(artifact.id, driveNode.artifactId))
        .innerJoin(user, eq(user.id, driveNode.ownerUserId))
        .where(
          and(
            isNull(driveNode.deletedAt),
            visibleTo(a),
            q
              ? sql`${driveNode.name} ilike ${likeOf(q)}`
              : f.parentId
                ? eq(driveNode.parentId, f.parentId)
                : isNull(driveNode.parentId),
            k.after,
          ),
        )
        .orderBy(...k.orderBy)
        .limit(k.limit);
      return k.page(rows);
    },

    /** One node, the folders above it that the person can see (the top first), and who it is shared with when it is theirs. */
    async get(a: ActiveActor, id: string, deleted = false) {
      const node = await seen(a, id, deleted);
      const r = await db.execute(sql`
        with recursive up(id, parent_id, d) as (
          select id, parent_id, 1 from ${driveNode} where id = ${node.parentId}
          union all
          select n.id, n.parent_id, up.d + 1 from ${driveNode} n join up on n.id = up.parent_id where up.d <= ${MAX_DEPTH}
        ) select id from up order by d desc`);
      const chain = (r.rows as { id: string }[]).map((x) => x.id);
      const path = chain.length
        ? await db
            .select({ id: driveNode.id, name: driveNode.name })
            .from(driveNode)
            .where(and(inArray(driveNode.id, chain), isNull(driveNode.deletedAt), visibleTo(a)))
        : [];
      const [file] = node.artifactId
        ? await db
            .select({ mimeType: artifact.mimeType, artifactKind: artifact.kind })
            .from(artifact)
            .where(eq(artifact.id, node.artifactId))
        : [];
      const people =
        node.ownerUserId === a.userId && node.visibility === "people"
          ? (
              await db
                .select({ id: driveShare.userId, name: user.name, role: driveShare.role })
                .from(driveShare)
                .innerJoin(user, eq(user.id, driveShare.userId))
                .where(eq(driveShare.nodeId, node.id))
            ).map((p) => ({ id: p.id, name: p.name, role: p.role }))
          : [];
      const [{ f } = { f: "file" as const }] = await db
        .select({ f: format })
        .from(driveNode)
        .where(eq(driveNode.id, node.id));
      return {
        node: {
          ...node,
          mimeType: file?.mimeType ?? null,
          artifactKind: file?.artifactKind ?? null,
          format: f,
        },
        path: chain.map((x) => path.find((p) => p.id === x)).filter((p) => p !== undefined),
        people,
      };
    },

    async createFolder(a: ActiveActor, v: { parentId?: string | null; name: string }) {
      const name = cleanName(v.name);
      const parent = await folderFor(a, v.parentId);
      if (await taken(a, parent?.id ?? null, name)) throw NAME_TAKEN(name);
      const row = await insertNode(a, { parent, kind: "folder", name });
      await note(a, row.id, "folder");
      await changed(row);
      return row;
    },

    /** A file a person uploaded. The quota is the artifacts' own. */
    async uploadFile(
      a: ActiveActor,
      v: {
        parentId?: string | null;
        fileName: string;
        mimeType?: string | undefined;
        body: ReadableStream<Uint8Array>;
      },
    ) {
      const name = cleanName(v.fileName);
      const parent = await folderFor(a, v.parentId);
      if (await taken(a, parent?.id ?? null, name)) throw NAME_TAKEN(name);
      const file = await storeFile(() =>
        artifacts.upload(a, {
          title: name,
          fileName: name,
          mimeType: v.mimeType,
          body: v.body,
        }),
      );
      try {
        const row = await insertNode(a, {
          parent,
          kind: "file",
          name,
          artifactId: file.id,
          sizeBytes: file.size,
        });
        await note(a, row.id, "upload");
        await changed(row);
        return row;
      } catch (e) {
        await artifacts.remove(a, file.id).catch(() => undefined);
        throw e;
      }
    },

    /**
     * A text file written by a bot (or an app): a new file, or the new content of the person's file of that name in that folder. The
     * old content is removed with its artifact when nothing else points at it.
     */
    async writeText(
      a: ActiveActor,
      v: { parentId?: string | null; name: string; content: string; botId?: string | null },
    ) {
      const name = cleanName(v.name);
      if (v.content.length > WRITE_TEXT_MAX)
        throw new DriveError(
          "TOO_LARGE",
          `A file written this way has at most ${WRITE_TEXT_MAX} characters.`,
        );
      const parent = await folderFor(a, v.parentId);
      const [same] = await db
        .select()
        .from(driveNode)
        .where(
          and(
            eq(driveNode.ownerUserId, a.userId),
            parent ? eq(driveNode.parentId, parent.id) : isNull(driveNode.parentId),
            isNull(driveNode.deletedAt),
            sql`lower(${driveNode.name}) = lower(${name})`,
          ),
        );
      if (same && same.kind !== "file") throw new DriveError("NOT_FILE", "A folder has that name.");
      // A document is written as an edit on top of what people typed, never over the file.
      if (same && docWriter && (await docWriter(a, same, v.content)))
        return { node: same, created: false };
      const file = await storeFile(() =>
        artifacts.publish(
          a,
          { title: name, fileName: name, source: { content: v.content } },
          { botId: v.botId ?? null },
        ),
      );
      if (same) {
        const old = same.artifactId;
        const [row] = await db
          .update(driveNode)
          .set({ artifactId: file.id, sizeBytes: file.size, updatedAt: new Date() })
          .where(eq(driveNode.id, same.id))
          .returning();
        if (old && old !== file.id) await artifacts.remove(a, old).catch(() => undefined);
        await note(a, same.id, "write");
        await changed(row!);
        return { node: row!, created: false };
      }
      try {
        const row = await insertNode(a, {
          parent,
          kind: "file",
          name,
          artifactId: file.id,
          sizeBytes: file.size,
        });
        await note(a, row.id, "write");
        await changed(row);
        return { node: row, created: true };
      } catch (e) {
        await artifacts.remove(a, file.id).catch(() => undefined);
        throw e;
      }
    },

    async rename(a: ActiveActor, id: string, rawName: string) {
      const node = await owned(a, id);
      const name = cleanName(rawName);
      if (await taken(a, node.parentId, name, node.id)) throw NAME_TAKEN(name);
      try {
        const [row] = await db
          .update(driveNode)
          .set({ name, updatedAt: new Date() })
          .where(eq(driveNode.id, node.id))
          .returning();
        await note(a, node.id, "rename");
        await changed(row!);
        return row!;
      } catch (e) {
        if (isUnique(e)) throw NAME_TAKEN(name);
        throw e;
      }
    },

    /** Moves a node into another folder of the person's (null: the top). A folder never goes under itself. */
    async move(a: ActiveActor, id: string, parentId: string | null) {
      const node = await owned(a, id);
      const parent = await folderFor(a, parentId);
      if (parent && node.kind === "folder" && (await isAncestorOrSelf(node.id, parent.id)))
        throw new DriveError("CYCLE", "A folder cannot go inside itself.");
      if (await taken(a, parent?.id ?? null, node.name, node.id)) throw NAME_TAKEN(node.name);
      const below = await heightOf(node.id);
      if ((await depthOf(parent?.id ?? null)) + below > MAX_DEPTH)
        throw new DriveError("TOO_DEEP", `Folders go at most ${MAX_DEPTH} levels deep.`);
      try {
        const [row] = await db
          .update(driveNode)
          .set({ parentId: parent?.id ?? null, updatedAt: new Date() })
          .where(eq(driveNode.id, node.id))
          .returning();
        await note(a, node.id, "move");
        await changed(row!);
        return row!;
      } catch (e) {
        if (isUnique(e)) throw NAME_TAKEN(node.name);
        throw e;
      }
    },

    /** Moves a node and what is under it to the trash. Returns how many nodes. */
    async remove(a: ActiveActor, id: string) {
      const node = await owned(a, id);
      const ids = await subtree(node.id, sql`n.deleted_at is null`);
      // The moment of a delete is what ties a tree together when it is restored, so it must not be one that something under the node
      // was deleted at before (two deletes in one millisecond): it moves on until it is free.
      const everything = await subtree(node.id);
      let at = new Date();
      while (
        (
          await db
            .select({ id: driveNode.id })
            .from(driveNode)
            .where(and(inArray(driveNode.id, everything), eq(driveNode.deletedAt, at)))
            .limit(1)
        ).length
      )
        at = new Date(at.getTime() + 1);
      await db
        .update(driveNode)
        .set({ deletedAt: at, updatedAt: at })
        .where(and(inArray(driveNode.id, ids), isNull(driveNode.deletedAt)));
      await note(a, node.id, "delete");
      await changed(node);
      return { count: ids.length };
    },

    /**
     * Takes a node out of the trash, with what was deleted along with it. If its folder is gone too it goes to the top; if its name
     * was taken since, the person renames one of them first.
     */
    async restore(a: ActiveActor, id: string) {
      const node = await owned(a, id, true);
      const at = node.deletedAt!;
      const [parent] = node.parentId
        ? await db.select().from(driveNode).where(eq(driveNode.id, node.parentId))
        : [];
      const parentId = parent && parent.deletedAt === null ? parent.id : null;
      if (await taken(a, parentId, node.name)) throw NAME_TAKEN(node.name);
      const ids = await subtree(node.id, sql`n.deleted_at = ${at}`);
      await db.transaction(async (tx) => {
        await tx
          .update(driveNode)
          .set({ deletedAt: null, updatedAt: new Date() })
          .where(and(inArray(driveNode.id, ids), eq(driveNode.deletedAt, at)));
        if (parentId !== node.parentId)
          await tx.update(driveNode).set({ parentId }).where(eq(driveNode.id, node.id));
      });
      await note(a, node.id, "restore");
      const [row] = await db.select().from(driveNode).where(eq(driveNode.id, node.id));
      await changed(row!);
      return row!;
    },

    /** Deletes a trashed node and what is under it for good, and the files nothing else uses. */
    async purge(a: ActiveActor, id: string) {
      const node = await owned(a, id, true);
      const ids = await subtree(node.id);
      const files = (
        await db
          .select({ id: driveNode.artifactId })
          .from(driveNode)
          .where(and(inArray(driveNode.id, ids), isNotNull(driveNode.artifactId)))
      ).flatMap((r) => (r.id ? [r.id] : []));
      await db.delete(driveNode).where(eq(driveNode.id, node.id));
      for (const fileId of files) {
        try {
          await artifacts.remove(a, fileId);
        } catch (e) {
          // A file another node or a review still points at stays, with the bytes.
          if (!(e instanceof ArtifactFileError || e instanceof AccessError)) throw e;
        }
      }
      await note(a, node.id, "purge");
      await changed(node);
      return { count: ids.length };
    },

    /**
     * Who sees a node of the person's, and everything under it when it is a folder. `people` needs at least one member of the
     * workspace other than the owner.
     */
    async setVisibility(
      a: ActiveActor,
      id: string,
      v: {
        visibility: DriveVisibility;
        userIds?: readonly string[] | undefined;
        /** Those of `userIds` who may also write in a document. */
        editorIds?: readonly string[] | undefined;
      },
    ) {
      const node = await owned(a, id);
      if (!DRIVE_VISIBILITIES.includes(v.visibility))
        throw new DriveError("BAD_SHARE", "Choose who can see it.");
      const people =
        v.visibility === "people"
          ? [...new Set(v.userIds ?? [])].filter((x) => x !== a.userId)
          : [];
      if (v.visibility !== "people" && (v.userIds?.length || v.editorIds?.length))
        throw new DriveError("BAD_SHARE", "Only a node shared with some people has a list.");
      const editors = new Set(v.editorIds ?? []);
      if ([...editors].some((id) => !people.includes(id)))
        throw new DriveError("BAD_SHARE", "An editor must be one of the people it is shared with.");
      if (v.visibility === "people") {
        if (!people.length) throw new DriveError("BAD_SHARE", "Pick at least one person.");
        if (people.length > SHARE_LIMIT)
          throw new DriveError("BAD_SHARE", `Share with at most ${SHARE_LIMIT} people.`);
        const found = await db
          .select({ id: workspaceMember.userId })
          .from(workspaceMember)
          .innerJoin(membership, eq(membership.userId, workspaceMember.userId))
          .where(
            and(
              eq(workspaceMember.workspaceId, node.workspaceId),
              eq(workspaceMember.status, "active"),
              eq(membership.status, "active"),
              inArray(workspaceMember.userId, people),
            ),
          );
        if (found.length !== people.length)
          throw new DriveError(
            "BAD_SHARE",
            "Everyone on the list must be a member of this workspace.",
          );
      }
      const ids = await subtree(node.id, sql`n.deleted_at is null`);
      await db.transaction(async (tx) => {
        await tx
          .update(driveNode)
          .set({ visibility: v.visibility, updatedAt: new Date() })
          .where(and(inArray(driveNode.id, ids), eq(driveNode.ownerUserId, a.userId)));
        await tx.delete(driveShare).where(inArray(driveShare.nodeId, ids));
        if (people.length)
          await tx.insert(driveShare).values(
            ids.flatMap((nodeId) =>
              people.map((userId) => ({
                nodeId,
                userId,
                role: editors.has(userId) ? ("edit" as const) : ("read" as const),
              })),
            ),
          );
      });
      await note(a, node.id, "share");
      // Who saw it before and who sees it now both hear of it: the old audience is told with the new.
      const [row] = await db.select().from(driveNode).where(eq(driveNode.id, node.id));
      await changed({ ...row!, visibility: row!.visibility });
      events.publish(await audience(node).catch(() => [node.ownerUserId]), topics.drive);
      return row!;
    },

    /** A file the person can see: its node, its artifact and where its bytes are. The route serves them. */
    async file(a: ActiveActor, id: string) {
      const node = await seen(a, id);
      if (node.kind !== "file" || !node.artifactId)
        throw new DriveError("NOT_FILE", "That is a folder, not a file.");
      const [row] = await db.select().from(artifact).where(eq(artifact.id, node.artifactId));
      if (!row) throw new AccessError("NOT_FOUND");
      return { node, row, path: artifacts.pathOf(row) };
    },

    /** The text of a file the person can see, for a bot to read: the start of it when it is long, and only a file that is text. */
    async readText(a: ActiveActor, id: string, max = 20_000) {
      const { node, row, path } = await this.file(a, id);
      if (!["markdown", "text", "code", "html", "json", "csv"].includes(row.kind))
        throw new DriveError("NOT_FILE", "Only a text file can be read as text.");
      const file = Bun.file(path);
      if (!(await file.exists())) throw new AccessError("NOT_FOUND");
      const text = await file.slice(0, max * 4).text();
      return { node, text: text.slice(0, max), cut: text.length > max || file.size > max * 4 };
    },
  };

  /** Runs an artifact store call and says its failures in the drive's words. */
  async function storeFile<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (e instanceof ArtifactFileError) {
        if (e.code === "QUOTA") throw new DriveError("QUOTA", "Your storage is full.");
        if (e.code === "TOO_LARGE") throw new DriveError("TOO_LARGE", "That file is too large.");
        if (e.code === "INVALID") throw new DriveError("INVALID", "That file cannot be stored.");
      }
      throw e;
    }
  }
}
export type Drive = ReturnType<typeof createDrive>;
