/**
 * Reviews of videos and pictures (plans/029): a person or a bot opens a file, pins notes to a second or a spot, goes through versions,
 * and decides. The file is an artifact; a version points at one. A review belongs to one person, like the artifacts it is made of.
 */
import { topics } from "@zetta/core/live-topics";
import type { Database } from "@zetta/db";
import { and, asc, eq, getTableColumns, sql, type SQL } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { artifact } from "@zetta/db/schema/artifacts";
import {
  REVIEW_KINDS,
  REVIEW_NOTE_MAX,
  REVIEW_STATUSES,
  review,
  reviewNote,
  reviewVersion,
  type ReviewKind,
  type ReviewNoteStatus,
  type ReviewStatus,
} from "@zetta/db/schema/reviews";
import { events } from "../events/bus";
import { audit } from "../features/audit";
import { closeAttentionKey, raiseAttention } from "../features/attention";
import { AccessError, type ActiveActor } from "../identity/access";
import { keyset, type PageInput } from "../pagination";

export { REVIEW_KINDS, REVIEW_STATUSES, REVIEW_NOTE_MAX };

/** A review cannot be made or changed that way: the file is not a video or a picture, the kinds differ, or it was already decided. */
export class ReviewError extends Error {
  constructor(
    readonly code: "NOT_REVIEWABLE" | "KIND_MISMATCH" | "BAD_STATE" | "BAD_ANCHOR",
    message: string,
  ) {
    super(message);
  }
}

/** The longest moment a note can point at: a day. Past it a number is a mistake, not a moment. */
export const TIME_MAX_MS = 86_400_000;

export type NoteAnchor =
  | { kind: "none" }
  | { kind: "time"; timeMs: number }
  | { kind: "point"; x: number; y: number; timeMs?: number | undefined }
  | { kind: "region"; x: number; y: number; w: number; h: number; timeMs?: number | undefined };

const share = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;
const moment = (n: unknown) =>
  typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= TIME_MAX_MS;

/** Checks an anchor the way the database does, so a bad one is a plain error and not a constraint failure. */
export function anchorColumns(a: NoteAnchor) {
  const bad = () => new ReviewError("BAD_ANCHOR", "That note's position is not valid.");
  const none = { timeMs: null, x: null, y: null, w: null, h: null };
  switch (a.kind) {
    case "none":
      return { anchorKind: "none" as const, ...none };
    case "time":
      if (!moment(a.timeMs)) throw bad();
      return { anchorKind: "time" as const, ...none, timeMs: a.timeMs };
    case "point":
      if (!share(a.x) || !share(a.y) || (a.timeMs !== undefined && !moment(a.timeMs))) throw bad();
      return { anchorKind: "point" as const, ...none, x: a.x, y: a.y, timeMs: a.timeMs ?? null };
    case "region":
      if (
        !share(a.x) ||
        !share(a.y) ||
        !share(a.w) ||
        !share(a.h) ||
        a.w <= 0 ||
        a.h <= 0 ||
        a.x + a.w > 1 ||
        a.y + a.h > 1 ||
        (a.timeMs !== undefined && !moment(a.timeMs))
      )
        throw bad();
      return {
        anchorKind: "region" as const,
        x: a.x,
        y: a.y,
        w: a.w,
        h: a.h,
        timeMs: a.timeMs ?? null,
      };
  }
}

/** `0:02.1` for 2,100 ms: what a person reads on the player, and what the notes show. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 100));
  const tenths = total % 10;
  const seconds = Math.floor(total / 10) % 60;
  const minutes = Math.floor(total / 600);
  return `${minutes}:${String(seconds).padStart(2, "0")}.${tenths}`;
}

export type ReviewFilters = {
  status?: ReviewStatus | undefined;
  botId?: string | undefined;
  projectId?: string | undefined;
  q?: string | undefined;
};

export type ReviewDeps = {
  /** Posts a message to a bot in a chat, so it hears about the notes (chat.sendMessage). */
  wake?: (actor: ActiveActor, conversationId: string, text: string) => Promise<unknown>;
  /** Moves the review's task back to work when changes are asked for (tasks.update). */
  moveTask?: (actor: ActiveActor, taskId: string, status: "in_progress") => Promise<unknown>;
};

const cardKey = (id: string) => `review:${id}`;

