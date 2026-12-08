import type { AvatarValue } from "@zetta/core/avatar";
import { avatarOut } from "../avatars/out";
import type { ProfileLines } from "@zetta/core/person-profile";
import type { Database } from "@zetta/db";
import { and, desc, eq, gt, sql } from "@zetta/db/query";
import { session, user } from "@zetta/db/schema/auth";
import { userPreference } from "@zetta/db/schema/preferences";
import { audit } from "../features/audit";
import { AccessError, type ActiveActor } from "../identity/access";
import { keyset, type PageInput } from "../pagination";
import { sessionView, type SessionRow } from "./session-view";

export type { SessionRow } from "./session-view";

/** Asked to end the session the request itself belongs to: that is signing out, not removing a device. */
export class CurrentSessionError extends Error {
  constructor() {
    super("This is the device in use. Sign out instead.");
  }
}

export type Profile = {
  name: string;
  email: string;
  avatar: AvatarValue | null;
} & ProfileLines;
export type ProfilePatch = { name?: string; avatar?: AvatarValue | null } & Partial<ProfileLines>;
export function createProfileStore(db: Database) {
  async function get(a: ActiveActor): Promise<Profile> {
    const [row] = await db
      .select({
        name: user.name,
        email: user.email,
        avatar: userPreference.avatar,
        jobTitle: userPreference.jobTitle,
        department: userPreference.department,
        about: userPreference.about,
        timezone: userPreference.timezone,
        contact: userPreference.contact,
      })
      .from(user)
      .leftJoin(userPreference, eq(userPreference.ownerUserId, user.id))
      .where(eq(user.id, a.userId));
    if (!row) throw new AccessError("NOT_FOUND");
    // No preference row yet: every line is "not written".
    return {
      name: row.name,
      email: row.email,
      avatar: avatarOut("user", a.userId, row.avatar),
      jobTitle: row.jobTitle ?? "",
      department: row.department ?? "",
      about: row.about ?? "",
      timezone: row.timezone ?? "",
      contact: row.contact ?? "",
    };
  }
  return {
    get,
    async update(a: ActiveActor, patch: ProfilePatch): Promise<Profile> {
      await db.transaction(async (tx) => {
        if (patch.name !== undefined)
          await tx
            .update(user)
            .set({ name: patch.name, updatedAt: new Date() })
            .where(eq(user.id, a.userId));
        // The picture and the profile lines live in the preference row: one upsert for whatever of them changed.
        const lines = {
          ...(patch.avatar !== undefined && { avatar: patch.avatar }),
          ...(patch.jobTitle !== undefined && { jobTitle: patch.jobTitle }),
          ...(patch.department !== undefined && { department: patch.department }),
          ...(patch.about !== undefined && { about: patch.about }),
          ...(patch.timezone !== undefined && { timezone: patch.timezone }),
          ...(patch.contact !== undefined && { contact: patch.contact }),
        };
        if (Object.keys(lines).length > 0)
          await tx
            .insert(userPreference)
            .values({ ownerUserId: a.userId, ...lines })
            .onConflictDoUpdate({
              target: userPreference.ownerUserId,
              set: { ...lines, updatedAt: new Date() },
            });
      });
      return get(a);
    },
    /** The person's own sessions that have not expired: this browser first, then the newest. */
    async sessions(a: ActiveActor, currentId: string | undefined): Promise<SessionRow[]> {
      const rows = await db
        .select({
          id: session.id,
          userAgent: session.userAgent,
          ipAddress: session.ipAddress,
          createdAt: session.createdAt,
          client: session.client,
          lastActiveAt: session.lastActiveAt,
        })
        .from(session)
        .where(and(eq(session.userId, a.userId), gt(session.expiresAt, new Date())))
        .orderBy(desc(session.createdAt));
      const now = new Date();
      const list = rows.map((r) => sessionView(r, currentId, now));
      return [
        ...list.filter((r) => r.device === "this"),
        ...list.filter((r) => r.device === "other"),
      ];
    },

    /** `sessions`, a page at a time, in the same order. */
    async sessionsPage(a: ActiveActor, currentId: string | undefined, input: PageInput = {}) {
      const current = sql`(${session.id} = ${currentId ?? ""})`;
      const k = keyset(
        [
          // `true` sorts first when descending: this browser.
          { expr: current, type: "boolean" },
          // The column has no time zone and holds UTC.
          { expr: sql`(${session.createdAt} at time zone 'UTC')`, type: "timestamptz" },
          { expr: session.id, type: "text" },
        ],
        "desc",
        input,
      );
      const page = k.page(
        await db
          .select({
            id: session.id,
            userAgent: session.userAgent,
            ipAddress: session.ipAddress,
            createdAt: session.createdAt,
            client: session.client,
            lastActiveAt: session.lastActiveAt,
            cursorKey: k.key,
          })
          .from(session)
          .where(and(eq(session.userId, a.userId), gt(session.expiresAt, new Date()), k.after))
          .orderBy(...k.orderBy)
          .limit(k.limit),
      );
      const now = new Date();
      return { ...page, items: page.items.map((r): SessionRow => sessionView(r, currentId, now)) };
    },

    /**
     * Signs one of the person's other devices out: its session row goes, so its next request is refused. It never touches the session the
     * request belongs to (that is signing out) or anyone else's.
     */
    async revokeSession(a: ActiveActor, currentId: string | undefined, id: string) {
      if (id === currentId) throw new CurrentSessionError();
      const gone = await db
        .delete(session)
        .where(and(eq(session.id, id), eq(session.userId, a.userId)))
        .returning({ id: session.id });
      if (gone.length === 0) throw new AccessError("NOT_FOUND");
      await audit(db, a.userId, {
        kind: "connection",
        outcome: "ok",
        subjectId: id,
        detail: "session:revoked",
      });
    },
  };
}
export type ProfileStore = ReturnType<typeof createProfileStore>;
