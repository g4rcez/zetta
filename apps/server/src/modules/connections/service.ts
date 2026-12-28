import { canSeeBot } from "../chat/bot-visibility";
import { COMPATIBLE_PROVIDER } from "@zetta/core/model-server";
import { AGUI_PROVIDER } from "@zetta/core/agui";
import { uuidv7 } from "@zetta/core/uuid";
import type { Database } from "@zetta/db";
import { and, eq } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";
import { botConnection } from "@zetta/db/schema/features";
import { AccessError, type ActiveActor } from "../identity/access";
import { audit } from "../features/audit";
import type { createConnectionStore } from "./store";
import { ConnectionStoreError } from "./store-contract";
import { sharedChiefOf } from "../workspaces/chief";

type Store = Awaited<ReturnType<typeof createConnectionStore>>;
export class ConnectionRequiredError extends Error {
  constructor(readonly keys: string[]) {
    super("CONNECTION_REQUIRED");
  }
}
export class ConnectionsUnavailableError extends Error {
  constructor() {
    super("CONNECTIONS_UNAVAILABLE");
  }
}

/** Provider -> the environment variable its native CLI reads. Only the bound, active key of the requesting user is injected, per run. */
export const PROVIDER_ENV: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  github: "GITHUB_TOKEN",
};
// jev, email and x have no CLI env var: their secrets are only used server-side (decision adapter, mailbox and X source readers).
// transcribe: the speech-to-text provider key of the installation (see transcribe/configured.ts), saved by an administrator only.
// speech: the same for speech out; push: the private VAPID key of the installation (docs/decisions/feedback-wave2-foundation.md).
// mailbox: the IMAP and SMTP password of one connected mailbox (modules/mail), saved by the mailbox's own route only.
// mailprovider: the key of the provider that hands out bot e-mail addresses (installation settings, administrator only).
// phone: the key of the telephony provider that gives bots phone numbers (installation settings, administrator only).
// phonetwilio: the Auth Token of the Twilio account (installation settings, administrator only), next to `phone` (Telnyx).
// waha: the API key of the WhatsApp server every person shares (installation settings, administrator only).
// compatible: a model on the person's own server (an address and a model name in `connection.config_base_url` and `config_model`, the key sealed, or the
// COMPATIBLE_NO_KEY placeholder). It has no CLI environment variable: the engine setup reads it through `readCompatibleConfig`.
export const PROVIDERS = [
  ...Object.keys(PROVIDER_ENV),
  "jev",
  "email",
  "x",
  "plugin",
  "machine",
  "transcribe",
  "speech",
  "push",
  "mailbox",
  "mailprovider",
  "phone",
  "phonetwilio",
  "waha",
  // The sealed token or key of an agent account (modules/engine-accounts): created, shown and removed there only.
  "engine",
  COMPATIBLE_PROVIDER,
  // A remote AG-UI agent: its address and framework in `config_base_url` and `config_model`, its optional header sealed (modules/agui).
  AGUI_PROVIDER,
];

