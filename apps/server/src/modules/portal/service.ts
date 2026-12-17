/**
 * Client portals (plans/030): a person with no account opens a link and sees what was shared with them, leaves notes, and, with an
 * approver link, approves or asks for changes. The owner makes the portal and its links; a link is found by the hash of its token,
 * across workspaces, and everything after that runs in the portal's own workspace.
 */
import { createHash, randomBytes } from "node:crypto";
import { topics } from "@zetta/core/live-topics";
import { tenant, type Database } from "@zetta/db";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
  sql,
  type SQL,
} from "@zetta/db/query";
import { artifact } from "@zetta/db/schema/artifacts";
import { task } from "@zetta/db/schema/tasks";
import {
  PORTAL_ROLES,
  portal,
  portalAccess,
  portalItem,
  type PortalItemKind,
  type PortalRole,
  type PortalStatus,
} from "@zetta/db/schema/portals";
import { project } from "@zetta/db/schema/projects";
import { review, reviewNote, reviewVersion } from "@zetta/db/schema/reviews";
import type { ArtifactStore } from "../artifacts/store";
import { events } from "../events/bus";
import { audit } from "../features/audit";
import { AccessError, type ActiveActor } from "../identity/access";
import { keyset, type PageInput } from "../pagination";
import type { NoteAnchor, Reviews } from "../reviews/service";
import { readSetting, type SettingsReader } from "../settings/service";

export class PortalError extends Error {
  constructor(
    readonly code: "PORTALS_OFF" | "READ_ONLY" | "BAD_INPUT" | "BAD_STATE",
    message: string,
  ) {
    super(message);
  }
}

/** Every link starts with this, so a secret scanner can tell what it found. */
export const TOKEN_PREFIX = "zpt_";
const DAY = 86_400_000;
export const DEFAULT_LINK_DAYS = 30;
export const MAX_LINK_DAYS = 365;

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** What a request knows about the link it came in on. Never sent to the client whole. */
export type PortalContext = {
  portalId: string;
  workspaceId: string;
  ownerUserId: string;
  accessId: string;
  role: PortalRole;
  label: string;
  portalName: string;
};

export type PortalDeps = {
  reviews: Pick<Reviews, "externalNote" | "externalDecide">;
  artifacts: Pick<ArtifactStore, "pathOf">;
  settings?: SettingsReader | undefined;
  /** The owner as an actor, for the work done on their behalf (waking the bot). Null when they have left. */
  actorFor?: ((userId: string) => Promise<ActiveActor | null>) | undefined;
};

