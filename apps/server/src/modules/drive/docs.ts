/**
 * Documents edited together (plans/035, phase b). A document is a file of the drive whose text is a Yjs document: every edit is a small
 * update that is kept in order (`doc_update`), so two people typing at once merge instead of overwriting each other. The file's artifact
 * holds the latest text, so downloads, bots and search read a document as they read any text file. The live side (sockets, who is
 * here) is `doc-hub.ts`; this is what is kept and who may do what.
 *
 *  - The owner edits. A person the document is shared with as an editor edits too; anyone else who sees it reads.
 *  - The text is at most `MAX_DOC_BYTES` (the artifact's own inline limit), and an update at most `MAX_UPDATE_BYTES`.
 *  - A document keeps a revision of its text every few minutes while it changes, and the owner can put an earlier one back.
 */
import { DOC_TEXT } from "@zetta/core/drive-doc";
import type { Database } from "@zetta/db";
import { and, asc, desc, eq, gt, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import {
  docRevision,
  docUpdate,
  driveDoc,
  driveNode,
  driveShare,
  type DriveRole,
} from "@zetta/db/schema/drive";
import * as Y from "yjs";
import type { ArtifactStore } from "../artifacts/store";
import { audit } from "../features/audit";
import { AccessError, type ActiveActor } from "../identity/access";
import { DriveError, type Drive } from "./service";

export { DOC_TEXT };
/** An update bigger than this is refused: a paste of a whole book is a file, not an edit. */
export const MAX_UPDATE_BYTES = 256 * 1024;
/** The latest text must fit the artifact that carries it (its inline limit is 256 KB). */
export const MAX_DOC_BYTES = 250_000;
/** A revision is kept at most this often, while the text changes. */
export const REVISION_EVERY_MS = 5 * 60_000;
/** More updates than this are compacted into one. */
export const COMPACT_AFTER = 200;
/** A document keeps at most this many revisions: the oldest go first. */
export const MAX_REVISIONS = 100;

export type DocAccess = { node: typeof driveNode.$inferSelect; role: DriveRole };

/** The Markdown file names a document may have. */
const DOC_NAME = /\.(md|markdown|txt)$/i;

const bytesOf = (text: string) => Buffer.byteLength(text, "utf8");
/** A file cannot be empty, so an empty document is kept in its file as one line break. The document itself stays empty. */
const fileText = (text: string) => (text.length ? text : "\n");

/** The smallest change that turns `from` into `to`: what stays at the start and at the end is left alone, so another person's edit there is kept. */
export function diffOf(from: string, to: string) {
  let start = 0;
  const max = Math.min(from.length, to.length);
  while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) start++;
  let end = 0;
  while (
    end < max - start &&
    from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)
  )
    end++;
  return {
    index: start,
    remove: from.length - start - end,
    insert: to.slice(start, to.length - end),
  };
}

