import { sql } from "drizzle-orm";
import {
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { zetta } from "./pg-schema";
import { inWorkspace } from "./workspace-table";

import { artifact } from "./artifacts";
import { user } from "./auth";
import { bot } from "./chat";
import { project } from "./projects";
import { task } from "./tasks";

const restrict = { onDelete: "restrict", onUpdate: "restrict" } as const;
const setNull = { onDelete: "set null", onUpdate: "restrict" } as const;
const stamp = (name: string) => timestamp(name, { withTimezone: true }).defaultNow().notNull();

/** What a review is about: a video or a picture (a design, a cover). */
export const REVIEW_KINDS = ["video", "image"] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];

/**
 * Where a review stands. `draft`: made, not yet sent to anyone. `in_review`: waiting for a decision. `changes_requested`: someone asked
 * for changes and the next version is owed. `approved`: closed as it is.
 */
export const REVIEW_STATUSES = ["draft", "in_review", "changes_requested", "approved"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/** Who wrote a note: a person of the workspace, a bot, or someone outside it who was given a link (the client portal). */
export const REVIEW_AUTHORS = ["person", "bot", "external"] as const;
export type ReviewAuthor = (typeof REVIEW_AUTHORS)[number];

/**
 * What a note points at. `time`: a moment of a video. `point`: a spot of the picture (of a video too, at its time). `region`: an area.
 * `none`: the whole file. The numbers sit in `time_ms`, `x`, `y`, `w`, `h` and the check says which ones each kind needs.
 */
export const REVIEW_ANCHORS = ["none", "time", "point", "region"] as const;
export type ReviewAnchor = (typeof REVIEW_ANCHORS)[number];

export const REVIEW_NOTE_STATUSES = ["open", "resolved"] as const;
export type ReviewNoteStatus = (typeof REVIEW_NOTE_STATUSES)[number];

/** The longest a note may be. */
export const REVIEW_NOTE_MAX = 2000;

/**
 * A video or a picture that people and bots go over together: notes pinned to a second or a spot, versions, and a decision. The file
 * itself is an artifact; a version points at one.
 */
export const review = zetta.table(
  "review",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, restrict),
    botId: uuid("bot_id").references(() => bot.id, setNull),
    projectId: uuid("project_id").references(() => project.id, setNull),
    taskId: uuid("task_id").references(() => task.id, setNull),
    title: text("title").notNull(),
    kind: text("kind", { enum: REVIEW_KINDS }).notNull(),
    status: text("status", { enum: REVIEW_STATUSES }).default("in_review").notNull(),
    /** The version people see first. Not a foreign key: it is made right after the review, and moves with each new version. */
    currentVersionId: uuid("current_version_id"),
    createdAt: stamp("created_at"),
    updatedAt: stamp("updated_at"),
  },
  (t) => [
    unique("review_id_workspace_unique").on(t.id, t.workspaceId),
    index("review_owner_updated_idx").on(t.ownerUserId, t.updatedAt.desc()),
    index("review_bot_id_idx").on(t.botId),
    index("review_project_id_idx").on(t.projectId),
    index("review_task_id_idx").on(t.taskId),
    check("review_title_check", sql`length(btrim(${t.title})) between 1 and 200`),
    check("review_kind_check", sql`${t.kind} in ('video', 'image')`),
    check(
      "review_status_check",
      sql`${t.status} in ('draft', 'in_review', 'changes_requested', 'approved')`,
    ),
  ],
);