export function createPortals(db: Database, deps: PortalDeps) {
  const changed = (owner: string) => events.publish([owner], topics.portals);
  const mine = (a: ActiveActor, id: string) =>
    and(eq(portal.id, id), eq(portal.ownerUserId, a.userId));

  async function owned(a: ActiveActor, id: string) {
    const [row] = await db.select().from(portal).where(mine(a, id));
    if (!row) throw new AccessError("NOT_FOUND");
    return row;
  }

  async function enabled(workspaceId: string | undefined) {
    return (
      (await readSetting(
        deps.settings,
        "portals",
        workspaceId ? { organizationId: workspaceId } : {},
      )) === "on"
    );
  }

  async function mint(
    a: ActiveActor,
    portalId: string,
    v: { label: string; role: PortalRole; days: number },
  ) {
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const [row] = await db
      .insert(portalAccess)
      .values({
        portalId,
        tokenHash: hashOf(token),
        label: v.label,
        role: v.role,
        expiresAt: new Date(Date.now() + v.days * DAY),
      })
      .returning();
    await audit(db, a.userId, {
      kind: "portal",
      outcome: "ok",
      subjectId: row!.id,
      detail: "link",
    });
    return { access: accessView(row!), token };
  }

  const accessView = (r: typeof portalAccess.$inferSelect) => ({
    id: r.id,
    label: r.label,
    role: r.role,
    expiresAt: r.expiresAt.toISOString(),
    revokedAt: r.revokedAt?.toISOString() ?? null,
    lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  });

  /** An item of this portal, or a not-found that says nothing about whether the review exists elsewhere. */
  async function itemOf(ctx: PortalContext, reviewId: string) {
    const [row] = await db
      .select()
      .from(portalItem)
      .where(and(eq(portalItem.portalId, ctx.portalId), eq(portalItem.reviewId, reviewId)));
    if (!row) throw new AccessError("NOT_FOUND");
    return row;
  }

  const service = {
    /** Whether client portals are turned on for a workspace. */
    isOn: enabled,

    // ---------------------------------------------------------------- the owner's side

    async create(a: ActiveActor, v: { name: string; projectId?: string | undefined }) {
      if (!(await enabled(a.workspaceId)))
        throw new PortalError("PORTALS_OFF", "Client portals are turned off.");
      const name = v.name.trim();
      if (!name || name.length > 120)
        throw new PortalError("BAD_INPUT", "A name is 1 to 120 characters.");
      if (v.projectId) {
        const [p] = await db
          .select({ id: project.id })
          .from(project)
          .where(eq(project.id, v.projectId));
        if (!p) throw new AccessError("NOT_FOUND");
      }
      const [row] = await db
        .insert(portal)
        .values({ ownerUserId: a.userId, name, projectId: v.projectId ?? null })
        .returning();
      await audit(db, a.userId, {
        kind: "portal",
        outcome: "ok",
        subjectId: row!.id,
        detail: "created",
      });
      changed(a.userId);
      return row!;
    },

    /** The portals of this person, with how many items wait on whom. */
    async list(a: ActiveActor, input: PageInput = {}) {
      const k = keyset(
        [
          { expr: portal.updatedAt, type: "timestamptz" },
          { expr: portal.id, type: "uuid" },
        ],
        "desc",
        input,
      );
      // Written with table aliases: Drizzle leaves the table off a column in a query with one table, and these are correlated.
      const count = (where: string): SQL<number> =>
        sql`(select count(*)::int from "zetta"."portal_item" pi inner join "zetta"."review" r on r.id = pi.review_id
          where pi.portal_id = "zetta"."portal"."id" and ${sql.raw(where)})`;
      const rows = await db
        .select({
          ...getTableColumns(portal),
          withClient: count("r.status in ('in_review', 'draft')"),
          needsYou: count("r.status = 'changes_requested'"),
          approved: count("r.status = 'approved'"),
          links: sql<number>`(select count(*)::int from "zetta"."portal_access" pa where pa.portal_id = "zetta"."portal"."id"
            and pa.revoked_at is null and pa.expires_at > now())`,
          cursorKey: k.key,
        })
        .from(portal)
        .where(and(eq(portal.ownerUserId, a.userId), k.after))
        .orderBy(...k.orderBy)
        .limit(k.limit);
      return k.page(rows);
    },

    /** A portal with its items and its links. The tokens are not here: they were shown once. */
    async get(a: ActiveActor, id: string) {
      const p = await owned(a, id);
      const items = await db
        .select({
          id: portalItem.id,
          kind: portalItem.kind,
          state: portalItem.state,
          reviewId: portalItem.reviewId,
          taskId: portalItem.taskId,
          title: sql<string>`coalesce(${review.title}, ${task.title})`,
          status: sql<string>`coalesce(${review.status}, ${task.status})`,
          openNotes: sql<number>`(select count(*)::int from ${reviewNote} where ${reviewNote.reviewId} = ${portalItem.reviewId}
            and ${reviewNote.status} = 'open' and ${reviewNote.authorKind} = 'external')`,
        })
        .from(portalItem)
        .leftJoin(review, eq(review.id, portalItem.reviewId))
        .leftJoin(task, eq(task.id, portalItem.taskId))
        .where(eq(portalItem.portalId, id))
        .orderBy(desc(portalItem.createdAt));
      const links = await db
        .select()
        .from(portalAccess)
        .where(eq(portalAccess.portalId, id))
        .orderBy(desc(portalAccess.createdAt));
      return { portal: p, items, links: links.map(accessView) };
    },

    async update(
      a: ActiveActor,
      id: string,
      v: { name?: string | undefined; status?: PortalStatus | undefined },
    ) {
      const p = await owned(a, id);
      if (p.status === "revoked")
        throw new PortalError("BAD_STATE", "This portal is closed for good.");
      const name = v.name === undefined ? p.name : v.name.trim();
      if (!name || name.length > 120)
        throw new PortalError("BAD_INPUT", "A name is 1 to 120 characters.");
      const [row] = await db
        .update(portal)
        .set({ name, status: v.status ?? p.status, updatedAt: new Date() })
        .where(eq(portal.id, id))
        .returning();
      if (v.status && v.status !== p.status)
        await audit(db, a.userId, {
          kind: "portal",
          outcome: "ok",
          subjectId: id,
          detail: v.status === "paused" ? "paused" : v.status === "revoked" ? "closed" : "resumed",
        });
      changed(a.userId);
      return row!;
    },

    /** Deletes a portal with its links and items. The reviews stay. */
    async remove(a: ActiveActor, id: string) {
      await owned(a, id);
      await db.delete(portal).where(eq(portal.id, id));
      await audit(db, a.userId, {
        kind: "portal",
        outcome: "ok",
        subjectId: id,
        detail: "deleted",
      });
      changed(a.userId);
      return { id };
    },

    /** Shows a review of the owner's in the portal. */
    async addItem(a: ActiveActor, id: string, v: { kind: PortalItemKind; refId: string }) {
      await owned(a, id);
      if (v.kind === "review") {
        const [r] = await db
          .select({ id: review.id })
          .from(review)
          .where(and(eq(review.id, v.refId), eq(review.ownerUserId, a.userId)));
        if (!r) throw new AccessError("NOT_FOUND");
      } else {
        const [t] = await db.select({ id: task.id }).from(task).where(eq(task.id, v.refId));
        if (!t) throw new AccessError("NOT_FOUND");
      }
      const [row] = await db
        .insert(portalItem)
        .values({
          portalId: id,
          kind: v.kind,
          reviewId: v.kind === "review" ? v.refId : null,
          taskId: v.kind === "task" ? v.refId : null,
        })
        .onConflictDoNothing()
        .returning();
      await db.update(portal).set({ updatedAt: new Date() }).where(eq(portal.id, id));
      await audit(db, a.userId, { kind: "portal", outcome: "ok", subjectId: id, detail: "item" });
      changed(a.userId);
      return row ?? null;
    },

    async removeItem(a: ActiveActor, id: string, itemId: string) {
      await owned(a, id);
      await db
        .delete(portalItem)
        .where(and(eq(portalItem.id, itemId), eq(portalItem.portalId, id)));
      changed(a.userId);
      return { id: itemId };
    },

    /** Makes a link. The token is in the answer once and nowhere else. */
    async createAccess(
      a: ActiveActor,
      id: string,
      v: { label: string; role?: PortalRole | undefined; days?: number | undefined },
    ) {
      const p = await owned(a, id);
      if (!(await enabled(a.workspaceId)))
        throw new PortalError("PORTALS_OFF", "Client portals are turned off.");
      if (p.status === "revoked")
        throw new PortalError("BAD_STATE", "This portal is closed for good.");
      const label = v.label.trim();
      const role = v.role ?? "viewer";
      const days = v.days ?? DEFAULT_LINK_DAYS;
      if (!label || label.length > 120)
        throw new PortalError("BAD_INPUT", "A label is 1 to 120 characters.");
      if (!PORTAL_ROLES.includes(role))
        throw new PortalError("BAD_INPUT", "That role does not exist.");
      if (!Number.isInteger(days) || days < 1 || days > MAX_LINK_DAYS)
        throw new PortalError("BAD_INPUT", `A link lasts 1 to ${MAX_LINK_DAYS} days.`);
      const made = await mint(a, id, { label, role, days });
      changed(a.userId);
      return made;
    },

    /** Closes a link and makes a new one for the same person: the old address stops working at once. */
    async rotateAccess(a: ActiveActor, id: string, accessId: string) {
      await owned(a, id);
      const [old] = await db
        .select()
        .from(portalAccess)
        .where(and(eq(portalAccess.id, accessId), eq(portalAccess.portalId, id)));
      if (!old) throw new AccessError("NOT_FOUND");
      await db
        .update(portalAccess)
        .set({ revokedAt: old.revokedAt ?? new Date() })
        .where(eq(portalAccess.id, accessId));
      const made = await mint(a, id, { label: old.label, role: old.role, days: DEFAULT_LINK_DAYS });
      await audit(db, a.userId, {
        kind: "portal",
        outcome: "ok",
        subjectId: accessId,
        detail: "rotated",
      });
      changed(a.userId);
      return made;
    },

    async revokeAccess(a: ActiveActor, id: string, accessId: string) {
      await owned(a, id);
      const [row] = await db
        .update(portalAccess)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(portalAccess.id, accessId),
            eq(portalAccess.portalId, id),
            isNull(portalAccess.revokedAt),
          ),
        )
        .returning();
      if (row)
        await audit(db, a.userId, {
          kind: "portal",
          outcome: "ok",
          subjectId: accessId,
          detail: "revoked",
        });
      changed(a.userId);
      return { id: accessId };
    },

    // ---------------------------------------------------------------- the client's side

    /**
     * Who a link is, or null: wrong, expired, revoked, a portal that is paused or closed, or portals turned off. The caller answers all
     * of them the same way. On success the request works in the portal's workspace.
     */
    async open(token: string): Promise<PortalContext | null> {
      if (!token.startsWith(TOKEN_PREFIX) || token.length > 80) return null;
      const [acc] = await tenant.scan(() =>
        db
          .select()
          .from(portalAccess)
          .where(
            and(
              eq(portalAccess.tokenHash, hashOf(token)),
              isNull(portalAccess.revokedAt),
              gt(portalAccess.expiresAt, new Date()),
            ),
          ),
      );
      if (!acc) return null;
      tenant.claim(acc.workspaceId);
      const run = <T>(work: () => Promise<T>) => tenant.run(acc.workspaceId, work);
      return run(async () => {
        const [p] = await db
          .select()
          .from(portal)
          .where(and(eq(portal.id, acc.portalId), eq(portal.status, "active")));
        if (!p) return null;
        if (!(await enabled(acc.workspaceId))) return null;
        // Looked at once a minute at most, so a page that reloads does not write for every view.
        if (!acc.lastSeenAt || Date.now() - acc.lastSeenAt.getTime() > 60_000)
          await db
            .update(portalAccess)
            .set({ lastSeenAt: new Date() })
            .where(eq(portalAccess.id, acc.id));
        return {
          portalId: p.id,
          workspaceId: acc.workspaceId,
          ownerUserId: p.ownerUserId,
          accessId: acc.id,
          role: acc.role,
          label: acc.label,
          portalName: p.name,
        };
      });
    },

    /** What the page shows: the items, with the notes people outside the workspace wrote. Never the owner's own notes. */
    async view(ctx: PortalContext) {
      const items = await db
        .select()
        .from(portalItem)
        .where(eq(portalItem.portalId, ctx.portalId))
        .orderBy(asc(portalItem.createdAt));
      const reviewIds = items.flatMap((i) => (i.reviewId ? [i.reviewId] : []));
      const taskIds = items.flatMap((i) => (i.taskId ? [i.taskId] : []));
      const reviews = reviewIds.length
        ? await db
            .select()
            .from(review)
            .where(and(inArray(review.id, reviewIds), eq(review.ownerUserId, ctx.ownerUserId)))
        : [];
      const versions = reviewIds.length
        ? await db
            .select({
              id: reviewVersion.id,
              reviewId: reviewVersion.reviewId,
              number: reviewVersion.number,
              changeNote: reviewVersion.changeNote,
              createdAt: reviewVersion.createdAt,
            })
            .from(reviewVersion)
            .where(inArray(reviewVersion.reviewId, reviewIds))
            .orderBy(asc(reviewVersion.number))
        : [];
      const notes = reviewIds.length
        ? await db
            .select()
            .from(reviewNote)
            .where(
              and(inArray(reviewNote.reviewId, reviewIds), eq(reviewNote.authorKind, "external")),
            )
            .orderBy(asc(reviewNote.createdAt))
        : [];
      const tasks = taskIds.length
        ? await db
            .select({ id: task.id, title: task.title, status: task.status })
            .from(task)
            .where(inArray(task.id, taskIds))
        : [];
      return {
        portal: { name: ctx.portalName, role: ctx.role, label: ctx.label },
        reviews: reviews.map((r) => ({
          id: r.id,
          title: r.title,
          kind: r.kind,
          status: r.status,
          state: items.find((i) => i.reviewId === r.id)?.state ?? "shown",
          currentVersionId: r.currentVersionId,
          versions: versions
            .filter((v) => v.reviewId === r.id)
            .map((v) => ({
              id: v.id,
              number: v.number,
              changeNote: v.changeNote,
              createdAt: v.createdAt.toISOString(),
            })),
          notes: notes
            .filter((n) => n.reviewId === r.id)
            .map((n) => ({
              id: n.id,
              versionId: n.versionId,
              authorName: n.externalName,
              anchorKind: n.anchorKind,
              timeMs: n.timeMs,
              x: n.x,
              y: n.y,
              w: n.w,
              h: n.h,
              body: n.body,
              status: n.status,
              createdAt: n.createdAt.toISOString(),
            })),
        })),
        tasks,
      };
    },

    async note(
      ctx: PortalContext,
      reviewId: string,
      v: { body: string; anchor: NoteAnchor; name: string; versionId?: string | undefined },
    ) {
      await itemOf(ctx, reviewId);
      return deps.reviews.externalNote(ctx.ownerUserId, reviewId, {
        ...v,
        viaAccess: ctx.accessId,
      });
    },

    async decide(ctx: PortalContext, reviewId: string, decision: "approve" | "changes") {
      if (ctx.role !== "approver")
        throw new PortalError("READ_ONLY", "This link can read and leave notes only.");
      const item = await itemOf(ctx, reviewId);
      const actor = deps.actorFor ? await deps.actorFor(ctx.ownerUserId) : null;
      const row = await deps.reviews.externalDecide(
        ctx.ownerUserId,
        actor,
        reviewId,
        decision,
        ctx.accessId,
      );
      await db
        .update(portalItem)
        .set({ state: decision === "approve" ? "approved" : "changes_requested" })
        .where(eq(portalItem.id, item.id));
      return row;
    },

    /** The stored file of one version of one of the portal's reviews. */
    async file(ctx: PortalContext, reviewId: string, versionId: string) {
      await itemOf(ctx, reviewId);
      const [row] = await db
        .select({ file: artifact })
        .from(reviewVersion)
        .innerJoin(artifact, eq(artifact.id, reviewVersion.artifactId))
        .where(and(eq(reviewVersion.id, versionId), eq(reviewVersion.reviewId, reviewId)));
      if (!row) throw new AccessError("NOT_FOUND");
      return { row: row.file, path: deps.artifacts.pathOf(row.file) };
    },
  };
  return service;
}

export type Portals = ReturnType<typeof createPortals>;