export function createDocs(
  db: Database,
  deps: {
    drive: Pick<Drive, "get" | "writeText" | "readText" | "nameTaken">;
    artifacts: Pick<ArtifactStore, "publish" | "remove">;
    /** The owner of a document as an actor: the file is theirs, so the file kept for it counts against their storage. */
    actorOf: (userId: string) => Promise<ActiveActor | null>;
    now?: () => number;
  },
) {
  const now = deps.now ?? (() => Date.now());
  const { drive, artifacts } = deps;
  /** Called with every update the service itself makes (a bot's write, a restored revision): the hub shows it to the people there. */
  let onAppended: ((nodeId: string, seq: number, update: Uint8Array) => void) | undefined;

  async function nodeOf(nodeId: string) {
    const [row] = await db.select().from(driveNode).where(eq(driveNode.id, nodeId));
    return row;
  }

  async function stateOf(nodeId: string) {
    const rows = await db
      .select({ seq: docUpdate.seq, update: docUpdate.update })
      .from(docUpdate)
      .where(eq(docUpdate.nodeId, nodeId))
      .orderBy(asc(docUpdate.seq));
    return {
      seq: rows.at(-1)?.seq ?? 0,
      count: rows.length,
      state: rows.length ? Y.mergeUpdates(rows.map((r) => r.update)) : new Uint8Array(),
    };
  }

  /** What was accepted after `seq`, in order. */
  async function since(nodeId: string, seq: number) {
    return db
      .select({ seq: docUpdate.seq, update: docUpdate.update })
      .from(docUpdate)
      .where(and(eq(docUpdate.nodeId, nodeId), gt(docUpdate.seq, seq)))
      .orderBy(asc(docUpdate.seq));
  }

  const textOfState = (state: Uint8Array) => {
    const doc = new Y.Doc();
    if (state.length) Y.applyUpdate(doc, state);
    return doc.getText(DOC_TEXT).toString();
  };

  /** Makes the file a document, with its present text as the first update. */
  async function makeDoc(nodeId: string, text: string, userId: string) {
    const doc = new Y.Doc();
    doc.getText(DOC_TEXT).insert(0, text);
    await db.transaction(async (tx) => {
      await tx.insert(driveDoc).values({ nodeId, seq: 1, snapshotSeq: 1 });
      await tx
        .insert(docUpdate)
        .values({ nodeId, seq: 1, update: Y.encodeStateAsUpdate(doc), userId });
      await tx.insert(docRevision).values({ nodeId, number: 1, content: text, userId });
    });
  }

  return {
    /** Told of every update this service makes by itself. The hub sets it. */
    onAppended(fn: ((nodeId: string, seq: number, update: Uint8Array) => void) | undefined) {
      onAppended = fn;
    },

    /** What the person may do with a document: edit (the owner, or an editor it was shared with) or read. Not found for anyone who cannot see it. */
    async access(a: ActiveActor, nodeId: string): Promise<DocAccess> {
      const { node } = await drive.get(a, nodeId);
      const [doc] = await db.select().from(driveDoc).where(eq(driveDoc.nodeId, nodeId));
      if (!doc) throw new AccessError("NOT_FOUND");
      if (node.ownerUserId === a.userId) return { node, role: "edit" };
      if (node.visibility !== "people") return { node, role: "read" };
      const [share] = await db
        .select({ role: driveShare.role })
        .from(driveShare)
        .where(and(eq(driveShare.nodeId, nodeId), eq(driveShare.userId, a.userId)));
      return { node, role: share?.role ?? "read" };
    },

    /** Whether a node is a document (and not only a text file). */
    async isDoc(nodeId: string) {
      const [row] = await db
        .select({ nodeId: driveDoc.nodeId })
        .from(driveDoc)
        .where(eq(driveDoc.nodeId, nodeId));
      return Boolean(row);
    },

    /** A new document in a folder of the person's. Its name ends in .md unless it has a text name already. */
    async create(a: ActiveActor, v: { parentId?: string | null; name: string; content?: string }) {
      const raw = v.name.trim();
      const name = DOC_NAME.test(raw) ? raw : `${raw}.md`;
      const content = v.content ?? "";
      if (bytesOf(content) > MAX_DOC_BYTES)
        throw new DriveError("TOO_LARGE", "A document is at most 250 KB of text.");
      // Checked first: writing a file of an existing name replaces it, and a document must never be replaced by being made again.
      if (await drive.nameTaken(a, v.parentId ?? null, name))
        throw new DriveError("NAME_TAKEN", `There is already something called “${name}” here.`);
      const made = await drive.writeText(a, {
        parentId: v.parentId ?? null,
        name,
        content: fileText(content),
      });
      await makeDoc(made.node.id, content, a.userId);
      await audit(db, a.userId, {
        kind: "drive",
        outcome: "ok",
        subjectId: made.node.id,
        detail: "doc",
      });
      return made.node;
    },

    /** Turns a text file of the person's into a document, keeping its text. */
    async convert(a: ActiveActor, nodeId: string) {
      const { node } = await drive.get(a, nodeId);
      if (node.ownerUserId !== a.userId) throw new AccessError("NOT_FOUND");
      if (node.kind !== "file")
        throw new DriveError("NOT_FILE", "Only a text file can be a document.");
      if (await this.isDoc(nodeId)) return node;
      if (!DOC_NAME.test(node.name))
        throw new DriveError("NOT_FILE", "Only a Markdown or text file can be a document.");
      const read = await drive.readText(a, nodeId, MAX_DOC_BYTES);
      if (read.cut) throw new DriveError("TOO_LARGE", "A document is at most 250 KB of text.");
      await makeDoc(nodeId, read.text, a.userId);
      await audit(db, a.userId, { kind: "drive", outcome: "ok", subjectId: nodeId, detail: "doc" });
      return node;
    },

    /** The state to start a client from: everything accepted so far. */
    state: stateOf,
    since,

    /**
     * Keeps one update, in order. The caller has already checked who sends it and that it applies; `seq` is the number it was given.
     */
    async append(nodeId: string, userId: string | null, update: Uint8Array): Promise<number> {
      if (update.length > MAX_UPDATE_BYTES)
        throw new DriveError("TOO_LARGE", "That edit is too large to send.");
      return db.transaction(async (tx) => {
        const [next] = await tx
          .update(driveDoc)
          .set({ seq: sql`${driveDoc.seq} + 1` })
          .where(eq(driveDoc.nodeId, nodeId))
          .returning({ seq: driveDoc.seq });
        if (!next) throw new AccessError("NOT_FOUND");
        await tx.insert(docUpdate).values({ nodeId, seq: next.seq, update, userId });
        return next.seq;
      });
    },

    /**
     * Writes the latest text to the file (so everything that reads files sees it), keeps a revision now and then, and folds a long run of
     * updates into one. `text` is the document's text now; `seq` the update it is up to date with.
     */
    async snapshot(
      nodeId: string,
      text: string,
      seq: number,
      lastUserId: string | null,
      force = false,
    ) {
      const node = await nodeOf(nodeId);
      if (!node || node.deletedAt) return;
      if (bytesOf(text) > MAX_DOC_BYTES) return;
      const owner = await deps.actorOf(node.ownerUserId);
      if (!owner) return;
      const [doc] = await db.select().from(driveDoc).where(eq(driveDoc.nodeId, nodeId));
      if (!doc) return;
      if (doc.snapshotSeq < seq || force) {
        const old = node.artifactId;
        const file = await artifacts.publish(owner, {
          title: node.name,
          fileName: node.name,
          source: { content: fileText(text) },
        });
        await db
          .update(driveNode)
          .set({ artifactId: file.id, sizeBytes: file.size, updatedAt: new Date(now()) })
          .where(eq(driveNode.id, nodeId));
        await db.update(driveDoc).set({ snapshotSeq: seq }).where(eq(driveDoc.nodeId, nodeId));
        if (old && old !== file.id) await artifacts.remove(owner, old).catch(() => undefined);
      }
      const [last] = await db
        .select()
        .from(docRevision)
        .where(eq(docRevision.nodeId, nodeId))
        .orderBy(desc(docRevision.number))
        .limit(1);
      if (
        !last ||
        (last.content !== text && (force || now() - last.createdAt.getTime() >= REVISION_EVERY_MS))
      ) {
        const number = (last?.number ?? 0) + 1;
        await db.insert(docRevision).values({ nodeId, number, content: text, userId: lastUserId });
        if (number > MAX_REVISIONS)
          await db
            .delete(docRevision)
            .where(
              and(
                eq(docRevision.nodeId, nodeId),
                sql`${docRevision.number} <= ${number - MAX_REVISIONS}`,
              ),
            );
      }
      const [{ n } = { n: 0 }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(docUpdate)
        .where(eq(docUpdate.nodeId, nodeId));
      if (n > COMPACT_AFTER) await this.compact(nodeId, seq);
    },

    /** Replaces the updates up to `seq` with one that holds their sum. Anything newer is left as it is. */
    async compact(nodeId: string, seq: number) {
      const rows = await db
        .select({ seq: docUpdate.seq, update: docUpdate.update })
        .from(docUpdate)
        .where(and(eq(docUpdate.nodeId, nodeId), sql`${docUpdate.seq} <= ${seq}`))
        .orderBy(asc(docUpdate.seq));
      if (rows.length < 2) return;
      const merged = Y.mergeUpdates(rows.map((r) => r.update));
      await db.transaction(async (tx) => {
        await tx
          .delete(docUpdate)
          .where(and(eq(docUpdate.nodeId, nodeId), sql`${docUpdate.seq} <= ${seq}`));
        await tx.insert(docUpdate).values({ nodeId, seq, update: merged, userId: null });
      });
    },

    /**
     * Sets the document's text as a change on top of what is there (a bot wrote the file, or a revision is put back), so what other people
     * typed at the start and the end meanwhile is kept. Needs the right to edit.
     */
    async replaceText(a: ActiveActor, nodeId: string, text: string, detail = "write") {
      const { role, node } = await this.access(a, nodeId);
      if (role !== "edit") throw new AccessError("NOT_FOUND");
      if (bytesOf(text) > MAX_DOC_BYTES)
        throw new DriveError("TOO_LARGE", "A document is at most 250 KB of text.");
      const { state } = await stateOf(nodeId);
      const doc = new Y.Doc();
      if (state.length) Y.applyUpdate(doc, state);
      const ytext = doc.getText(DOC_TEXT);
      const change = diffOf(ytext.toString(), text);
      if (!change.remove && !change.insert) return { node, changed: false };
      const before = Y.encodeStateVector(doc);
      doc.transact(() => {
        if (change.remove) ytext.delete(change.index, change.remove);
        if (change.insert) ytext.insert(change.index, change.insert);
      });
      const update = Y.encodeStateAsUpdate(doc, before);
      const seq = await this.append(nodeId, a.userId, update);
      onAppended?.(nodeId, seq, update);
      await this.snapshot(nodeId, text, seq, a.userId, true);
      await audit(db, a.userId, { kind: "drive", outcome: "ok", subjectId: nodeId, detail });
      return { node, changed: true };
    },

    /** The revisions of a document, newest first, without their text. */
    async revisions(a: ActiveActor, nodeId: string) {
      await this.access(a, nodeId);
      return db
        .select({
          number: docRevision.number,
          createdAt: docRevision.createdAt,
          bytes: sql<number>`octet_length(${docRevision.content})::int`,
          authorName: user.name,
        })
        .from(docRevision)
        .leftJoin(user, eq(user.id, docRevision.userId))
        .where(eq(docRevision.nodeId, nodeId))
        .orderBy(desc(docRevision.number))
        .limit(MAX_REVISIONS);
    },

    async revision(a: ActiveActor, nodeId: string, number: number) {
      await this.access(a, nodeId);
      const [row] = await db
        .select({
          number: docRevision.number,
          content: docRevision.content,
          createdAt: docRevision.createdAt,
        })
        .from(docRevision)
        .where(and(eq(docRevision.nodeId, nodeId), eq(docRevision.number, number)));
      if (!row) throw new AccessError("NOT_FOUND");
      return row;
    },

    /** Puts an earlier text back, as a new edit: nothing is lost, and the text it replaced stays among the revisions. */
    async restoreRevision(a: ActiveActor, nodeId: string, number: number) {
      const rev = await this.revision(a, nodeId, number);
      return this.replaceText(a, nodeId, rev.content, "restore");
    },

    textOfState,
  };
}
export type Docs = ReturnType<typeof createDocs>;
