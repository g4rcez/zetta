import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  foreignKey,
  index,
  integer,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { zetta } from "./pg-schema";
import { inWorkspace } from "./workspace-table";

import { artifact } from "./artifacts";
import { user } from "./auth";

const restrict = { onDelete: "restrict", onUpdate: "restrict" } as const;
const stamp = (name: string) => timestamp(name, { withTimezone: true }).defaultNow().notNull();

export const DRIVE_KINDS = ["folder", "file"] as const;
export type DriveKind = (typeof DRIVE_KINDS)[number];

/**
 * Who can see a node. `private`: only its owner. `workspace`: everyone in the workspace. `people`: its owner and the people in
 * `drive_share`. Only the owner changes a node.
 */
export const DRIVE_VISIBILITIES = ["private", "workspace", "people"] as const;
export type DriveVisibility = (typeof DRIVE_VISIBILITIES)[number];

/** The longest a name may be. A name never holds a slash. */
export const DRIVE_NAME_MAX = 255;

/**
 * A folder or a file in the workspace's file tree. A file is an artifact (its bytes, its quota and its viewers); the node says where it
 * sits and who sees it. Deleting is soft: `deleted_at` hides the node and everything under it until it is restored.
 */
export const driveNode = zetta.table(
  "drive_node",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    /** Null: the top of the tree. */
    parentId: uuid("parent_id"),
    kind: text("kind", { enum: DRIVE_KINDS }).notNull(),
    name: text("name").notNull(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, restrict),
    visibility: text("visibility", { enum: DRIVE_VISIBILITIES }).default("private").notNull(),
    // Restrict: a file a node points at is not deleted from under it (the artifact's own remove checks this table).
    artifactId: uuid("artifact_id").references(() => artifact.id, restrict),
    sizeBytes: bigint("size_bytes", { mode: "number" }).default(0).notNull(),
    /** Set on a node, and on everything under it, in one delete: restoring undoes exactly that one. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: stamp("created_at"),
    updatedAt: stamp("updated_at"),
  },
  (t) => [
    unique("drive_node_id_workspace_unique").on(t.id, t.workspaceId),
    foreignKey({
      name: "drive_node_parent_id_workspace_fkey",
      columns: [t.parentId, t.workspaceId],
      foreignColumns: [t.id, t.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    // One name per folder for one person's nodes, whatever its case. Another person's folder of the same name is another folder.
    uniqueIndex("drive_node_name_unique")
      .on(
        t.workspaceId,
        t.ownerUserId,
        sql`coalesce(${t.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
        sql`lower(${t.name})`,
      )
      .where(sql`${t.deletedAt} is null`),
    index("drive_node_parent_idx").on(t.parentId),
    index("drive_node_owner_idx").on(t.ownerUserId, t.deletedAt),
    index("drive_node_artifact_idx").on(t.artifactId),
    check(
      "drive_node_name_check",
      sql`length(btrim(${t.name})) between 1 and 255 and position('/' in ${t.name}) = 0`,
    ),
    check("drive_node_kind_check", sql`${t.kind} in ('folder', 'file')`),
    check(
      "drive_node_visibility_check",
      sql`${t.visibility} in ('private', 'workspace', 'people')`,
    ),
    check(
      "drive_node_file_check",
      sql`(${t.kind} = 'file' and ${t.artifactId} is not null) or (${t.kind} = 'folder' and ${t.artifactId} is null)`,
    ),
    check("drive_node_size_check", sql`${t.sizeBytes} >= 0`),
  ],
);

/** What a person shared with may do with a node. `edit` matters for a document: it is how two people write in it together. */
export const DRIVE_ROLES = ["read", "edit"] as const;
export type DriveRole = (typeof DRIVE_ROLES)[number];

const bytes = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (v) => Buffer.from(v),
  fromDriver: (v) => new Uint8Array(v),
});

/** The people a node with visibility `people` is shared with. They read it, or with `edit` they write in a document too. */
export const driveShare = zetta.table(
  "drive_share",
  {
    workspaceId: inWorkspace(),
    nodeId: uuid("node_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, restrict),
    role: text("role", { enum: DRIVE_ROLES }).default("read").notNull(),
    createdAt: stamp("created_at"),
  },
  (t) => [
    check("drive_share_role_check", sql`${t.role} in ('read', 'edit')`),
    primaryKey({ name: "drive_share_pkey", columns: [t.nodeId, t.userId] }),
    foreignKey({
      name: "drive_share_node_id_workspace_fkey",
      columns: [t.nodeId, t.workspaceId],
      foreignColumns: [driveNode.id, driveNode.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("drive_share_user_id_idx").on(t.userId),
  ],
);

/**
 * A file that is a document edited together (plans/035 b). The text lives as Yjs updates (`doc_update`); the file's artifact holds the
 * latest text for everything that reads files (downloads, bots, search). `seq` is the number of the newest update.
 */
export const driveDoc = zetta.table(
  "drive_doc",
  {
    workspaceId: inWorkspace(),
    nodeId: uuid("node_id").notNull(),
    seq: bigint("seq", { mode: "number" }).default(0).notNull(),
    /** The update the artifact's text is up to date with. Smaller than `seq` while people are typing. */
    snapshotSeq: bigint("snapshot_seq", { mode: "number" }).default(0).notNull(),
    createdAt: stamp("created_at"),
  },
  (t) => [
    primaryKey({ name: "drive_doc_pkey", columns: [t.nodeId] }),
    foreignKey({
      name: "drive_doc_node_id_workspace_fkey",
      columns: [t.nodeId, t.workspaceId],
      foreignColumns: [driveNode.id, driveNode.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    unique("drive_doc_node_workspace_unique").on(t.nodeId, t.workspaceId),
  ],
);

/** One Yjs update of a document, in the order they were accepted. Compaction replaces the old ones with one that holds their sum. */
export const docUpdate = zetta.table(
  "doc_update",
  {
    workspaceId: inWorkspace(),
    nodeId: uuid("node_id").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    update: bytes("update").notNull(),
    userId: text("user_id").references(() => user.id, {
      onDelete: "set null",
      onUpdate: "restrict",
    }),
    createdAt: stamp("created_at"),
  },
  (t) => [
    primaryKey({ name: "doc_update_pkey", columns: [t.nodeId, t.seq] }),
    foreignKey({
      name: "doc_update_node_id_workspace_fkey",
      columns: [t.nodeId, t.workspaceId],
      foreignColumns: [driveDoc.nodeId, driveDoc.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("doc_update_user_id_idx").on(t.userId),
    check("doc_update_size_check", sql`octet_length(${t.update}) <= 8388608`),
  ],
);

/** The text of a document at a moment, kept so a person can look back and put an earlier text back. Numbers run from 1. */
export const docRevision = zetta.table(
  "doc_revision",
  {
    workspaceId: inWorkspace(),
    nodeId: uuid("node_id").notNull(),
    number: integer("number").notNull(),
    content: text("content").notNull(),
    /** Who made the last edit before it was kept; null when more than one person did, or it is not known. */
    userId: text("user_id").references(() => user.id, {
      onDelete: "set null",
      onUpdate: "restrict",
    }),
    createdAt: stamp("created_at"),
  },
  (t) => [
    primaryKey({ name: "doc_revision_pkey", columns: [t.nodeId, t.number] }),
    foreignKey({
      name: "doc_revision_node_id_workspace_fkey",
      columns: [t.nodeId, t.workspaceId],
      foreignColumns: [driveDoc.nodeId, driveDoc.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("doc_revision_user_id_idx").on(t.userId),
    check("doc_revision_number_check", sql`${t.number} >= 1`),
  ],
);
