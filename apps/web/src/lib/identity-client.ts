import { type InviteRole, WORKSPACE_ROLES } from "@zetta/core/workspace";
import z from "zod";

import { t } from "@/i18n";
import { serverOrigin } from "@/lib/server-origin";
import { invalidateAuthGuard } from "./auth-guard";

const identifier = z.string().min(1);
export const identityStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("anonymous") }).strict(),
  z.object({ state: z.literal("unenrolled"), userId: identifier }).strict(),
  z
    .object({
      state: z.literal("active"),
      userId: identifier,
      /** Administers their workspace: its owner or one of its administrators. */
      isAdmin: z.boolean(),
      /** The one person who set this server up. What belongs to the whole server is theirs alone to change. */
      isRoot: z.boolean().optional(),
      workspaceId: identifier.optional(),
      role: z.enum(WORKSPACE_ROLES).optional(),
      /** The person lost their workspace (removed, suspended, deleted) and works in none. */
      place: z.enum(["nowhere"]).optional(),
    })
    .strict(),
]);
const invitationSchema = z
  .object({
    invitationId: identifier,
    expiresAt: z.iso.datetime(),
    token: identifier,
  })
  .strict();
const pendingInvitationsSchema = z
  .object({
    items: z.array(
      z
        .object({
          invitationId: identifier,
          intendedEmail: z.string(),
          createdAt: z.iso.datetime(),
          expiresAt: z.iso.datetime(),
        })
        .strict(),
    ),
    nextCursor: z.string().nullable(),
  })
  .strict();
const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

export type IdentityStatus = z.infer<typeof identityStatusSchema>;

/** Runs the workspace the person is in: its owner or an administrator. */
export const isWorkspaceAdmin = (identity: IdentityStatus | undefined): boolean =>
  identity?.state === "active" && identity.isAdmin;
/**
 * True for the person who set this server up. What belongs to the whole server is theirs alone to change: its settings, the keys of its
 * own services, its updates. An answer that carries no `isRoot` comes from a server with one administrator, who is that person.
 */
export const isRootIdentity = (identity: IdentityStatus | undefined): boolean =>
  identity?.state === "active" && (identity.isRoot ?? identity.isAdmin);
export type IssuedInvitation = z.infer<typeof invitationSchema>;
export type PendingInvitation = z.infer<typeof pendingInvitationsSchema>["items"][number];
export type InvitationInput = {
  intendedEmail: string;
  intendedUserId?: string;
  /** What the person will be in the workspace. Left out: a member. */
  role?: InviteRole;
  /** One of the inviter's own bots, which becomes the new person's Chief. */
  chiefBotId?: string;
};
export type SignUpInput = {
  name: string;
  email: string;
  password: string;
  invitationToken?: string;
  /** First-run onboarding only: the server's setup key (ZETTA_SETUP_KEY, or ZETTA_CONNECTION_KEY when unset), proof that the caller owns the installation. */
  setupKey?: string;
};
export type IdentityFetch = (input: URL, init: RequestInit) => Promise<Response>;

export class IdentityRequestError extends Error {
  constructor(public readonly code: string) {
    super(identityErrorMessage(code));
    this.name = "IdentityRequestError";
  }
}

const ERROR_KEYS = {
  INVALID_REQUEST: "shell:identityError.invalidRequest",
  SIGN_IN_REQUIRED: "shell:identityError.signInRequired",
  ACCESS_DENIED: "shell:identityError.accessDenied",
  UNTRUSTED_ORIGIN: "shell:identityError.untrustedOrigin",
  ENROLLMENT_UNAVAILABLE: "shell:identityError.enrollmentUnavailable",
  SETUP_KEY_MISMATCH: "shell:identityError.setupKeyMismatch",
  SETUP_CLOSED: "shell:identityError.setupClosed",
  SIGNUP_FAILED: "shell:identityError.signUpFailed",
  INVALID_RESPONSE: "shell:identityError.invalidResponse",
} as const;

const isKnownCode = (code: string): code is keyof typeof ERROR_KEYS =>
  Object.hasOwn(ERROR_KEYS, code);

export function identityErrorMessage(code: string): string {
  return t(isKnownCode(code) ? ERROR_KEYS[code] : "shell:identityError.unavailable");
}

