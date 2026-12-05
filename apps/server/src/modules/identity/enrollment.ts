import { createHash, randomBytes } from "node:crypto";
import { uuidv7 } from "@zetta/core/uuid";
import { isInviteRole, type InviteRole } from "@zetta/core/workspace";
import type { Database } from "@zetta/db";
import { user } from "@zetta/db/schema/auth";
import {
  identityAudit,
  installationIdentity,
  invitation,
  membership,
} from "@zetta/db/schema/identity";
import { and, eq, gt, isNull, or, sql, type SQL } from "@zetta/db/query";
import { keyset, type PageInput } from "../pagination";

/** Supplied only by trusted server authentication, never deserialized from a request body.
 * Email and authority are deliberately absent: both are re-read under transaction locks.
 */
export type EnrollmentActor = Readonly<{ userId: string }>;

export class EnrollmentUnavailableError extends Error {
  constructor() {
    super(
      "Enrollment is unavailable. Sign in with the intended account or ask the administrator for a new invitation.",
    );
    this.name = "EnrollmentUnavailableError";
  }
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type AuditEvent = "invite-issued" | "invite-revoked" | "invite-consumed";
export type EnrollmentTransaction = Transaction;

/**
 * What the workspace layer adds to enrollment (modules/workspaces/identity-hooks.ts). Each one runs inside the enrollment transaction,
 * after the identity locks and the invitation write, so the workspace rows commit or roll back with the membership. A hook that throws
 * makes the whole operation unavailable. With no hooks the service is the installation-wide one: only the installation admin invites.
 */
export type EnrollmentHooks = Readonly<{
  /**
   * Which invitations are the business of the workspace the person works in: an administrator of one workspace lists and revokes no
   * other's. Without a workspace layer there is one workspace, and all of them are its.
   */
  within?: (tx: Transaction, userId: string) => Promise<SQL>;
  /** Whether a person who is not the installation admin may send and revoke invitations. */
  administers?: (tx: Transaction, userId: string) => Promise<boolean>;
  issued?: (
    tx: Transaction,
    grant: Readonly<{
      invitationId: string;
      issuerUserId: string;
      issuerIsRoot: boolean;
      role: InviteRole;
      chiefBotId: string | null;
    }>,
  ) => Promise<void>;
  accepted?: (
    tx: Transaction,
    joined: Readonly<{ invitationId: string; userId: string }>,
  ) => Promise<void>;
}>;

function unavailable(): never {
  throw new EnrollmentUnavailableError();
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function body(
  value: unknown,
  required: string[],
  optional: string[] = [],
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return unavailable();
  const fields = Object.keys(value);
  if (
    fields.some((key) => !required.includes(key) && !optional.includes(key)) ||
    required.some((key) => !fields.includes(key))
  ) {
    return unavailable();
  }
  return value as Record<string, unknown>;
}

function actorId(actor: EnrollmentActor): string {
  const value = body(actor, ["userId"]);
  if (!nonempty(value.userId)) return unavailable();
  return value.userId;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function audit(
  tx: Transaction,
  eventKind: AuditEvent,
  actorUserId: string,
  invitationId: string,
  subjectUserId: string | null,
) {
  await tx.insert(identityAudit).values({
    id: uuidv7(),
    eventKind,
    actorKind: "user",
    actorUserId,
    subjectUserId,
    invitationId,
    occurredAt: sql`clock_timestamp()`,
  });
}

/** Lock all account/FK targets before sorted memberships; never upgrade after membership. */
async function lockIdentity(
  tx: Transaction,
  userId: string,
  scope: Readonly<{
    adminOnly: boolean;
    intendedUserId?: string | null;
    administers?: EnrollmentHooks["administers"];
  }>,
) {
  const [installation] = await tx
    .select({ adminUserId: installationIdentity.adminUserId })
    .from(installationIdentity)
    .where(eq(installationIdentity.id, 1))
    .for("update");
  if (!installation) return unavailable();
  const memberIds = [...new Set([installation.adminUserId, userId])].sort();
  const accountIds = [
    ...new Set([...memberIds, ...(scope.intendedUserId ? [scope.intendedUserId] : [])]),
  ].sort();
  const accounts = new Map<string, Readonly<{ userId: string; email: string }>>();
  for (const id of accountIds) {
    const [account] = await tx
      .select({ userId: user.id, email: user.email })
      .from(user)
      .where(eq(user.id, id))
      .for("update");
    if (!account || account.userId !== id) return unavailable();
    accounts.set(id, account);
  }
  const statuses = new Map<string, "active" | "removed">();
  const revisions = new Map<string, number>();
  for (const id of memberIds) {
    const [member] = await tx
      .select({ status: membership.status, activationRevision: membership.activationRevision })
      .from(membership)
      .where(eq(membership.userId, id))
      .for("update");
    if (member) {
      if (
        (member.status !== "active" && member.status !== "removed") ||
        !Number.isInteger(member.activationRevision) ||
        member.activationRevision < 1 ||
        member.activationRevision > 2147483647
      )
        return unavailable();
      statuses.set(id, member.status);
      revisions.set(id, member.activationRevision);
    }
  }
  const account = accounts.get(userId);
  if (!account || statuses.get(installation.adminUserId) !== "active") return unavailable();
  const isRoot = installation.adminUserId === userId;
  // Who else may do an admin-only operation is the workspace layer's answer, asked now that every identity lock is held.
  if (scope.adminOnly && !isRoot) {
    if (statuses.get(userId) !== "active" || !scope.administers) return unavailable();
    if (!(await scope.administers(tx, userId))) return unavailable();
  }
  return {
    ...account,
    isRoot,
    membershipStatus: statuses.get(userId),
    activationRevision: revisions.get(userId),
  };
}

/** Concrete Drizzle transactions; the only injection is the current Database's
 * transaction method. No services/env/connection are imported or initialized.
 * All failures are intentionally opaque, including driver errors with SQL params.
 */
export function createEnrollmentService(
  db: Pick<Database, "transaction">,
  hooks: EnrollmentHooks = {},
) {
  async function safely<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch {
      throw new EnrollmentUnavailableError();
    }
  }

  return {
    issueInvitation(actor: EnrollmentActor, input: unknown) {
      return safely(async () => {
        const userId = actorId(actor);
        const fields = body(input, ["intendedEmail"], ["intendedUserId", "role", "chiefBotId"]);
        if (
          typeof fields.intendedEmail !== "string" ||
          !/^[^\s@]+@[^\s@]+$/.test(fields.intendedEmail)
        )
          return unavailable();
        if (fields.intendedUserId !== undefined && !nonempty(fields.intendedUserId))
          return unavailable();
        const intendedEmail = fields.intendedEmail.toLowerCase();
        const intendedUserId =
          typeof fields.intendedUserId === "string" ? fields.intendedUserId : null;
        if (fields.role !== undefined && !isInviteRole(fields.role)) return unavailable();
        if (
          fields.chiefBotId !== undefined &&
          (typeof fields.chiefBotId !== "string" || !UUID.test(fields.chiefBotId))
        )
          return unavailable();
        const role: InviteRole = isInviteRole(fields.role) ? fields.role : "member";
        const chiefBotId = typeof fields.chiefBotId === "string" ? fields.chiefBotId : null;
        // A role or a Chief is a workspace matter: without that layer there is nobody to honour it.
        if ((role !== "member" || chiefBotId) && !hooks.issued) return unavailable();
        return db.transaction(
          async (tx) => {
            const issuer = await lockIdentity(tx, userId, {
              adminOnly: true,
              intendedUserId,
              administers: hooks.administers,
            });
            const token = randomBytes(32).toString("base64url");
            const [issued] = await tx
              .insert(invitation)
              .values({
                id: uuidv7(),
                tokenHash: tokenHash(token),
                intendedEmail,
                intendedUserId,
                issuedByUserId: userId,
                createdAt: sql`statement_timestamp()`,
                expiresAt: sql`statement_timestamp() + interval '24 hours'`,
              })
              .returning({ invitationId: invitation.id, expiresAt: invitation.expiresAt });
            if (!issued) return unavailable();
            await audit(tx, "invite-issued", userId, issued.invitationId, intendedUserId);
            await hooks.issued?.(tx, {
              invitationId: issued.invitationId,
              issuerUserId: userId,
              issuerIsRoot: issuer.isRoot,
              role,
              chiefBotId,
            });
            // This is the sole raw-token response. No other operation returns token data.
            return { ...issued, token };
          },
          { isolationLevel: "read committed" },
        );
      });
    },

    /**
     * Invitations that can still be used, newest first, a page at a time: not revoked, not consumed, not expired. Never returns token
     * data. Admin-only: the route checks it.
     */
    listPendingInvitations(actor: EnrollmentActor, input: PageInput = {}) {
      // Read outside `safely`, so a cursor that cannot be read is a bad request and not "unavailable".
      const k = keyset(
        [
          { expr: invitation.createdAt, type: "timestamptz" },
          { expr: invitation.id, type: "text" },
        ],
        "desc",
        input,
      );
      return safely(async () => {
        const userId = actorId(actor);
        return db.transaction(
          async (tx) => {
            const theirs = await hooks.within?.(tx, userId);
            return k.page(
              await tx
                .select({
                  invitationId: invitation.id,
                  intendedEmail: invitation.intendedEmail,
                  createdAt: invitation.createdAt,
                  expiresAt: invitation.expiresAt,
                  cursorKey: k.key,
                })
                .from(invitation)
                .where(
                  and(
                    isNull(invitation.revokedAt),
                    isNull(invitation.consumedAt),
                    gt(invitation.expiresAt, sql`clock_timestamp()`),
                    theirs,
                    k.after,
                  ),
                )
                .orderBy(...k.orderBy)
                .limit(k.limit),
            );
          },
          { isolationLevel: "read committed" },
        );
      });
    },

    revokeInvitation(actor: EnrollmentActor, input: unknown) {
      return safely(async () => {
        const userId = actorId(actor);
        const fields = body(input, ["invitationId"]);
        if (!nonempty(fields.invitationId)) return unavailable();
        const invitationId = fields.invitationId;
        return db.transaction(
          async (tx) => {
            await lockIdentity(tx, userId, { adminOnly: true, administers: hooks.administers });
            const theirs = await hooks.within?.(tx, userId);
            const [revoked] = await tx
              .update(invitation)
              .set({ revokedAt: sql`clock_timestamp()` })
              .where(
                and(
                  eq(invitation.id, invitationId),
                  theirs,
                  isNull(invitation.revokedAt),
                  isNull(invitation.consumedAt),
                  gt(invitation.expiresAt, sql`clock_timestamp()`),
                ),
              )
              .returning({ invitationId: invitation.id });
            if (!revoked) return unavailable();
            await audit(tx, "invite-revoked", userId, revoked.invitationId, null);
            return revoked;
          },
          { isolationLevel: "read committed" },
        );
      });
    },

    acceptInvitation(actor: EnrollmentActor, input: unknown) {
      return safely(async () => {
        const userId = actorId(actor);
        const fields = body(input, ["token"]);
        if (
          typeof fields.token !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(fields.token) ||
          Buffer.from(fields.token, "base64url").toString("base64url") !== fields.token
        )
          return unavailable();
        const hash = tokenHash(fields.token);
        return db.transaction(
          async (tx) => {
            const account = await lockIdentity(tx, userId, { adminOnly: false });
            // Do not consume an invitation when membership is already active.
            if (account.membershipStatus === "active" || account.activationRevision === 2147483647)
              return unavailable();
            const nextRevision = (account.activationRevision ?? 0) + 1;
            const [claimed] = await tx
              .update(invitation)
              .set({ consumedAt: sql`clock_timestamp()`, consumedByUserId: account.userId })
              .where(
                and(
                  eq(invitation.tokenHash, hash),
                  eq(invitation.intendedEmail, account.email.toLowerCase()),
                  or(
                    isNull(invitation.intendedUserId),
                    eq(invitation.intendedUserId, account.userId),
                  ),
                  isNull(invitation.revokedAt),
                  isNull(invitation.consumedAt),
                  isNull(invitation.consumedByUserId),
                  gt(invitation.expiresAt, sql`clock_timestamp()`),
                ),
              )
              .returning({ invitationId: invitation.id });
            if (!claimed) return unavailable();
            // One persistent membership row; reactivation changes identity state only.
            // Never resume schedules or mark any readiness evidence satisfied here.
            const [activated] = await tx
              .insert(membership)
              .values({
                userId: account.userId,
                activationRevision: 1,
                status: "active",
                joinedAt: sql`clock_timestamp()`,
                updatedAt: sql`clock_timestamp()`,
                removedAt: null,
              })
              .onConflictDoUpdate({
                target: membership.userId,
                set: {
                  activationRevision: nextRevision,
                  status: "active",
                  removedAt: null,
                  updatedAt: sql`clock_timestamp()`,
                },
                setWhere:
                  and(
                    eq(membership.status, "removed"),
                    eq(membership.activationRevision, account.activationRevision ?? 0),
                  ) ?? unavailable(),
              })
              .returning({ userId: membership.userId });
            if (!activated) return unavailable();
            await audit(
              tx,
              "invite-consumed",
              account.userId,
              claimed.invitationId,
              account.userId,
            );
            await hooks.accepted?.(tx, {
              invitationId: claimed.invitationId,
              userId: account.userId,
            });
            return activated;
          },
          { isolationLevel: "read committed" },
        );
      });
    },
  };
}