/** One version of a review's file. Numbers run from 1 and are never reused. */
export const reviewVersion = zetta.table(
  "review_version",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    reviewId: uuid("review_id").notNull(),
    // Restrict: a file a review points at is not deleted from under it.
    artifactId: uuid("artifact_id")
      .notNull()
      .references(() => artifact.id, restrict),
    number: integer("number").notNull(),
    /** What changed since the version before, in the author's words. */
    changeNote: text("change_note").default("").notNull(),
    createdAt: stamp("created_at"),
  },
  (t) => [
    unique("review_version_id_workspace_unique").on(t.id, t.workspaceId),
    unique("review_version_number_unique").on(t.reviewId, t.number),
    foreignKey({
      name: "review_version_review_id_workspace_fkey",
      columns: [t.reviewId, t.workspaceId],
      foreignColumns: [review.id, review.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("review_version_artifact_id_idx").on(t.artifactId),
    check("review_version_number_check", sql`${t.number} >= 1`),
    check("review_version_note_check", sql`length(${t.changeNote}) <= 1000`),
  ],
);

/** A note on one version of a review. */
export const reviewNote = zetta.table(
  "review_note",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    reviewId: uuid("review_id").notNull(),
    versionId: uuid("version_id").notNull(),
    authorKind: text("author_kind", { enum: REVIEW_AUTHORS }).notNull(),
    authorUserId: text("author_user_id").references(() => user.id, restrict),
    authorBotId: uuid("author_bot_id").references(() => bot.id, setNull),
    /** The name an outside person gave when they wrote the note. Plain text. */
    externalName: text("external_name"),
    anchorKind: text("anchor_kind", { enum: REVIEW_ANCHORS }).default("none").notNull(),
    /** A moment of a video, in milliseconds from its start. */
    timeMs: integer("time_ms"),
    /** A spot or an area of the picture, as a share of its width and height (0 to 1). */
    x: doublePrecision("x"),
    y: doublePrecision("y"),
    w: doublePrecision("w"),
    h: doublePrecision("h"),
    body: text("body").notNull(),
    status: text("status", { enum: REVIEW_NOTE_STATUSES }).default("open").notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: stamp("created_at"),
  },
  (t) => [
    foreignKey({
      name: "review_note_review_id_workspace_fkey",
      columns: [t.reviewId, t.workspaceId],
      foreignColumns: [review.id, review.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    foreignKey({
      name: "review_note_version_id_workspace_fkey",
      columns: [t.versionId, t.workspaceId],
      foreignColumns: [reviewVersion.id, reviewVersion.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("review_note_review_id_idx").on(t.reviewId, t.createdAt),
    index("review_note_version_id_idx").on(t.versionId),
    index("review_note_author_user_id_idx").on(t.authorUserId),
    index("review_note_author_bot_id_idx").on(t.authorBotId),
    check(
      "review_note_body_check",
      sql`length(btrim(${t.body})) between 1 and ${sql.raw(String(REVIEW_NOTE_MAX))}`,
    ),
    check(
      "review_note_author_check",
      sql`(${t.authorKind} = 'person' and ${t.authorUserId} is not null)
        or (${t.authorKind} = 'bot' and ${t.authorBotId} is not null)
        or (${t.authorKind} = 'external' and ${t.externalName} is not null and length(btrim(${t.externalName})) between 1 and 80)`,
    ),
    check("review_note_status_check", sql`${t.status} in ('open', 'resolved')`),
    check(
      "review_note_resolved_check",
      sql`(${t.status} = 'resolved') = (${t.resolvedAt} is not null)`,
    ),
    // Each kind of anchor carries exactly the numbers it needs, and a share is between 0 and 1.
    check(
      "review_note_anchor_check",
      sql`(${t.anchorKind} = 'none' and ${t.timeMs} is null and ${t.x} is null and ${t.y} is null and ${t.w} is null and ${t.h} is null)
        or (${t.anchorKind} = 'time' and ${t.timeMs} >= 0 and ${t.x} is null and ${t.y} is null and ${t.w} is null and ${t.h} is null)
        or (${t.anchorKind} = 'point' and (${t.timeMs} is null or ${t.timeMs} >= 0) and ${t.x} between 0 and 1 and ${t.y} between 0 and 1 and ${t.w} is null and ${t.h} is null)
        or (${t.anchorKind} = 'region' and (${t.timeMs} is null or ${t.timeMs} >= 0) and ${t.x} between 0 and 1 and ${t.y} between 0 and 1 and ${t.w} > 0 and ${t.h} > 0 and ${t.x} + ${t.w} <= 1 and ${t.y} + ${t.h} <= 1)`,
    ),
  ],
);