export function createConnectionsService(db: Database, store?: Store) {
  const need = () => {
    if (!store) throw new ConnectionsUnavailableError();
    return store;
  };
  const visibleBot = async (a: ActiveActor, botId: string) => {
    const [b] = await db
      .select()
      .from(bot)
      .where(and(eq(bot.id, botId), eq(bot.archived, false)));
    // Also the bot someone shared with this person as their Chief, which may be private to its owner.
    const mine =
      b && ((await canSeeBot(db, a.userId, b)) || (await sharedChiefOf(db, a.userId))?.id === b.id);
    if (!b || !mine) throw new AccessError("NOT_FOUND");
    return b;
  };
  const byId = async (a: ActiveActor, id: string) =>
    (await need().listOwned(a, { limit: 1, ids: [id.toLowerCase()] })).items.find(
      (c) => c.id === id,
    );
  return {
    configured: () => Boolean(store),
    providers: PROVIDERS,
    /** One of the actor's connections, also a revoked one. Never look for it in a page of the list: it may be past the first hundred. */
    byId,
    /** The actor's connections, a page at a time, oldest first. `excludeProviders` leaves out the ones other screens manage. */
    listPage: (
      a: ActiveActor,
      input: {
        cursor?: string | undefined;
        limit?: number | undefined;
        excludeProviders?: string[] | undefined;
        provider?: string | undefined;
        state?: "active" | "revoked" | undefined;
        q?: string | undefined;
      } = {},
    ) => need().listOwned(a, input),
    /** How many of the actor's connections are active, the excluded providers left out. */
    async countActive(a: ActiveActor, excludeProviders: string[]) {
      let active = 0;
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<Store["listOwned"]>> = await need().listOwned(a, {
          limit: 100,
          excludeProviders,
          state: "active",
          ...(cursor ? { cursor } : {}),
        });
        active += page.items.length;
        cursor = page.nextCursor;
      } while (cursor);
      return active;
    },
    /** The secret is held only as bytes long enough to seal it, then zeroed by the store. Responses never include it. */
    async create(
      a: ActiveActor,
      v: { provider: string; label: string; secret: string; expiresAt?: number | null },
    ) {
      const c = await need().createApiKey(a, {
        operationId: uuidv7(),
        provider: v.provider,
        label: v.label,
        secret: new TextEncoder().encode(v.secret),
        expiresAt: v.expiresAt ?? null,
      });
      await audit(db, a.userId, {
        kind: "connection",
        outcome: "ok",
        subjectId: c.id,
        detail: "created",
      });
      return c;
    },
    /** The actor's own active `jev` key (newest first), or a failure: never any other credential. */
    async jevSecret(a: ActiveActor) {
      const mine = [
        ...(await need().listOwned(a, { limit: 100, provider: "jev", state: "active" })).items,
      ].sort((x, y) => y.createdAt - x.createdAt)[0];
      if (!mine) throw new ConnectionStoreError("not-found");
      return need().resolveForExecution(a, mine.id);
    },
    /** Decrypted secret of one of the actor's own active connections, for server-side use only (caller zeroes the buffer). */
    secretFor: (a: ActiveActor, id: string) => need().resolveForExecution(a, id),
    /** The current revision of one of the actor's own connections, which `replace` asks for. */
    async revisionOf(a: ActiveActor, id: string) {
      return (await need().listOwned(a, { limit: 1, ids: [id] })).items[0]?.revision;
    },
    /** Seals a new secret for one of the actor's own active connections, keeping its id (the store's replace: revision + 1). */
    async replace(a: ActiveActor, id: string, expectedRevision: number, secret: string) {
      const c = await need().replaceApiKey(a, {
        id,
        operationId: uuidv7(),
        expectedRevision,
        secret: new TextEncoder().encode(secret),
        expiresAt: null,
      });
      await audit(db, a.userId, {
        kind: "connection",
        outcome: "ok",
        subjectId: id,
        detail: "replaced",
      });
      return c;
    },
    async revoke(a: ActiveActor, id: string, expectedRevision: number) {
      const c = await need().revoke(a, { id, operationId: uuidv7(), expectedRevision });
      await audit(db, a.userId, {
        kind: "connection",
        outcome: "ok",
        subjectId: id,
        detail: "revoked",
      });
      return c;
    },
    /**
     * Trusted callers only (a future user-deletion flow); no route calls it. Removes the user's bot bindings (a RESTRICT reference to
     * their connections), then all of their connection data. The two steps are separate transactions: a failure in the second leaves
     * the connections in place and only the bindings gone, which the user can set again.
     */
    async purgeOwner(userId: string) {
      const s = need();
      await db.delete(botConnection).where(eq(botConnection.ownerUserId, userId));
      return s.purgeOwner(userId);
    },
    /** Binds one of the actor's own active connections to a required key of a bot they can use. Other users' bindings are separate rows. */
    async bind(a: ActiveActor, botId: string, key: string, connectionId: string) {
      const b = await visibleBot(a, botId);
      const req = b.requiredConnections.find((r) => r.key === key);
      if (!req) throw new AccessError("NOT_FOUND");
      const mine = await byId(a, connectionId);
      if (mine?.state !== "active" || mine.provider !== req.provider)
        throw new AccessError("NOT_FOUND");
      await db
        .insert(botConnection)
        .values({ botId, ownerUserId: a.userId, key, connectionId })
        .onConflictDoUpdate({
          target: [botConnection.botId, botConnection.ownerUserId, botConnection.key],
          // Also the moment: a refusal of the key chosen before says nothing about this one (`signInNeeds`).
          set: { connectionId, createdAt: new Date() },
        });
      return { botId, key, connectionId };
    },
    async unbind(a: ActiveActor, botId: string, key: string) {
      await db
        .delete(botConnection)
        .where(
          and(
            eq(botConnection.botId, botId),
            eq(botConnection.ownerUserId, a.userId),
            eq(botConnection.key, key),
          ),
        );
      return { botId, key };
    },
    /** Per-user status for a bot's required connections: bound+active, bound but unusable (revoked/expired), or missing. */
    async status(a: ActiveActor, botId: string) {
      const b = await visibleBot(a, botId);
      const bindings = await db
        .select()
        .from(botConnection)
        .where(and(eq(botConnection.botId, botId), eq(botConnection.ownerUserId, a.userId)));
      const ids = bindings.map((x) => x.connectionId).slice(0, 100);
      const mine = store && ids.length ? (await store.listOwned(a, { limit: 100, ids })).items : [];
      return b.requiredConnections.map((r) => {
        const bound = bindings.find((x) => x.key === r.key);
        const c = bound && mine.find((m) => m.id === bound.connectionId);
        return {
          key: r.key,
          provider: r.provider,
          /** The one the person chose, by its name: never its secret. */
          connection: c ? { id: c.id, label: c.label } : null,
          status: !bound
            ? ("missing" as const)
            : c && c.state === "active"
              ? ("ready" as const)
              : ("unusable" as const),
        };
      });
    },
    /**
     * Environment variables for one run of `b` by the requesting user. Fails closed: a missing, revoked, expired or foreign
     * binding raises ConnectionRequiredError and never falls back to any other credential. Returns the env and a disposer.
     */
    async envFor(
      a: ActiveActor,
      b: { id: string; requiredConnections: { key: string; provider: string }[] },
    ) {
      if (!b.requiredConnections.length) return { env: {} as Record<string, string>, dispose() {} };
      if (!store) throw new ConnectionRequiredError(b.requiredConnections.map((r) => r.key));
      const bindings = await db
        .select()
        .from(botConnection)
        .where(and(eq(botConnection.botId, b.id), eq(botConnection.ownerUserId, a.userId)));
      const env: Record<string, string> = {};
      const buffers: Buffer[] = [];
      const missing: string[] = [];
      const used: string[] = [];
      for (const r of b.requiredConnections) {
        const bound = bindings.find((x) => x.key === r.key);
        try {
          if (!bound || !PROVIDER_ENV[r.provider]) throw new ConnectionStoreError("not-found");
          const secret = await store.resolveForExecution(a, bound.connectionId);
          buffers.push(secret);
          used.push(bound.connectionId);
          env[PROVIDER_ENV[r.provider]!] = secret.toString("utf8");
        } catch {
          missing.push(r.key);
        }
      }
      if (missing.length) {
        buffers.forEach((x) => x.fill(0));
        throw new ConnectionRequiredError(missing);
      }
      // One event per credential a run reads. Plugin tool calls are audited as tool calls, so polling does not flood this trail.
      for (const connectionId of used)
        await audit(db, a.userId, {
          kind: "connection",
          outcome: "ok",
          botId: b.id,
          subjectId: connectionId,
          detail: "used",
        });
      return {
        env,
        dispose() {
          buffers.forEach((x) => x.fill(0));
        },
      };
    },
  };
}
export type ConnectionsService = ReturnType<typeof createConnectionsService>;
