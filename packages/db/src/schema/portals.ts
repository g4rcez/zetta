import { sql } from "drizzle-orm";
import { check, foreignKey, index, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { zetta } from "./pg-schema";
import { inWorkspace } from "./workspace-table";

import { user } from "./auth";
import { project } from "./projects";
import { review } from "./reviews";
import { task } from "./tasks";

const restrict = { onDelete: "restrict", onUpdate: "restrict" } as const;
const setNull = { onDelete: "set null", onUpdate: "restrict" } as const;
const stamp = (name: string) => timestamp(name, { withTimezone: true }).defaultNow().notNull();

/** A portal that is `paused` shows nothing until it is turned on; `revoked` is closed for good. */
export const PORTAL_STATUSES = ["active", "paused", "revoked"] as const;
export type PortalStatus = (typeof PORTAL_STATUSES)[number];

/** What a link may do. A `viewer` reads and leaves notes; an `approver` also approves or asks for changes. */
export const PORTAL_ROLES = ["viewer", "approver"] as const;
export type PortalRole = (typeof PORTAL_ROLES)[number];

export const PORTAL_ITEM_KINDS = ["review", "task"] as const;
export type PortalItemKind = (typeof PORTAL_ITEM_KINDS)[number];

/** Where an item stands with the client. */
export const PORTAL_ITEM_STATES = ["shown", "approved", "changes_requested"] as const;
export type PortalItemState = (typeof PORTAL_ITEM_STATES)[number];

/**
 * A page a client opens from a link, with no account: the items shared with them. One portal per client. Its owner is a person of the
 * workspace; the links are `portal_access`.
 */
export const portal = zetta.table(
  "portal",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, restrict),
    name: text("name").notNull(),
    projectId: uuid("project_id").references(() => project.id, setNull),
    status: text("status", { enum: PORTAL_STATUSES }).default("active").notNull(),
    createdAt: stamp("created_at"),
    updatedAt: stamp("updated_at"),
  },
  (t) => [
    unique("portal_id_workspace_unique").on(t.id, t.workspaceId),
    index("portal_owner_updated_idx").on(t.ownerUserId, t.updatedAt.desc()),
    index("portal_project_id_idx").on(t.projectId),
    check("portal_name_check", sql`length(btrim(${t.name})) between 1 and 120`),
    check("portal_status_check", sql`${t.status} in ('active', 'paused', 'revoked')`),
  ],
);

/**
 * One link into a portal. The token is shown once, when the link is made; only its hash is kept. The link is found by that hash across
 * workspaces (`tenant.scan`, like a device's credential), and everything after runs in the portal's own workspace.
 */
export const portalAccess = zetta.table(
  "portal_access",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    portalId: uuid("portal_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** Who the link was made for, in the owner's words ("Ana at Acme"). Written to the trail beside what the link does. */
    label: text("label").notNull(),
    role: text("role", { enum: PORTAL_ROLES }).default("viewer").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: stamp("created_at"),
  },
  (t) => [
    unique("portal_access_token_hash_unique").on(t.tokenHash),
    foreignKey({
      name: "portal_access_portal_id_workspace_fkey",
      columns: [t.portalId, t.workspaceId],
      foreignColumns: [portal.id, portal.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("portal_access_portal_id_idx").on(t.portalId),
    check("portal_access_label_check", sql`length(btrim(${t.label})) between 1 and 120`),
    check("portal_access_role_check", sql`${t.role} in ('viewer', 'approver')`),
  ],
);

/** A review or a task shown in a portal. The id of the thing is in the column of its kind, so a deleted one takes its item with it. */
export const portalItem = zetta.table(
  "portal_item",
  {
    workspaceId: inWorkspace(),
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    portalId: uuid("portal_id").notNull(),
    kind: text("kind", { enum: PORTAL_ITEM_KINDS }).notNull(),
    reviewId: uuid("review_id").references(() => review.id, {
      onDelete: "cascade",
      onUpdate: "restrict",
    }),
    taskId: uuid("task_id").references(() => task.id, {
      onDelete: "cascade",
      onUpdate: "restrict",
    }),
    state: text("state", { enum: PORTAL_ITEM_STATES }).default("shown").notNull(),
    createdAt: stamp("created_at"),
  },
  (t) => [
    unique("portal_item_review_unique").on(t.portalId, t.reviewId),
    unique("portal_item_task_unique").on(t.portalId, t.taskId),
    foreignKey({
      name: "portal_item_portal_id_workspace_fkey",
      columns: [t.portalId, t.workspaceId],
      foreignColumns: [portal.id, portal.workspaceId],
    })
      .onDelete("cascade")
      .onUpdate("restrict"),
    index("portal_item_review_id_idx").on(t.reviewId),
    index("portal_item_task_id_idx").on(t.taskId),
    check("portal_item_kind_check", sql`${t.kind} in ('review', 'task')`),
    check("portal_item_state_check", sql`${t.state} in ('shown', 'approved', 'changes_requested')`),
    check(
      "portal_item_ref_check",
      sql`(${t.kind} = 'review' and ${t.reviewId} is not null and ${t.taskId} is null)
        or (${t.kind} = 'task' and ${t.taskId} is not null and ${t.reviewId} is null)`,
    ),
  ],
);
