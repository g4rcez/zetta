import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import {
  CANVAS_EDGE_KINDS,
  CANVAS_NODE_KINDS,
  CANVAS_SHARE_ROLES,
  CANVAS_VISIBILITIES,
} from "@zetta/core/canvas";
import { zetta } from "./pg-schema";
import { inWorkspace } from "./workspace-table";

import { user } from "./auth";

const restrict = { onDelete: "restrict", onUpdate: "restrict" } as const;

/** The values of a string enum as a SQL list, for a check constraint. */
const oneOf = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/**
 * A board (docs/decisions/creative-canvas.md): nodes and wires on an infinite plane. It belongs to one person, who may share it like a bot
 * (`private`, `people` with `canvas_share` rows, or the whole `team`). `seq` counts the changes applied, so a client that misses one knows
 * to load the board again; `version` guards the title and the sharing against two people changing them at once.
 */
export const canvas = zetta.table(
  "canvas",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, restrict),
    title: text("title").notNull(),
    visibility: text("visibility", { enum: CANVAS_VISIBILITIES }).default("private").notNull(),
    /** What everyone in the workspace may do when `visibility` is `team`. */
    teamRole: text("team_role", { enum: CANVAS_SHARE_ROLES }).default("view").notNull(),
    seq: bigint("seq", { mode: "number" }).default(0).notNull(),
    version: integer("version").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("canvas_id_workspace_unique").on(table.id, table.workspaceId),
    index("canvas_owner_user_id_idx").on(table.ownerUserId, table.updatedAt),
    index("canvas_workspace_visibility_idx").on(table.workspaceId, table.visibility),
    check("canvas_visibility_check", sql`${table.visibility} in (${oneOf(CANVAS_VISIBILITIES)})`),
    check("canvas_team_role_check", sql`${table.teamRole} in (${oneOf(CANVAS_SHARE_ROLES)})`),
    check("canvas_title_check", sql`length(${table.title}) between 1 and 120`),
  ],
);

/** The people a `people` canvas is shared with, and what each may do. Rows exist only while the canvas is `people`. */
export const canvasShare = zetta.table(
  "canvas_share",
  {
    workspaceId: inWorkspace(),
    canvasId: uuid("canvas_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, restrict),
    role: text("role", { enum: CANVAS_SHARE_ROLES }).default("view").notNull(),
    grantedByUserId: text("granted_by_user_id")
      .notNull()
      .references(() => user.id, restrict),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ name: "canvas_share_pkey", columns: [table.canvasId, table.userId] }),
    foreignKey({
      name: "canvas_share_canvas_id_workspace_fkey",
      columns: [table.canvasId, table.workspaceId],
      foreignColumns: [canvas.id, canvas.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("canvas_share_user_id_idx").on(table.userId),
    index("canvas_share_granted_by_user_id_idx").on(table.grantedByUserId),
    check("canvas_share_role_check", sql`${table.role} in (${oneOf(CANVAS_SHARE_ROLES)})`),
  ],
);

/**
 * One thing on the board. The id is made by the client (a UUID v7), so a node shows before the server answers. A node that stands for a chat,
 * bot, memory item or artifact keeps only a pointer (`ref_id`): what it shows is read through that thing's own routes, so who may see it
 * stays decided there and the board never holds a copy.
 */
export const canvasNode = zetta.table(
  "canvas_node",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    canvasId: uuid("canvas_id").notNull(),
    kind: text("kind", { enum: CANVAS_NODE_KINDS }).notNull(),
    refId: text("ref_id"),
    x: doublePrecision("x").default(0).notNull(),
    y: doublePrecision("y").default(0).notNull(),
    w: doublePrecision("w"),
    h: doublePrecision("h"),
    z: integer("z").default(0).notNull(),
    /** A frame the node sits in. Not a foreign key: removing a frame frees its children in the same transaction. */
    parentId: uuid("parent_id"),
    data: jsonb("data")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    rev: integer("rev").default(1).notNull(),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, {
      onDelete: "set null",
      onUpdate: "restrict",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("canvas_node_canvas_id_id_unique").on(table.canvasId, table.id),
    foreignKey({
      name: "canvas_node_canvas_id_workspace_fkey",
      columns: [table.canvasId, table.workspaceId],
      foreignColumns: [canvas.id, canvas.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("canvas_node_canvas_id_idx").on(table.canvasId),
    index("canvas_node_ref_idx").on(table.kind, table.refId),
    index("canvas_node_updated_by_user_id_idx").on(table.updatedByUserId),
    check("canvas_node_kind_check", sql`${table.kind} in (${oneOf(CANVAS_NODE_KINDS)})`),
  ],
);

/** A wire between two nodes of the same canvas: the database refuses one that leaves it, and deleting a node deletes its wires. */
export const canvasEdge = zetta.table(
  "canvas_edge",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    canvasId: uuid("canvas_id").notNull(),
    source: uuid("source").notNull(),
    sourceHandle: text("source_handle"),
    target: uuid("target").notNull(),
    targetHandle: text("target_handle"),
    kind: text("kind", { enum: CANVAS_EDGE_KINDS }).default("link").notNull(),
    data: jsonb("data")
      .$type<Record<string, unknown>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "canvas_edge_canvas_id_workspace_fkey",
      columns: [table.canvasId, table.workspaceId],
      foreignColumns: [canvas.id, canvas.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    foreignKey({
      name: "canvas_edge_source_fkey",
      columns: [table.canvasId, table.source],
      foreignColumns: [canvasNode.canvasId, canvasNode.id],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    foreignKey({
      name: "canvas_edge_target_fkey",
      columns: [table.canvasId, table.target],
      foreignColumns: [canvasNode.canvasId, canvasNode.id],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("canvas_edge_canvas_id_idx").on(table.canvasId),
    index("canvas_edge_source_idx").on(table.canvasId, table.source),
    index("canvas_edge_target_idx").on(table.canvasId, table.target),
    check("canvas_edge_kind_check", sql`${table.kind} in (${oneOf(CANVAS_EDGE_KINDS)})`),
  ],
);

/** A file a person dropped on a board. The bytes live on disk (content-addressed, like a chat attachment); this row says whose and where. */
export const canvasAsset = zetta.table(
  "canvas_asset",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    canvasId: uuid("canvas_id").notNull(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, restrict),
    name: text("name").notNull(),
    mimeType: text("mime_type").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    /** Relative to the attachments folder, as in `attachment.path`. */
    path: text("path").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "canvas_asset_canvas_id_workspace_fkey",
      columns: [table.canvasId, table.workspaceId],
      foreignColumns: [canvas.id, canvas.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("canvas_asset_canvas_id_idx").on(table.canvasId),
    index("canvas_asset_owner_user_id_idx").on(table.ownerUserId),
  ],
);

export type Canvas = typeof canvas.$inferSelect;
export type CanvasNode = typeof canvasNode.$inferSelect;
export type CanvasEdge = typeof canvasEdge.$inferSelect;
export type CanvasAsset = typeof canvasAsset.$inferSelect;