export function createReviews(db: Database, deps: ReviewDeps = {}) {
  const mine = (a: ActiveActor, id: string) =>
    and(eq(review.id, id), eq(review.ownerUserId, a.userId));
  const changed = (a: ActiveActor) => events.publish([a.userId], topics.reviews);

  async function owned(a: ActiveActor, id: string) {
    const [row] = await db.select().from(review).where(mine(a, id));
    if (!row) throw new AccessError("NOT_FOUND");
    return row;
  }

  /** An artifact of this person's that a review can be made of, with its kind as a review's kind. */
  async function reviewable(a: ActiveActor, artifactId: string) {
    const [file] = await db
      .select()
      .from(artifact)
      .where(and(eq(artifact.id, artifactId), eq(artifact.ownerUserId, a.userId)));
    if (!file) throw new AccessError("NOT_FOUND");
    if (file.kind !== "video" && file.kind !== "image")
      throw new ReviewError("NOT_REVIEWABLE", "Only a video or a picture can be reviewed.");
    return { file, kind: file.kind as ReviewKind };
  }

  /** The card that asks the owner to decide. One per review: a new version updates it instead of adding another. */
  async function ask(
    a: ActiveActor,
    r: { id: string; title: string; botId: string | null },
    n: number,
  ) {
    await raiseAttention(db, a.userId, {
      kind: "review",
      title: r.title,
      detail: `Version ${n} waits for your review.`,
      nextAction: "Approve it, or ask for changes.",
      botId: r.botId,
      subjectId: r.id,
      resultLink: `/reviews/${r.id}`,
      source: r.botId ? "bot" : "manual",
      sourceKey: cardKey(r.id),
    });
  }

  const service = {
    /** Starts a review from a video or picture the person has. The first version is that file. */
    async create(
      a: ActiveActor,
      v: {
        artifactId: string;
        title?: string | undefined;
        botId?: string | null | undefined;
        projectId?: string | null | undefined;
        taskId?: string | null | undefined;
      },
    ) {
      const { file, kind } = await reviewable(a, v.artifactId);
      const created = await db.transaction(async (tx) => {
        const [r] = await tx
          .insert(review)
          .values({
            ownerUserId: a.userId,
            botId: v.botId ?? file.botId,
            projectId: v.projectId ?? null,
            taskId: v.taskId ?? null,
            title: (v.title?.trim() || file.title).slice(0, 200),
            kind,
          })
          .returning();
        const [version] = await tx
          .insert(reviewVersion)
          .values({ reviewId: r!.id, artifactId: file.id, number: 1 })
          .returning();
        const [done] = await tx
          .update(review)
          .set({ currentVersionId: version!.id })
          .where(eq(review.id, r!.id))
          .returning();
        return done!;
      });
      await ask(a, created, 1);
      await audit(db, a.userId, {
        kind: "review",
        outcome: "ok",
        subjectId: created.id,
        botId: created.botId,
        detail: "created",
      });
      changed(a);
      return created;
    },

    /** Adds the next version: a new file of the same kind and what changed. A decided review goes back to waiting for one. */
    async addVersion(
      a: ActiveActor,
      id: string,
      v: { artifactId: string; changeNote?: string | undefined },
    ) {
      const r = await owned(a, id);
      const { file, kind } = await reviewable(a, v.artifactId);
      if (kind !== r.kind)
        throw new ReviewError(
          "KIND_MISMATCH",
          `This review is of a ${r.kind}, and that file is a ${kind}.`,
        );
      const result = await db.transaction(async (tx) => {
        // Lock the review so two versions made at once get two numbers.
        await tx.select({ id: review.id }).from(review).where(eq(review.id, id)).for("update");
        const [last] = await tx
          .select({ n: sql<number>`coalesce(max(${reviewVersion.number}), 0)::int` })
          .from(reviewVersion)
          .where(eq(reviewVersion.reviewId, id));
        const number = (last?.n ?? 0) + 1;
        const [version] = await tx
          .insert(reviewVersion)
          .values({
            reviewId: id,
            artifactId: file.id,
            number,
            changeNote: (v.changeNote ?? "").trim().slice(0, 1000),
          })
          .returning();
        const [row] = await tx
          .update(review)
          .set({ currentVersionId: version!.id, status: "in_review", updatedAt: new Date() })
          .where(eq(review.id, id))
          .returning();
        return { review: row!, version: version! };
      });
      await ask(a, result.review, result.version.number);
      await audit(db, a.userId, {
        kind: "review",
        outcome: "ok",
        subjectId: id,
        botId: r.botId,
        detail: "version",
      });
      changed(a);
      return result;
    },

    /** One page of the person's reviews, the most recently changed first. */
    async list(a: ActiveActor, f: ReviewFilters = {}, input: PageInput = {}) {
      const k = keyset(
        [
          { expr: review.updatedAt, type: "timestamptz" },
          { expr: review.id, type: "uuid" },
        ],
        "desc",
        input,
      );
      const openNotes: SQL<number> = sql`(select count(*)::int from ${reviewNote} where ${reviewNote.reviewId} = ${review.id} and ${reviewNote.status} = 'open')`;
      const versions: SQL<number> = sql`(select count(*)::int from ${reviewVersion} where ${reviewVersion.reviewId} = ${review.id})`;
      const rows = await db
        .select({
          ...getTableColumns(review),
          openNotes,
          versions,
          artifactId: reviewVersion.artifactId,
          cursorKey: k.key,
        })
        .from(review)
        .leftJoin(reviewVersion, eq(reviewVersion.id, review.currentVersionId))
        .where(
          and(
            eq(review.ownerUserId, a.userId),
            f.status ? eq(review.status, f.status) : undefined,
            f.botId ? eq(review.botId, f.botId) : undefined,
            f.projectId ? eq(review.projectId, f.projectId) : undefined,
            f.q ? sql`${review.title} ilike ${`%${f.q.replace(/[\\%_]/g, "\\$&")}%`}` : undefined,
            k.after,
          ),
        )
        .orderBy(...k.orderBy)
        .limit(k.limit);
      return k.page(rows);
    },

    /** How many reviews wait for a decision: the badge on the sidebar. */
    async waiting(a: ActiveActor) {
      const [r] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(review)
        .where(and(eq(review.ownerUserId, a.userId), eq(review.status, "in_review")));
      return r?.n ?? 0;
    },

    /** A review with its versions (and the file each one is) and every note, oldest first. */
    async get(a: ActiveActor, id: string) {
      const r = await owned(a, id);
      const versions = await db
        .select({
          id: reviewVersion.id,
          number: reviewVersion.number,
          changeNote: reviewVersion.changeNote,
          artifactId: reviewVersion.artifactId,
          createdAt: reviewVersion.createdAt,
          fileName: artifact.fileName,
          mimeType: artifact.mimeType,
          size: artifact.size,
        })
        .from(reviewVersion)
        .innerJoin(artifact, eq(artifact.id, reviewVersion.artifactId))
        .where(eq(reviewVersion.reviewId, id))
        .orderBy(asc(reviewVersion.number));
      const notes = await db
        .select({
          ...getTableColumns(reviewNote),
          authorName: sql<
            string | null
          >`coalesce(${user.name}, ${bot.name}, ${reviewNote.externalName})`,
        })
        .from(reviewNote)
        .leftJoin(user, eq(user.id, reviewNote.authorUserId))
        .leftJoin(bot, eq(bot.id, reviewNote.authorBotId))
        .where(eq(reviewNote.reviewId, id))
        .orderBy(asc(reviewNote.createdAt), asc(reviewNote.id));
      return { review: r, versions, notes };
    },

    /** Writes a note on a version (the current one by default). */
    async addNote(
      a: ActiveActor,
      id: string,
      v: { body: string; anchor: NoteAnchor; versionId?: string | undefined },
    ) {
      const r = await owned(a, id);
      const versionId = v.versionId ?? r.currentVersionId;
      if (!versionId) throw new ReviewError("BAD_STATE", "This review has no version yet.");
      const [version] = await db
        .select({ id: reviewVersion.id })
        .from(reviewVersion)
        .where(and(eq(reviewVersion.id, versionId), eq(reviewVersion.reviewId, id)));
      if (!version) throw new AccessError("NOT_FOUND");
      const body = v.body.trim();
      if (!body || body.length > REVIEW_NOTE_MAX)
        throw new ReviewError("BAD_ANCHOR", "A note is between 1 and 2,000 characters.");
      const [note] = await db
        .insert(reviewNote)
        .values({
          reviewId: id,
          versionId,
          authorKind: "person",
          authorUserId: a.userId,
          body,
          ...anchorColumns(v.anchor),
        })
        .returning();
      await db.update(review).set({ updatedAt: new Date() }).where(eq(review.id, id));
      await audit(db, a.userId, {
        kind: "review",
        outcome: "ok",
        subjectId: id,
        botId: r.botId,
        detail: "note",
      });
      changed(a);
      return note!;
    },

    /** Marks a note resolved, or open again. */
    async setNoteStatus(a: ActiveActor, id: string, noteId: string, status: ReviewNoteStatus) {
      const r = await owned(a, id);
      const [note] = await db
        .update(reviewNote)
        .set({ status, resolvedAt: status === "resolved" ? new Date() : null })
        .where(and(eq(reviewNote.id, noteId), eq(reviewNote.reviewId, id)))
        .returning();
      if (!note) throw new AccessError("NOT_FOUND");
      await db.update(review).set({ updatedAt: new Date() }).where(eq(review.id, r.id));
      changed(a);
      return note;
    },

    async removeNote(a: ActiveActor, id: string, noteId: string) {
      await owned(a, id);
      const [note] = await db
        .delete(reviewNote)
        .where(and(eq(reviewNote.id, noteId), eq(reviewNote.reviewId, id)))
        .returning({ id: reviewNote.id });
      if (!note) throw new AccessError("NOT_FOUND");
      changed(a);
    },

    /**
     * The decision. Approving closes the review as it is. Asking for changes puts the task back to work and tells the bot that made
     * it, in the chat it was made in, what the open notes say. Either closes the card that asked.
     */
    async decide(a: ActiveActor, id: string, decision: "approve" | "changes") {
      const r = await owned(a, id);
      if (r.status === "approved" && decision === "approve") return r;
      if (r.status !== "in_review" && r.status !== "draft")
        throw new ReviewError("BAD_STATE", "This review is not waiting for a decision.");
      const [row] = await db
        .update(review)
        .set({
          status: decision === "approve" ? "approved" : "changes_requested",
          updatedAt: new Date(),
        })
        .where(eq(review.id, id))
        .returning();
      await closeAttentionKey(db, a.userId, cardKey(id), "resolved");
      await audit(db, a.userId, {
        kind: "review",
        outcome: "ok",
        subjectId: id,
        botId: r.botId,
        detail: decision === "approve" ? "approved" : "changes",
      });
      if (decision === "changes") await service.tellBot(a, row!);
      changed(a);
      return row!;
    },

    /**
     * A note from someone outside the workspace, through a portal link. The portal has already checked that the review is one of its
     * items; `owner` is the review's owner, and `viaAccess` the link, for the trail.
     */
    async externalNote(
      owner: string,
      id: string,
      v: {
        body: string;
        anchor: NoteAnchor;
        name: string;
        versionId?: string | undefined;
        viaAccess: string;
      },
    ) {
      const [r] = await db
        .select()
        .from(review)
        .where(and(eq(review.id, id), eq(review.ownerUserId, owner)));
      if (!r) throw new AccessError("NOT_FOUND");
      const versionId = v.versionId ?? r.currentVersionId;
      if (!versionId) throw new ReviewError("BAD_STATE", "This review has no version yet.");
      const [version] = await db
        .select({ id: reviewVersion.id })
        .from(reviewVersion)
        .where(and(eq(reviewVersion.id, versionId), eq(reviewVersion.reviewId, id)));
      if (!version) throw new AccessError("NOT_FOUND");
      const body = v.body.trim();
      const name = v.name.trim();
      if (!body || body.length > REVIEW_NOTE_MAX)
        throw new ReviewError("BAD_ANCHOR", "A note is between 1 and 2,000 characters.");
      if (!name || name.length > 80)
        throw new ReviewError("BAD_ANCHOR", "A name is between 1 and 80 characters.");
      const [note] = await db
        .insert(reviewNote)
        .values({
          reviewId: id,
          versionId,
          authorKind: "external",
          externalName: name,
          body,
          ...anchorColumns(v.anchor),
        })
        .returning();
      await db.update(review).set({ updatedAt: new Date() }).where(eq(review.id, id));
      await audit(db, owner, {
        kind: "portal",
        outcome: "ok",
        subjectId: v.viaAccess,
        botId: r.botId,
        detail: "ext_note",
      });
      events.publish([owner], topics.reviews);
      return note!;
    },

    /**
     * A decision from someone outside the workspace. The owner's card is closed and a new one says what happened. `actor` is the owner's,
     * when they still have one: with it the notes go to the bot; without it the decision still stands.
     */
    async externalDecide(
      owner: string,
      actor: ActiveActor | null,
      id: string,
      decision: "approve" | "changes",
      viaAccess: string,
    ) {
      const [r] = await db
        .select()
        .from(review)
        .where(and(eq(review.id, id), eq(review.ownerUserId, owner)));
      if (!r) throw new AccessError("NOT_FOUND");
      if (r.status === "approved" && decision === "approve") return r;
      if (r.status !== "in_review" && r.status !== "draft")
        throw new ReviewError("BAD_STATE", "This review is not waiting for a decision.");
      const [row] = await db
        .update(review)
        .set({
          status: decision === "approve" ? "approved" : "changes_requested",
          updatedAt: new Date(),
        })
        .where(eq(review.id, id))
        .returning();
      await closeAttentionKey(db, owner, cardKey(id), "resolved");
      await raiseAttention(db, owner, {
        kind: "portal_decision",
        title: r.title,
        detail:
          decision === "approve"
            ? "The client approved it."
            : "The client asked for changes. The notes were sent to the bot.",
        nextAction: decision === "approve" ? "Nothing is needed." : "A new version is owed.",
        botId: r.botId,
        subjectId: id,
        resultLink: `/reviews/${id}`,
        source: "manual",
        sourceKey: `portal:${id}:${Date.now()}`,
      });
      await audit(db, owner, {
        kind: "portal",
        outcome: "ok",
        subjectId: viaAccess,
        botId: r.botId,
        detail: decision === "approve" ? "ext_approved" : "ext_changes",
      });
      if (decision === "changes" && actor) await service.tellBot(actor, row!);
      events.publish([owner], topics.reviews);
      return row!;
    },

    /** Sends the open notes to whoever made the file, and moves the task back to work. Best effort: the decision stands without it. */
    async tellBot(a: ActiveActor, r: typeof review.$inferSelect) {
      const open = await db
        .select({
          body: reviewNote.body,
          timeMs: reviewNote.timeMs,
          anchorKind: reviewNote.anchorKind,
        })
        .from(reviewNote)
        .where(and(eq(reviewNote.reviewId, r.id), eq(reviewNote.status, "open")))
        .orderBy(asc(reviewNote.createdAt));
      if (r.taskId && deps.moveTask)
        await deps.moveTask(a, r.taskId, "in_progress").catch(() => {});
      if (!r.botId || !deps.wake) return;
      const [where] = await db
        .select({ conversationId: artifact.conversationId })
        .from(reviewVersion)
        .innerJoin(artifact, eq(artifact.id, reviewVersion.artifactId))
        .where(eq(reviewVersion.id, r.currentVersionId ?? r.id));
      if (!where?.conversationId) return;
      const lines = open.map((n) => `- ${n.timeMs !== null ? `${clock(n.timeMs)} ` : ""}${n.body}`);
      const text = [
        `Changes were asked for on the review "${r.title}".`,
        lines.length ? `Open notes:\n${lines.join("\n")}` : "There are no written notes.",
        'Make the changes, publish the new file, then add it with {"action":"version","reviewId":"' +
          r.id +
          '","artifactId":"<the new artifact id>","changeNote":"what changed"} in a zetta:review block.',
      ].join("\n");
      await deps.wake(a, where.conversationId, text).catch(() => {});
    },

    /** Deletes a review with its versions and notes. The files stay in Artifacts. */
    async remove(a: ActiveActor, id: string) {
      const r = await owned(a, id);
      await db.delete(review).where(eq(review.id, id));
      await closeAttentionKey(db, a.userId, cardKey(id), "cancelled");
      await audit(db, a.userId, {
        kind: "review",
        outcome: "ok",
        subjectId: id,
        botId: r.botId,
        detail: "deleted",
      });
      changed(a);
    },

    /** The open notes of a review's current version, for a bot that is told to fix them. */
    async openNotes(a: ActiveActor, id: string) {
      const r = await owned(a, id);
      return db
        .select({
          id: reviewNote.id,
          anchorKind: reviewNote.anchorKind,
          timeMs: reviewNote.timeMs,
          x: reviewNote.x,
          y: reviewNote.y,
          w: reviewNote.w,
          h: reviewNote.h,
          body: reviewNote.body,
          versionId: reviewNote.versionId,
        })
        .from(reviewNote)
        .where(and(eq(reviewNote.reviewId, r.id), eq(reviewNote.status, "open")))
        .orderBy(asc(reviewNote.createdAt));
    },
  };
  return service;
}
export type Reviews = ReturnType<typeof createReviews>;