/** The text of a failure, from its code, in the language shown now. */
export function getIdentityError(error: unknown): string {
  return identityErrorMessage(
    error instanceof IdentityRequestError ? error.code : "IDENTITY_UNAVAILABLE",
  );
}

export function createIdentityClient(
  serverUrl: string,
  fetcher: IdentityFetch = fetch,
  options: { timeoutMs?: number } = {},
) {
  async function request<T>(
    path: string,
    schema: z.ZodType<T>,
    body?: object,
    signUp = false,
  ): Promise<T> {
    const controller = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    async function execute(): Promise<T> {
      let response: Response;
      try {
        response = await fetcher(new URL(path, serverUrl), {
          method: body ? "POST" : "GET",
          credentials: "include",
          cache: "no-store",
          signal: controller.signal,
          headers: body ? { "Content-Type": "application/json" } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch {
        throw new IdentityRequestError("IDENTITY_UNAVAILABLE");
      }
      let data: unknown;
      try {
        data = await response.json();
      } catch {
        throw new IdentityRequestError("INVALID_RESPONSE");
      }
      if (!response.ok) {
        const parsed = errorSchema.safeParse(data);
        throw new IdentityRequestError(
          signUp
            ? "SIGNUP_FAILED"
            : parsed.success
              ? parsed.data.error.code
              : "IDENTITY_UNAVAILABLE",
        );
      }
      const parsed = schema.safeParse(data);
      if (!parsed.success) throw new IdentityRequestError("INVALID_RESPONSE");
      return parsed.data;
    }
    try {
      return await Promise.race([
        execute(),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(() => {
            controller.abort();
            reject(new IdentityRequestError("IDENTITY_UNAVAILABLE"));
          }, options.timeoutMs ?? 20_000);
        }),
      ]);
    } finally {
      clearTimeout(deadline);
    }
  }
  return {
    status: () => request("/api/identity/status", identityStatusSchema),
    setup: () => request("/api/identity/setup", z.object({ required: z.boolean() }).strict()),
    verifySetupKey: (key: string) =>
      request("/api/identity/setup/key", z.object({ ok: z.literal(true) }).strict(), { key }),
    issue: (input: InvitationInput) =>
      request("/api/identity/invitations", invitationSchema, input),
    /** A page of the invitations that can still be used; `cursor` is the `nextCursor` of the page before. */
    pending: (cursor?: string) =>
      request(
        `/api/identity/invitations${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
        pendingInvitationsSchema,
      ),
    accept: (token: string) =>
      request("/api/identity/invitations/accept", z.object({ userId: identifier }).strict(), {
        token,
      }),
    revoke: (invitationId: string) =>
      request("/api/identity/invitations/revoke", z.object({ invitationId: identifier }).strict(), {
        invitationId,
      }),
    signUp: (input: SignUpInput) =>
      request(
        "/api/auth/sign-up/email",
        z.object({ user: z.object({ id: identifier }) }),
        input,
        true,
      ),
  };
}

function configuredClient() {
  const processEnv = typeof process === "undefined" ? undefined : process.env;
  const serverUrl =
    typeof window === "undefined" && processEnv?.SERVER_URL
      ? processEnv.SERVER_URL
      : serverOrigin();
  // A write (sign-up, accepting an invitation, setup) changes what the `_auth` guard should answer: drop its cache.
  return createIdentityClient(serverUrl, async (input, init) => {
    if (init.method !== "GET") invalidateAuthGuard();
    try {
      return await fetch(input, init);
    } finally {
      if (init.method !== "GET") invalidateAuthGuard();
    }
  });
}

export const identityClient = {
  status: () => configuredClient().status(),
  setup: () => configuredClient().setup(),
  verifySetupKey: (key: string) => configuredClient().verifySetupKey(key),
  issue: (input: InvitationInput) => configuredClient().issue(input),
  pending: (cursor?: string) => configuredClient().pending(cursor),
  accept: (token: string) => configuredClient().accept(token),
  revoke: (invitationId: string) => configuredClient().revoke(invitationId),
  signUp: (input: SignUpInput) => configuredClient().signUp(input),
};
