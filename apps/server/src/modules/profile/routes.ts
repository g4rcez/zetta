import { isAvatarWire, type AvatarValue } from "@zetta/core/avatar";
import { isTimeZone, PROFILE_LIMITS, profileTextProblem } from "@zetta/core/person-profile";
import { Elysia } from "elysia";
import { z } from "zod";
import { accessFail, createGuardedRoute, fail } from "../http-response";
import { AccessError, type createIdentityAccess } from "../identity/access";
import { AvatarRefError, resolveAvatar, type AvatarStore } from "../avatars/store";
import { pageArray, pageQuery } from "../pagination";
import type { PeopleDirectory } from "../people/directory";
import { CurrentSessionError, type ProfileStore } from "./store";

export type ProfileServices = {
  access: ReturnType<typeof createIdentityAccess>;
  profile: ProfileStore;
  /** What members may read about each other (`GET /api/people`). */
  people: PeopleDirectory;
  /** The id of the session the request belongs to, so the list can say "this device". */
  currentSessionId: (headers: Headers) => Promise<string | undefined>;
  /** Reads the pictures an avatar link points at. */
  avatars?: AvatarStore;
  /** Called after one of the person's sessions was ended, so their other devices refresh the list. */
  onSessionsChanged?: (userId: string) => void;
};

/** A profile line: trimmed, at most `max` characters, plain text. `multiline` keeps line breaks (the "about" text). */
const line = (max: number, multiline = false) =>
  z
    .string()
    .trim()
    .max(max)
    .superRefine((v, ctx) => {
      const problem = profileTextProblem(v, multiline);
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    });

// The name, the picture and the profile lines change here. The email is not part of it: changing it needs a verification the app does not have.
const patch = z.strictObject({
  jobTitle: line(PROFILE_LIMITS.jobTitle).optional(),
  department: line(PROFILE_LIMITS.department).optional(),
  about: line(PROFILE_LIMITS.about, true).optional(),
  // Empty means "the browser's"; anything else must be a real IANA name.
  timezone: z
    .string()
    .trim()
    .max(PROFILE_LIMITS.timezone)
    .refine((v) => v === "" || isTimeZone(v))
    .optional(),
  contact: line(PROFILE_LIMITS.contact).optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((s) => !/\p{Cc}/u.test(s))
    .optional(),
  // An uploaded picture may come back as the link the server gave for it (see `resolveAvatar`).
  avatar: z.custom<AvatarValue>(isAvatarWire).nullable().optional(),
});

const peopleQuery = pageQuery.extend({
  q: z.string().optional(),
  userId: z.string().min(1).max(200).optional(),
});

function mapError(e: unknown) {
  if (e instanceof AccessError) return accessFail(e);
  if (e instanceof CurrentSessionError)
    return fail(409, "CURRENT_SESSION", "This is the device you are using. Sign out instead.");
  if (e instanceof AvatarRefError)
    return fail(400, "INVALID_AVATAR", "That picture is not available. Choose it again.");
  if (e instanceof z.ZodError)
    return fail(400, "INVALID_REQUEST", "Check the details and try again.");
  return fail(500, "UNAVAILABLE", "Something went wrong. Please retry.");
}

export function createProfileRoutes(
  { access, profile, people, currentSessionId, avatars, onSessionsChanged }: ProfileServices,
  trustedOrigins: readonly string[],
): Elysia {
  const g = createGuardedRoute({
    access: {
      requireActive: async (headers) => ({
        actor: await access.requireActive(headers),
        sessionId: await currentSessionId(headers),
      }),
    },
    trustedOrigins,
    mapError,
  });
  // Typed as a plain Elysia: one more typed route group makes the chain in app.ts too large for TypeScript to represent.
  return (
    new Elysia({ prefix: "/api", normalize: false })
      .get(
        "/profile",
        g(async ({ actor: { actor } }) => ({ profile: await profile.get(actor) })),
      )
      .patch(
        "/profile",
        g(async ({ actor: { actor }, body }) => {
          const input = patch.parse(body);
          const avatar = await resolveAvatar(avatars, actor, input.avatar);
          return {
            profile: await profile.update(
              actor,
              avatar === undefined ? input : { ...input, avatar },
            ),
          };
        }),
      )
      // The members of this installation, with the lines each one wrote about themselves. No email. `q` narrows by name, title, department;
      // `userId` reads one member (an empty list when they are not one).
      .get(
        "/people",
        g(async ({ query }) => {
          const input = peopleQuery.parse(query);
          const q = (input.q ?? "").trim().toLowerCase().slice(0, 100);
          const all = await people.list();
          const shown = all.filter(
            (p) =>
              (!input.userId || p.userId === input.userId) &&
              (!q || [p.name, p.title, p.department].some((f) => f.toLowerCase().includes(q))),
          );
          return pageArray(shown, input);
        }),
      )
      .get(
        "/profile/sessions",
        g(async ({ actor: { actor, sessionId }, query }) =>
          profile.sessionsPage(actor, sessionId, pageQuery.parse(query)),
        ),
      )
      // Signs another device out. Not the one asking: that is /api/auth/sign-out.
      .delete(
        "/profile/sessions/:id",
        g(async ({ actor: { actor, sessionId }, params }) => {
          const id = z.string().min(1).max(200).parse(params.id);
          await profile.revokeSession(actor, sessionId, id);
          onSessionsChanged?.(actor.userId);
          return { ok: true };
        }),
      ) as unknown as Elysia
  );
}
