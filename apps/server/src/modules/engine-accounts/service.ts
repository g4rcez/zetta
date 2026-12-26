// Agent accounts: each person connects their own subscription or key to an engine, and a run uses the account of whoever pays for
// it. Nothing here starts a CLI for a turn: the runner asks `forRun` (chat/harness.ts `setRunAccounts`) and gets the variables.
import { rm } from "node:fs/promises";
import {
  ACCOUNT_NEEDS_CONTAINER,
  type AccountEngine,
  accountRuntime,
  type AccountScope,
  type RunPlace,
  ACCOUNT_LABEL_MAX,
  ACCOUNT_SECRET,
  defaultAccountLabel,
  ENGINE_SIGN_IN,
  isAccountEngine,
  isKeyProvider,
  isWorkspaceUse,
  OWN_USES,
  SHARED_ACCOUNT,
  WORKSPACE_USES,
  type SharedAccount,
  signInMethod,
} from "@zetta/core/engine-accounts";
import type { Database } from "@zetta/db";
import { and, asc, eq, getTableColumns, gt, inArray, ne, or, sql, type SQL } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { bot } from "@zetta/db/schema/chat";
import { botClaudeConfig } from "@zetta/db/schema/bot-claude";
import {
  botEngine,
  botEngineFallback,
  engineAccount,
  engineAccountCooldown,
  type CooldownReason,
} from "@zetta/db/schema/engine-accounts";
import { connection } from "@zetta/db/schema/connections";
import { botPlacement } from "@zetta/db/schema/devices";
import { botConnection } from "@zetta/db/schema/features";
import { membership } from "@zetta/db/schema/identity";
import { chiefShare, workspaceMember } from "@zetta/db/schema/workspaces";
import { thinkingFor } from "@zetta/harness/models";
import { dockerConfig, HarnessError, type NativeHarness, type RunAccount } from "../chat/harness";
import type { ConnectionsService } from "../connections/service";
import { ConnectionStoreError } from "../connections/store-contract";
import { AccessError, type ActiveActor } from "../identity/access";
import { accountFolder, attach, keyPlace, withKey } from "./adapters";
import type { LimitNotice, UnmeteredReason } from "@zetta/core/account-limits";
import type { LimitTarget } from "./limits";
import type { LastRun, SignInNeed } from "../chat/bot-status";
import { keyset, type PageInput } from "../pagination";

/** How long an account rests after a limit when the engine did not say when it starts over. */
export const DEFAULT_COOLDOWN_MS = 30 * 60_000;
/** The most backup accounts one bot lists. */
export const MAX_FALLBACKS = 5;

export class EngineAccountError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "INVALID" | "UNAVAILABLE" | "NEEDS_CONTAINER",
    message: string,
  ) {
    super(message);
  }
}

type Row = typeof engineAccount.$inferSelect;
type BotRow = typeof bot.$inferSelect;
/** What a person sees of an account. Never a secret, never a path. */
export type AccountView = ReturnType<typeof view>;
const view = (row: Row) => ({
  id: row.id,
  engine: row.engine,
  kind: row.kind,
  provider: row.provider,
  label: row.label,
  use: row.use,
  state: row.state,
  checkedAt: row.checkedAt,
  createdAt: row.createdAt,
});

export type EngineAccountDeps = {
  /** The sealed store of secrets. Without it (no connection key on this server) only a CLI's own sign-in can be an account. */
  connections?: Pick<ConnectionsService, "configured" | "create" | "secretFor" | "revoke" | "byId">;
  /** The setting `serverLogin`: may a person with no account run on the server's own sign-in. */
  serverLogin?: () => Promise<"allowed" | "off">;
  /** A fresh actor for a person, or null when they are no longer a member: a secret is only read as its owner. */
  actorFor: (userId: string) => Promise<ActiveActor | null>;
  audit?: (userId: string, event: { subjectId: string; detail: string }) => void;
  /** Where bot runs happen. Replaced in tests. */
  place?: () => RunPlace;
  /** How many people use this server, in every workspace together. Replaced in tests. */
  people?: () => Promise<number>;
};

export function createEngineAccounts(db: Database, deps: EngineAccountDeps) {
  /**
   * Whether a person with no account runs on the server's own sign-in. Never on a server for many organizations (`ZETTA_MODE=app`): one
   * organization would spend another's subscription, so each brings its own.
   */
  const serverLogin = async () =>
    process.env.ZETTA_MODE === "app"
      ? ("off" as const)
      : ((await deps.serverLogin?.()) ?? "allowed");
  const place = deps.place ?? (() => (dockerConfig() ? "container" : "host"));
  // `membership` is one table for the whole server, outside the wall between workspaces: this counts everyone on it.
  const people =
    deps.people ??
    (async () =>
      (
        await db
          .select({ userId: membership.userId })
          .from(membership)
          .where(eq(membership.status, "active"))
          .limit(2)
      ).length);
  /** Whether bots can run on people's accounts here (see `accountRuntime`). */
  const runtime = async () => {
    const where = place();
    return where === "container" ? ("ready" as const) : accountRuntime(where, await people());
  };
  const requireRuntime = async () => {
    if ((await runtime()) === "needs_container")
      throw new EngineAccountError("NEEDS_CONTAINER", ACCOUNT_NEEDS_CONTAINER);
  };
  const mine = (actor: ActiveActor) => eq(engineAccount.ownerUserId, actor.userId);
  /** A person's own accounts: an account they connected for the workspace is not one of them. */
  const personal = inArray(engineAccount.use, [...OWN_USES]);
  const forWorkspaceUse = inArray(engineAccount.use, [...WORKSPACE_USES]);
  const record = (userId: string, subjectId: string, detail: string) =>
    deps.audit?.(userId, { subjectId, detail });

  async function owned(actor: ActiveActor, id: string): Promise<Row> {
    const [row] = await db
      .select()
      .from(engineAccount)
      .where(and(eq(engineAccount.id, id), mine(actor)));
    if (!row) throw new EngineAccountError("NOT_FOUND", "That account is not yours.");
    return row;
  }

  /**
   * Makes room for the account a person just connected, which is the one they mean to use: whatever was their default for the engine
   * steps down, in the same transaction. Also one that is signed out, so that trying it again later never makes two defaults.
   */
  async function stepDown(tx: Pick<Database, "update">, userId: string, engine: AccountEngine) {
    await tx
      .update(engineAccount)
      .set({ use: "extra", updatedAt: new Date() })
      .where(
        and(
          eq(engineAccount.ownerUserId, userId),
          eq(engineAccount.engine, engine),
          eq(engineAccount.use, "default"),
        ),
      );
  }

  async function markChecked(id: string, signedIn: boolean) {
    await db
      .update(engineAccount)
      .set({
        state: signedIn ? "active" : "signed_out",
        checkedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(engineAccount.id, id), inArray(engineAccount.state, ["active", "signed_out"])));
  }

  /** Whether a run with no account may use the folder of the server's own user: allowed here, and the person was not refused one. */
  const mayUseServerLogin = async (userId: string, engine: AccountEngine) =>
    (await serverLogin()) === "allowed" && !(await refusedOnly(userId, engine));

  const label = (given: string | undefined, fallback: string) => {
    const text = (given ?? "").trim() || fallback;
    if (text.length > ACCOUNT_LABEL_MAX)
      throw new EngineAccountError(
        "INVALID",
        `A name has at most ${ACCOUNT_LABEL_MAX} characters.`,
      );
    return text;
  };

  /** Among accounts a CLI can use, the ones of the provider the model names: only Pi speaks to several by the model alone. */
  const fitting = (rows: Row[], engine: AccountEngine, model: string | null | undefined) => {
    const provider = engine === "pi" && model?.includes("/") ? model.split("/")[0] : undefined;
    return provider ? rows.filter((row) => row.provider === provider) : [];
  };

  /** Of the workspace's active accounts of an engine: the one in use, or for Pi one of the model's provider. */
  const pickWorkspace = (rows: Row[], engine: AccountEngine, model?: string | null) => {
    const match = fitting(rows, engine, model);
    const among = match.length ? match : rows.filter((row) => row.use === "workspace");
    return among.find((row) => row.use === "workspace") ?? among[0];
  };
  /** Of a person's active accounts of an engine: the one they chose for the bot, else one that fits the model, else their default. */
  const pickOwn = (
    rows: Row[],
    engine: AccountEngine,
    chosenId: string | null | undefined,
    model?: string | null,
  ) => {
    const chosen = rows.find((row) => row.id === chosenId);
    if (chosen) return chosen;
    const match = fitting(rows, engine, model);
    const among = match.length ? match : rows;
    return among.find((row) => row.use === "default") ?? among[0];
  };

  /**
   * The workspace's account a run of this engine uses: the one in use, or for Pi one of the model's provider. A spare is never taken
   * only because the one in use stopped working.
   */
  async function workspaceAccount(engine: AccountEngine, model?: string | null) {
    const rows = await db
      .select()
      .from(engineAccount)
      .where(
        and(forWorkspaceUse, eq(engineAccount.engine, engine), eq(engineAccount.state, "active")),
      )
      .orderBy(asc(engineAccount.createdAt));
    return pickWorkspace(rows, engine, model);
  }

  /** Only an owner or an administrator connects, picks or removes an account of the workspace. */
  function requireWorkspaceAdmin(actor: ActiveActor) {
    if (!actor.isAdmin) throw new AccessError("ACCESS_DENIED");
  }

  /**
   * The place a newly connected workspace account takes: the one in use when none holds it, else a spare. A signed-out one holding it
   * steps down, so the account just connected is the one used.
   */
  async function workspacePlace(engine: AccountEngine) {
    const [holder] = await db
      .select({ id: engineAccount.id, state: engineAccount.state })
      .from(engineAccount)
      .where(and(eq(engineAccount.use, "workspace"), eq(engineAccount.engine, engine)))
      .limit(1);
    if (!holder) return "workspace" as const;
    if (holder.state === "active") return "workspace_extra" as const;
    await db
      .update(engineAccount)
      .set({ use: "workspace_extra", updatedAt: new Date() })
      .where(eq(engineAccount.id, holder.id));
    return "workspace" as const;
  }

  /** The account in use was removed: the oldest working spare takes its place. */
  async function promoteSpare(engine: AccountEngine) {
    const [next] = await db
      .select({ id: engineAccount.id })
      .from(engineAccount)
      .where(
        and(
          eq(engineAccount.use, "workspace_extra"),
          eq(engineAccount.engine, engine),
          eq(engineAccount.state, "active"),
        ),
      )
      .orderBy(asc(engineAccount.createdAt))
      .limit(1);
    if (next)
      await db
        .update(engineAccount)
        .set({ use: "workspace", updatedAt: new Date() })
        .where(eq(engineAccount.id, next.id));
  }

  /** A name no other account in the same list has: two sign-ins would both read "Subscription". */
  async function freeLabel(
    base: string,
    actor: ActiveActor,
    engine: AccountEngine,
    scope: AccountScope,
  ) {
    const rows = await db
      .select({ label: engineAccount.label })
      .from(engineAccount)
      .where(
        and(
          eq(engineAccount.engine, engine),
          ne(engineAccount.state, "pending"),
          scope === "workspace" ? forWorkspaceUse : and(mine(actor), personal),
        ),
      );
    const taken = new Set(rows.map((row) => row.label));
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base.slice(0, ACCOUNT_LABEL_MAX - 4)} ${n}`;
    return name;
  }

  /** The person connected an account to this engine, and the engine refused every one: they sign in again, not on someone else's. */
  async function refusedOnly(userId: string, engine: AccountEngine) {
    const [row] = await db
      .select({ id: engineAccount.id })
      .from(engineAccount)
      .where(
        and(
          eq(engineAccount.ownerUserId, userId),
          eq(engineAccount.engine, engine),
          eq(engineAccount.state, "signed_out"),
          personal,
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  /**
   * The account a person's run of this engine uses: the one they chose for the bot; for Pi, whose model names its provider
   * (`xai/grok-4.7`), one of that provider; else their default, else any active one of theirs. A bot's owner may have chosen an
   * account of the workspace: it is returned also when signed out, for the run to be refused rather than billed to another.
   */
  async function accountOf(
    userId: string,
    engine: AccountEngine,
    botId?: string,
    model?: string | null,
  ) {
    const [choice] = botId
      ? await db
          .select({ accountId: botEngine.accountId })
          .from(botEngine)
          .where(and(eq(botEngine.botId, botId), eq(botEngine.userId, userId)))
      : [];
    if (choice?.accountId) {
      const [named] = await db
        .select()
        .from(engineAccount)
        .where(
          and(
            eq(engineAccount.id, choice.accountId),
            eq(engineAccount.engine, engine),
            forWorkspaceUse,
            ne(engineAccount.state, "pending"),
          ),
        );
      if (named) return named;
    }
    const rows = await db
      .select()
      .from(engineAccount)
      .where(
        and(
          eq(engineAccount.ownerUserId, userId),
          eq(engineAccount.engine, engine),
          eq(engineAccount.state, "active"),
          personal,
        ),
      )
      .orderBy(asc(engineAccount.createdAt));
    return pickOwn(rows, engine, choice?.accountId, model);
  }

  /** Whose account pays for a bot's run: its owner's for a shared Chief everywhere and for a bot shared in rooms there, else the asker's. */
  async function payerOf(
    b: Pick<BotRow, "id" | "ownerUserId" | "sharedAccount">,
    askerUserId: string,
    room: boolean,
  ) {
    if (b.ownerUserId === askerUserId) return askerUserId;
    if (b.sharedAccount === "everyone") return b.ownerUserId;
    if (room && b.sharedAccount === "owner_in_rooms") return b.ownerUserId;
    const [shared] = await db
      .select({ botId: chiefShare.botId })
      .from(chiefShare)
      .where(and(eq(chiefShare.userId, askerUserId), eq(chiefShare.botId, b.id)));
    return shared ? b.ownerUserId : askerUserId;
  }

  /** Of these bots, the Chiefs someone shared with this person: their owner pays (see `payerOf`). */
  async function sharedChiefsOf(userId: string, botIds: readonly string[]) {
    const rows = await db
      .select({ botId: chiefShare.botId })
      .from(chiefShare)
      .where(and(eq(chiefShare.userId, userId), inArray(chiefShare.botId, [...botIds])));
    return new Set(rows.map((s) => s.botId));
  }
  /** `payerOf` outside a room, for a bot whose shares were read already. */
  const payerFrom = (
    b: Pick<BotRow, "id" | "ownerUserId" | "sharedAccount">,
    userId: string,
    sharedChiefs: ReadonlySet<string>,
  ) => (b.sharedAccount === "everyone" || sharedChiefs.has(b.id) ? b.ownerUserId : userId);
  /**
   * The choice `accountOf` and `workspaceAccount` make, for many bots in two reads. `named`: the workspace's account chosen for the bot,
   * also when signed out. `own`: the payer's active one. `workspace`: the one a run falls back to. `gone`: the payer connected an account
   * and the engine refused it.
   */
  async function accountChoices(bots: readonly { id: string; payer: string }[]) {
    const payers = [...new Set(bots.map((b) => b.payer))];
    const [accounts, choices] = await Promise.all([
      db
        .select()
        .from(engineAccount)
        .where(
          and(
            ne(engineAccount.state, "pending"),
            or(and(inArray(engineAccount.ownerUserId, payers), personal), forWorkspaceUse),
          ),
        )
        .orderBy(asc(engineAccount.createdAt)),
      db
        .select()
        .from(botEngine)
        .where(
          and(
            inArray(
              botEngine.botId,
              bots.map((b) => b.id),
            ),
            inArray(botEngine.userId, payers),
          ),
        ),
    ]);
    const active = (list: Row[]) => list.filter((a) => a.state === "active");
    return (b: { id: string; payer: string; model: string | null }, engine: AccountEngine) => {
      const chosenId = choices.find((c) => c.botId === b.id && c.userId === b.payer)?.accountId;
      const ofEngine = accounts.filter((a) => a.engine === engine);
      const shared = ofEngine.filter((a) => isWorkspaceUse(a.use));
      const own = ofEngine.filter((a) => a.ownerUserId === b.payer && !isWorkspaceUse(a.use));
      return {
        named: shared.find((a) => a.id === chosenId),
        own: pickOwn(active(own), engine, chosenId, b.model),
        workspace: pickWorkspace(active(shared), engine, b.model),
        gone: own.some((a) => a.state === "signed_out"),
      };
    };
  }

  // ---------------------------------------------------------------------------------------------- backup accounts

  /**
   * The accounts a bot lists to fall back on for one payer, in order, as rows. Checked again here, whatever was saved: only the payer's
   * own accounts and the workspace's are used, for the bot's engine, and still signed in. Never another person's account.
   */
  async function fallbackRows(payer: string, botId: string, engine: AccountEngine): Promise<Row[]> {
    const rows = await db
      .select({ account: engineAccount })
      .from(botEngineFallback)
      .innerJoin(engineAccount, eq(engineAccount.id, botEngineFallback.accountId))
      .where(and(eq(botEngineFallback.botId, botId), eq(botEngineFallback.userId, payer)))
      .orderBy(asc(botEngineFallback.position));
    return rows
      .map((r) => r.account)
      .filter(
        (a) =>
          a.engine === engine &&
          a.state === "active" &&
          (a.ownerUserId === payer
            ? (OWN_USES as readonly string[]).includes(a.use)
            : (WORKSPACE_USES as readonly string[]).includes(a.use)),
      );
  }

  /** The accounts that are resting now, with when each starts again. A moment past is not resting: nothing needs to clear it. */
  async function resting(ids: string[]): Promise<Map<string, Date>> {
    if (!ids.length) return new Map();
    const rows = await db
      .select({ id: engineAccountCooldown.accountId, until: engineAccountCooldown.untilAt })
      .from(engineAccountCooldown)
      .where(
        and(
          inArray(engineAccountCooldown.accountId, ids),
          gt(engineAccountCooldown.untilAt, new Date()),
        ),
      );
    return new Map(rows.map((r) => [r.id, r.until]));
  }

  /** The account in use and the backups after it, in the order they are tried. */
  const inOrder = (primary: Row, backups: Row[]) => [
    primary,
    ...backups.filter((b) => b.id !== primary.id),
  ];

  /** A reset time the engine named is used if it is plausible (a minute to 45 days away); else the default rest. */
  function restUntil(limit: LimitNotice | undefined, now = Date.now()) {
    const named = limit?.resetsAt ? Date.parse(limit.resetsAt) : Number.NaN;
    const ok = Number.isFinite(named) && named > now + 60_000 && named < now + 45 * 24 * 3600_000;
    return new Date(ok ? named : now + DEFAULT_COOLDOWN_MS);
  }

  /** The accounts a run of this bot may use, who pays, and which are resting. Null when the bot lists no backup. */
  async function plan(payer: string, b: { id: string; harness: string; model: string | null }) {
    if (!isAccountEngine(b.harness)) return null;
    const backups = await fallbackRows(payer, b.id, b.harness);
    if (!backups.length) return null;
    const primary =
      (await accountOf(payer, b.harness, b.id, b.model)) ??
      (await workspaceAccount(b.harness, b.model));
    if (!primary) return null;
    const ordered = inOrder(primary, backups);
    return { ordered, resting: await resting(ordered.map((a) => a.id)) };
  }

  /** The accounts of the workspace, and what this server and this person may do: what the list answers beside the person's own. */
  async function around(actor: ActiveActor) {
    // Everyone in the workspace sees which engines it covers: its people run on the one in use when they have none of their own.
    const shared = await db
      .select()
      .from(engineAccount)
      .where(and(forWorkspaceUse, ne(engineAccount.state, "pending")))
      .orderBy(asc(engineAccount.createdAt));
    return {
      workspace: shared.map(view),
      mayConnectForWorkspace: actor.isAdmin,
      sealed: Boolean(deps.connections?.configured()),
      serverLogin: await serverLogin(),
      runtime: await runtime(),
    };
  }

  /** The workspace whose people's accounts this person may read: an owner or an administrator of it. */
  function overviewWorkspace(actor: ActiveActor) {
    if (!actor.isAdmin || !actor.workspaceId) throw new AccessError("ACCESS_DENIED");
    return actor.workspaceId;
  }

  /** One account to read the limits of: its secret is opened as its owner at the moment a reader asks, and wiped when it is read. */
  const targetOf = (row: Row): LimitTarget => ({
    id: row.id,
    engine: row.engine,
    kind: row.kind,
    provider: row.provider,
    state: row.state,
    folder: accountFolder(row.id),
    secret: async () => {
      if (!row.connectionId || !deps.connections) return undefined;
      const owner = await deps.actorFor(row.ownerUserId);
      if (!owner) return undefined;
      const secret = await deps.connections.secretFor(owner, row.connectionId);
      try {
        return secret.toString("utf8");
      } finally {
        secret.fill(0);
      }
    },
  });

  /**
   * The accounts of the people of a workspace, with nothing that names or opens one. `cursorKey` is the position of a row in a page; a
   * read of the whole list leaves it null.
   */
  const readOverview = (
    workspaceId: string,
    cursorKey: SQL<string[]>,
    where: SQL | undefined,
    order: SQL[],
  ) =>
    db
      .select({
        userId: engineAccount.ownerUserId,
        id: engineAccount.id,
        engine: engineAccount.engine,
        kind: engineAccount.kind,
        state: engineAccount.state,
        use: engineAccount.use,
        cursorKey,
      })
      .from(engineAccount)
      .innerJoin(
        workspaceMember,
        and(
          eq(workspaceMember.userId, engineAccount.ownerUserId),
          eq(workspaceMember.workspaceId, workspaceId),
          eq(workspaceMember.status, "active"),
        ),
      )
      .innerJoin(
        membership,
        and(eq(membership.userId, engineAccount.ownerUserId), eq(membership.status, "active")),
      )
      .innerJoin(user, eq(user.id, engineAccount.ownerUserId))
      .where(where)
      .orderBy(...order);

  return {
    /** Refused where bots cannot be run on a person's account. Asked before an account is connected. */
    requireRuntime,

    /** The person's accounts, and what each engine offers. */
    async list(actor: ActiveActor) {
      const rows = await db
        .select()
        .from(engineAccount)
        .where(and(mine(actor), personal))
        .orderBy(asc(engineAccount.createdAt));
      return {
        accounts: rows.filter((row) => row.state !== "pending").map(view),
        ...(await around(actor)),
      };
    },

    /**
     * The accounts whose limits a person may read: their own, and the workspace's they run on when they have none. Each comes with a
     * way to open its secret as its owner, at the moment a reader asks and never before; the secret is wiped when the reader is done.
     */
    async limitTargets(
      actor: ActiveActor,
    ): Promise<{ account: AccountView; target: LimitTarget }[]> {
      const rows = await db
        .select()
        .from(engineAccount)
        .where(
          and(ne(engineAccount.state, "pending"), or(and(mine(actor), personal), forWorkspaceUse)),
        )
        .orderBy(asc(engineAccount.createdAt), asc(engineAccount.id));
      return rows.map((row) => ({ account: view(row), target: targetOf(row) }));
    },

    /**
     * For each of these bots, the account a run for this person would use (the same choice `forRun` makes: who pays, then the bot's
     * account, then their default, then the workspace's), grouped by account; and the bots that run on no account Zetta can read.
     */
    async limitTargetsForBots(actor: ActiveActor, visible: { id: string; name: string }[]) {
      // `visible` came from a list the person may see; the rows are read here for who pays and which engine runs.
      const rows = visible.length
        ? await db
            .select()
            .from(bot)
            .where(
              inArray(
                bot.id,
                visible.map((b) => b.id),
              ),
            )
        : [];
      const bots = rows
        .map((b) => ({ ...b, name: visible.find((v) => v.id === b.id)?.name ?? b.name }))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const byAccount = new Map<
        string,
        { account: AccountView; target: LimitTarget; bots: { id: string; name: string }[] }
      >();
      const unmetered: { id: string; name: string; engine: string; reason: UnmeteredReason }[] = [];
      if (!bots.length) return { accounts: [], unmetered };
      const sharedChiefs = await sharedChiefsOf(
        actor.userId,
        bots.map((b) => b.id),
      );
      const paid = bots.map((b) => ({ ...b, payer: payerFrom(b, actor.userId, sharedChiefs) }));
      const [choose, login] = await Promise.all([accountChoices(paid), serverLogin()]);
      const lends = login === "allowed";
      for (const b of paid) {
        if (!isAccountEngine(b.harness)) {
          unmetered.push({ id: b.id, name: b.name, engine: b.harness, reason: "no_limits" });
          continue;
        }
        // Its own key pays, per use: no account of this list is spent on it.
        const providers = b.requiredConnections.map((r) => r.provider);
        if (keyPlace(b.harness, b.model, providers) === "first") {
          unmetered.push({ id: b.id, name: b.name, engine: b.harness, reason: "no_limits" });
          continue;
        }
        const { named, own, workspace } = choose(b, b.harness);
        const row = named ?? own ?? workspace;
        if (!row) {
          unmetered.push({
            id: b.id,
            name: b.name,
            engine: b.harness,
            reason: lends ? "server_login" : "no_account",
          });
          continue;
        }
        const held = byAccount.get(row.id) ?? {
          account: view(row),
          target: targetOf(row),
          bots: [],
        };
        held.bots.push({ id: b.id, name: b.name });
        byAccount.set(row.id, held);
      }
      return { accounts: [...byAccount.values()], unmetered };
    },

    /**
     * The bots of these that cannot sign in to their engine for this person, with who can mend it. The same choice as `forRun`, in a
     * fixed number of reads, because every open page asks for it every few seconds. `lastRuns` tells of what no row says: a token the
     * provider refused, or the server's own sign-in that ended. A refusal counts until the account is connected or tried again.
     */
    async signInNeeds(
      userId: string,
      botIds: readonly string[],
      lastRuns: ReadonlyMap<string, LastRun>,
    ): Promise<Map<string, SignInNeed>> {
      const needs = new Map<string, SignInNeed>();
      if (!botIds.length) return needs;
      const [rows, sharedChiefs, chosenKeys] = await Promise.all([
        db
          .select({
            id: bot.id,
            harness: bot.harness,
            model: bot.model,
            ownerUserId: bot.ownerUserId,
            sharedAccount: bot.sharedAccount,
            requiredConnections: bot.requiredConnections,
            placed: botPlacement.botId,
          })
          .from(bot)
          .leftJoin(botPlacement, eq(botPlacement.botId, bot.id))
          .where(inArray(bot.id, [...botIds])),
        sharedChiefsOf(userId, botIds),
        db
          .select({
            botId: botConnection.botId,
            key: botConnection.key,
            since: botConnection.createdAt,
          })
          .from(botConnection)
          .innerJoin(connection, eq(connection.id, botConnection.connectionId))
          .where(
            and(
              eq(botConnection.ownerUserId, userId),
              inArray(botConnection.botId, [...botIds]),
              eq(connection.state, "active"),
            ),
          ),
      ]);
      const bots = rows.map((b) => ({ ...b, payer: payerFrom(b, userId, sharedChiefs) }));
      if (!bots.length) return needs;
      const [choose, lends] = await Promise.all([accountChoices(bots), serverLogin()]);
      for (const b of bots) {
        const { id, harness: engine, payer, placed } = b;
        if (!isAccountEngine(engine)) continue;
        const { named, own, workspace, gone } = choose(b, engine);
        const account = named ?? own ?? (gone ? undefined : workspace);
        const last = lastRuns.get(id);
        const refusedAt =
          last?.outcome === "auth_required" && last.engine === engine ? last.at : undefined;
        // It runs on its owner's computer, on the sign-in of the engine there: no account of the server's is used.
        if (placed) {
          if (refusedAt) needs.set(id, { engine, fix: "computer" });
          continue;
        }
        // The key chosen for this bot pays, as in `forRun`: an account would mend nothing, another key does.
        const keys = b.requiredConnections.flatMap((r) => {
          const chosen = chosenKeys.find((c) => c.botId === id && c.key === r.key);
          return chosen ? [{ provider: r.provider, since: chosen.since }] : [];
        });
        const place = keyPlace(
          engine,
          b.model,
          keys.map((k) => k.provider),
        );
        if (place === "first" || (place === "without_account" && !account)) {
          if (refusedAt && keys.every((k) => refusedAt > k.since))
            needs.set(id, { engine, fix: "choose_key" });
          continue;
        }
        const signedIn = account
          ? account.state === "active" && !(refusedAt && refusedAt > account.updatedAt)
          : !gone && lends === "allowed" && !refusedAt;
        if (signedIn) continue;
        needs.set(id, {
          engine,
          fix: payer !== userId ? "owner" : named ? "choose_account" : "connect",
        });
      }
      return needs;
    },

    /** `list`, a page of the person's accounts at a time; the rest of the answer comes with every page. */
    async listPage(actor: ActiveActor, input: PageInput = {}) {
      const k = keyset(
        [
          { expr: engineAccount.createdAt, type: "timestamptz" },
          { expr: engineAccount.id, type: "uuid" },
        ],
        "asc",
        input,
      );
      const page = k.page(
        await db
          .select({ ...getTableColumns(engineAccount), cursorKey: k.key })
          .from(engineAccount)
          .where(and(mine(actor), personal, ne(engineAccount.state, "pending"), k.after))
          .orderBy(...k.orderBy)
          .limit(k.limit),
      );
      return {
        items: page.items.map(view),
        nextCursor: page.nextCursor,
        ...(await around(actor)),
      };
    },

    /** Connects an account from a pasted token or key. The secret arrives already opened from its sealed form, and is sealed again at rest. */
    async createFromSecret(
      actor: ActiveActor,
      input: {
        engine: string;
        method: string;
        provider?: string | undefined;
        label?: string | undefined;
        secret: string;
        /** `workspace`: for the whole workspace, an owner's or an administrator's to connect. */
        for?: AccountScope | undefined;
      },
    ) {
      if (!isAccountEngine(input.engine))
        throw new EngineAccountError("INVALID", "That is not an engine.");
      await requireRuntime();
      const scope: AccountScope = input.for ?? "mine";
      if (scope === "workspace") requireWorkspaceAdmin(actor);
      const method = signInMethod(input.engine, input.method);
      // A guided sign-in that ends in a token stores it the same way a pasted one is stored.
      const kind =
        method?.way === "paste"
          ? method.kind
          : method?.way === "guided" && method.result === "token"
            ? "token"
            : undefined;
      if (!method || !kind)
        throw new EngineAccountError("INVALID", "This engine does not take that.");
      const provider = kind === "api_key" ? input.provider : undefined;
      if (kind === "api_key") {
        const allowed = method.way === "paste" ? (method.providers ?? []) : [];
        if (!isKeyProvider(provider) || !allowed.includes(provider))
          throw new EngineAccountError("INVALID", "Choose whose key this is.");
      }
      const secret = input.secret.trim();
      if (
        secret.length < ACCOUNT_SECRET.min ||
        secret.length > ACCOUNT_SECRET.max ||
        /\s/.test(secret)
      )
        throw new EngineAccountError("INVALID", "That does not look like a token or a key.");
      if (!deps.connections?.configured())
        throw new EngineAccountError(
          "UNAVAILABLE",
          "This server cannot store secrets yet: its connection key is not set.",
        );
      const name = label(
        input.label,
        await freeLabel(defaultAccountLabel(kind, provider), actor, input.engine, scope),
      );
      const sealed = await deps.connections.create(actor, {
        provider: "engine",
        label: `${input.engine}: ${name}`.slice(0, 100),
        secret,
      });
      const engine = input.engine;
      const place = scope === "workspace" ? await workspacePlace(engine) : ("default" as const);
      const [row] = await db.transaction(async (tx) => {
        if (place === "default") await stepDown(tx, actor.userId, engine);
        return tx
          .insert(engineAccount)
          .values({
            ownerUserId: actor.userId,
            engine,
            kind,
            provider: provider ?? null,
            label: name,
            use: place,
            state: "active",
            connectionId: sealed.id,
          })
          .returning();
      });
      record(
        actor.userId,
        row!.id,
        `connected:${input.engine}${input.for === "workspace" ? ":workspace" : ""}`,
      );
      return view(row!);
    },

    /** A sign-in that is about to start: the row gives the account its id, which names its folder. Not usable until `finishLogin`. */
    async beginLogin(
      actor: ActiveActor,
      engine: AccountEngine,
      methodId: string,
      scope: AccountScope = "mine",
    ) {
      const method = signInMethod(engine, methodId);
      if (method?.way !== "guided" || method.result !== "login")
        throw new EngineAccountError("INVALID", "This engine does not sign in that way.");
      if (scope === "workspace") requireWorkspaceAdmin(actor);
      const [row] = await db
        .insert(engineAccount)
        .values({
          ownerUserId: actor.userId,
          engine,
          kind: "login",
          provider: method.provider ?? null,
          label: await freeLabel(
            defaultAccountLabel("login", method.provider),
            actor,
            engine,
            scope,
          ),
          // A sign-in for the workspace says so from the start; one of a person's own takes its place when it is done.
          use: scope === "workspace" ? "workspace_extra" : "extra",
          state: "pending",
        })
        .returning();
      return row!;
    },

    async finishLogin(actor: ActiveActor, id: string) {
      const row = await owned(actor, id);
      const place = isWorkspaceUse(row.use)
        ? await workspacePlace(row.engine)
        : ("default" as const);
      const [done] = await db.transaction(async (tx) => {
        if (place === "default") await stepDown(tx, actor.userId, row.engine);
        return tx
          .update(engineAccount)
          .set({ state: "active", use: place, checkedAt: new Date(), updatedAt: new Date() })
          .where(eq(engineAccount.id, id))
          .returning();
      });
      record(actor.userId, id, `connected:${row.engine}`);
      return view(done!);
    },

    /** What the CLI of a `login`, or the provider of a token or a key, said when asked: it holds, or the person connects again. */
    markChecked,

    /** One account by its id, for the server's own bookkeeping: never handed to a person. */
    async byId(id: string) {
      const [row] = await db.select().from(engineAccount).where(eq(engineAccount.id, id));
      return row;
    },

    /** What is needed to ask the provider about an account (see `secretHolds`): its secret is opened only when it is asked. */
    target: targetOf,

    /** The person's own account, as the page shows it, with what is needed to check it. */
    async own(actor: ActiveActor, id: string) {
      return owned(actor, id);
    },

    /**
     * A token or a key marked signed out is used again: only a run can tell whether the provider takes it, so the next one is the check.
     */
    async retry(actor: ActiveActor, id: string) {
      const row = await owned(actor, id);
      if (row.state === "signed_out") await markChecked(row.id, true);
      return view(await owned(actor, id));
    },

    /** Makes this account the one the person's bots use for its engine. */
    async setDefault(actor: ActiveActor, id: string) {
      const row = await owned(actor, id);
      if (isWorkspaceUse(row.use))
        throw new EngineAccountError("INVALID", "That is an account of the workspace.");
      if (row.state !== "active")
        throw new EngineAccountError("INVALID", "Sign in to this account again first.");
      await db.transaction(async (tx) => {
        await stepDown(tx, actor.userId, row.engine);
        await tx
          .update(engineAccount)
          .set({ use: "default", updatedAt: new Date() })
          .where(eq(engineAccount.id, id));
      });
      return view({ ...row, use: "default" });
    },

    /** An owner or an administrator picks the workspace account in use. */
    async setWorkspaceDefault(actor: ActiveActor, id: string) {
      requireWorkspaceAdmin(actor);
      const [row] = await db
        .select()
        .from(engineAccount)
        .where(and(eq(engineAccount.id, id), forWorkspaceUse));
      if (!row) throw new EngineAccountError("NOT_FOUND", "That account is not there.");
      if (row.state !== "active")
        throw new EngineAccountError("INVALID", "Sign in to this account again first.");
      await db.transaction(async (tx) => {
        await tx
          .update(engineAccount)
          .set({ use: "workspace_extra", updatedAt: new Date() })
          .where(and(eq(engineAccount.engine, row.engine), eq(engineAccount.use, "workspace")));
        await tx
          .update(engineAccount)
          .set({ use: "workspace", updatedAt: new Date() })
          .where(eq(engineAccount.id, id));
      });
      record(actor.userId, id, `in-use:${row.engine}:workspace`);
      return view({ ...row, use: "workspace" });
    },

    async rename(actor: ActiveActor, id: string, name: string) {
      const row = await owned(actor, id);
      const text = label(name, row.label);
      await db
        .update(engineAccount)
        .set({ label: text, updatedAt: new Date() })
        .where(eq(engineAccount.id, id));
      return view({ ...row, label: text });
    },

    /**
     * Disconnects an account: its sealed secret is revoked, its folder removed, its row deleted. The person's own, or (`of`) one of a
     * person in the workspace an administrator looks after. If it was the default, the oldest other account of the engine takes over.
     */
    async remove(actor: ActiveActor, id: string, of?: string) {
      const ownerUserId = of ?? actor.userId;
      if (of && of !== actor.userId) await this.requireAdminOf(actor, of);
      const [row] = await db
        .select()
        .from(engineAccount)
        .where(and(eq(engineAccount.id, id), eq(engineAccount.ownerUserId, ownerUserId)));
      if (!row) throw new EngineAccountError("NOT_FOUND", "That account is not there.");
      await db.delete(engineAccount).where(eq(engineAccount.id, id));
      if (row.connectionId && deps.connections) {
        // The secret is revoked as its owner; a person who left has none to act as, and the row is already gone.
        const owner = ownerUserId === actor.userId ? actor : await deps.actorFor(ownerUserId);
        const sealed = owner ? await deps.connections.byId(owner, row.connectionId) : undefined;
        if (owner && sealed?.state === "active")
          await deps.connections.revoke(owner, sealed.id, sealed.revision).catch(() => undefined);
      }
      await rm(accountFolder(row.id), { recursive: true, force: true }).catch(() => undefined);
      if (row.use === "workspace") await promoteSpare(row.engine);
      if (row.use === "default" && row.state === "active") {
        const next = await accountOf(ownerUserId, row.engine);
        if (next)
          await db
            .update(engineAccount)
            .set({ use: "default" })
            .where(eq(engineAccount.id, next.id));
      }
      record(actor.userId, row.id, `disconnected:${row.engine}`);
      return { id: row.id };
    },

    /** An owner or an administrator disconnects the workspace's account, whoever connected it, also someone who has left. */
    async removeForWorkspace(actor: ActiveActor, id: string) {
      if (!actor.isAdmin) throw new AccessError("ACCESS_DENIED");
      const [row] = await db
        .select()
        .from(engineAccount)
        .where(and(eq(engineAccount.id, id), forWorkspaceUse));
      if (!row) throw new EngineAccountError("NOT_FOUND", "That account is not there.");
      await db.delete(engineAccount).where(eq(engineAccount.id, id));
      if (row.use === "workspace") await promoteSpare(row.engine);
      if (row.connectionId && deps.connections) {
        const owner =
          row.ownerUserId === actor.userId ? actor : await deps.actorFor(row.ownerUserId);
        const sealed = owner ? await deps.connections.byId(owner, row.connectionId) : undefined;
        if (owner && sealed?.state === "active")
          await deps.connections.revoke(owner, sealed.id, sealed.revision).catch(() => undefined);
      }
      await rm(accountFolder(row.id), { recursive: true, force: true }).catch(() => undefined);
      record(actor.userId, row.id, `disconnected:${row.engine}:workspace`);
      return { id: row.id };
    },

    /** An owner or an administrator, about a person of their own workspace. */
    async requireAdminOf(actor: ActiveActor, userId: string) {
      if (!actor.isAdmin || !actor.workspaceId) throw new AccessError("ACCESS_DENIED");
      const [there] = await db
        .select({ userId: workspaceMember.userId })
        .from(workspaceMember)
        .where(
          and(
            eq(workspaceMember.workspaceId, actor.workspaceId),
            eq(workspaceMember.userId, userId),
            eq(workspaceMember.status, "active"),
          ),
        );
      if (!there)
        throw new EngineAccountError("NOT_FOUND", "That person is not in this workspace.");
    },

    /** For the people page: which engines each person of the workspace has an account for. Never a label, a provider or a secret. */
    async overview(actor: ActiveActor) {
      const rows = await readOverview(overviewWorkspace(actor), sql<string[]>`null`, undefined, [
        asc(user.name),
        asc(engineAccount.createdAt),
      ]);
      return {
        accounts: rows
          .filter((row) => row.state !== "pending")
          .map(({ cursorKey: _unused, ...row }) => row),
      };
    },

    /** `overview`, a page at a time, by person and then by age. */
    async overviewPage(actor: ActiveActor, input: PageInput = {}) {
      const workspaceId = overviewWorkspace(actor);
      const k = keyset(
        [
          { expr: user.name, type: "text" },
          { expr: engineAccount.createdAt, type: "timestamptz" },
          { expr: engineAccount.id, type: "uuid" },
        ],
        "asc",
        input,
      );
      return k.page(
        await readOverview(
          workspaceId,
          k.key,
          and(ne(engineAccount.state, "pending"), k.after),
          k.orderBy,
        ).limit(k.limit),
      );
    },

    /** The bot's configuration, and which account this person chose to pay for it. */
    async choice(actor: ActiveActor, b: BotRow) {
      const [row] = await db
        .select({ accountId: botEngine.accountId })
        .from(botEngine)
        .where(and(eq(botEngine.botId, b.id), eq(botEngine.userId, actor.userId)));
      const [config] = await db
        .select({ effort: botClaudeConfig.effort })
        .from(botClaudeConfig)
        .where(eq(botClaudeConfig.botId, b.id));
      const owner = b.ownerUserId === actor.userId;
      return {
        botId: b.id,
        owner,
        /** The bot runs on its owner's account for this person in every chat (a Chief that was shared): nothing here is theirs to choose. */
        ownerPays: !owner && (await payerOf(b, actor.userId, false)) === b.ownerUserId,
        /** The bot's own configuration, its owner's to set. */
        default: {
          harness: b.harness,
          model: b.model,
          effort: thinkingFor(b.harness, config?.effort) ?? null,
        },
        accountId: row?.accountId ?? null,
        sharedAccount: b.sharedAccount,
      };
    },

    /** Saves which account pays when this person talks to the bot. Its engine, model and effort are the bot's own settings. */
    async setChoice(actor: ActiveActor, b: BotRow, input: { accountId: string | null }) {
      const owner = b.ownerUserId === actor.userId;
      let accountId = input.accountId;
      if (accountId) {
        if (!owner && (await payerOf(b, actor.userId, false)) === b.ownerUserId)
          throw new EngineAccountError("INVALID", "This bot runs on its owner's account.");
        // The person's own; the bot's owner may also name an account of the workspace.
        const own = and(mine(actor), personal);
        const [account] = await db
          .select()
          .from(engineAccount)
          .where(and(eq(engineAccount.id, accountId), owner ? or(own, forWorkspaceUse) : own));
        if (!account) throw new EngineAccountError("NOT_FOUND", "That account is not yours.");
        if (account.engine !== b.harness || account.state !== "active")
          throw new EngineAccountError(
            "INVALID",
            "That account is for another engine, or is signed out.",
          );
        accountId = account.id;
      }
      if (accountId === null) {
        await db
          .delete(botEngine)
          .where(and(eq(botEngine.botId, b.id), eq(botEngine.userId, actor.userId)));
      } else {
        // `harness` and `model` of this table are no longer read or written (one configuration per bot); they can be dropped later.
        await db
          .insert(botEngine)
          .values({ botId: b.id, userId: actor.userId, accountId })
          .onConflictDoUpdate({
            target: [botEngine.botId, botEngine.userId],
            set: { accountId, updatedAt: new Date() },
          });
      }
      return this.choice(actor, b);
    },

    /** The owner's switch: in a room, this bot runs on my account for everyone. */
    async setShared(actor: ActiveActor, b: BotRow, value: unknown) {
      if (b.ownerUserId !== actor.userId) throw new AccessError("NOT_FOUND");
      if (!SHARED_ACCOUNT.includes(value as SharedAccount))
        throw new EngineAccountError("INVALID", "Choose who pays in a room.");
      await db
        .update(bot)
        .set({ sharedAccount: value as SharedAccount })
        .where(eq(bot.id, b.id));
      record(actor.userId, b.id, `shared:${value as string}`);
      return { botId: b.id, sharedAccount: value as SharedAccount };
    },

    payerOf,

    /**
     * Who pays for a turn of this bot. The engine and model are always the bot's own, whoever asks: a bot has one configuration.
     */
    async forTurn<B extends BotRow>(turn: {
      bot: B;
      userId: string;
      room?: boolean | undefined;
    }): Promise<{ bot: B; payerUserId: string; ownConfig: boolean }> {
      const { bot: b } = turn;
      const payerUserId = await payerOf(b, turn.userId, Boolean(turn.room));
      /** Whether `forRun` will give this bot's run a config folder of its own: with an account, or with the bot's own key. */
      const ownConfig =
        isAccountEngine(b.harness) &&
        (Boolean(
          (await accountOf(payerUserId, b.harness, b.id, b.model)) ??
          (await workspaceAccount(b.harness, b.model)),
        ) ||
          (keyPlace(
            b.harness,
            b.model,
            b.requiredConnections.map((r) => r.provider),
          ) !== "unused" &&
            !(await mayUseServerLogin(payerUserId, b.harness))));
      return { bot: b, payerUserId, ownConfig };
    },

    /**
     * The account a run uses (`RunAccounts` of chat/harness.ts). The payer's account for the engine; without one, the server's own
     * sign-in when the setting allows it; otherwise the run is refused as not signed in, which a fallback engine can take over.
     */
    async forRun(run: {
      harness: NativeHarness;
      userId: string | undefined;
      payerUserId: string | undefined;
      botId: string | undefined;
      model?: string | null | undefined;
      /** The providers whose key the caller already gave the run (the accounts the bot needs, chosen by the person who asks). */
      keys?: readonly string[] | undefined;
    }): Promise<RunAccount | undefined> {
      const asker = run.userId;
      if (!asker || !isAccountEngine(run.harness)) return undefined;
      let payer = run.payerUserId;
      if (!payer && run.botId) {
        // A caller that did not say who pays (a background job on the person's Chief): the same rule, outside any room.
        const [b] = await db
          .select({ id: bot.id, ownerUserId: bot.ownerUserId, sharedAccount: bot.sharedAccount })
          .from(bot)
          .where(eq(bot.id, run.botId));
        payer = b ? await payerOf(b, asker, false) : asker;
      }
      payer ??= asker;
      const own = await accountOf(payer, run.harness, run.botId, run.model);
      // A person with none of their own runs on the workspace's account, when an administrator connected one.
      let account =
        own ??
        ((await refusedOnly(payer, run.harness))
          ? undefined
          : await workspaceAccount(run.harness, run.model));
      // The key chosen for this very bot pays for it, and no account is asked for.
      const key = keyPlace(run.harness, run.model, run.keys ?? []);
      if (key === "first" || (key === "without_account" && !account))
        return !account && (await mayUseServerLogin(payer, run.harness))
          ? undefined
          : withKey(run.harness, run.botId);
      // A bot that lists backup accounts moves on to the next one while the first is resting from a limit. A bot that lists none runs
      // on its account as always: a rest is a guess from the engine's words, and with nowhere to go a run that may work beats none.
      let switched: { from: string; to: string } | undefined;
      if (account && run.botId) {
        const listed = await plan(payer, {
          id: run.botId,
          harness: run.harness,
          model: run.model ?? null,
        });
        if (listed) {
          const ready = listed.ordered.find((a) => !listed.resting.has(a.id));
          if (!ready) {
            const soonest = Math.min(...[...listed.resting.values()].map((d) => d.getTime()));
            throw new HarnessError("quota", undefined, {
              resetsAt: new Date(soonest).toISOString(),
            });
          }
          if (ready.id !== account.id) {
            switched = { from: account.label, to: ready.label };
            account = ready;
          }
        }
      }
      if (!account) {
        if (await refusedOnly(payer, run.harness)) throw new HarnessError("auth_required");
        if ((await serverLogin()) === "allowed") return undefined;
        throw new HarnessError("auth_required");
      }
      // The bot names a workspace account that stopped working: no other one is billed for it.
      if (account.state !== "active") throw new HarnessError("auth_required");
      // Never the server's own sign-in in its place: the person chose their account.
      if ((await runtime()) === "needs_container")
        throw new HarnessError("account_needs_container");
      const forRunOf = { userId: asker, botId: run.botId };
      const given = async (run: RunAccount): Promise<RunAccount> =>
        switched ? { ...run, switched } : run;
      if (!account.connectionId) return given(await attach(account, undefined, forRunOf));
      // Opened as the account's owner: the person who pays, or the administrator who connected the workspace's account.
      const owner = await deps.actorFor(account.ownerUserId);
      if (!owner || !deps.connections) throw new HarnessError("auth_required");
      let secret: Buffer;
      try {
        secret = await deps.connections.secretFor(owner, account.connectionId);
      } catch (error) {
        // Revoked, expired or unreadable: this account cannot run, and no other one is tried in its place. A secret that is gone stays
        // gone, so the account says so; a store that could not answer now says nothing about the account.
        if (error instanceof ConnectionStoreError && error.code === "not-found")
          await markChecked(account.id, false);
        throw new HarnessError("auth_required");
      }
      try {
        return given(await attach(account, secret.toString("utf8"), forRunOf));
      } finally {
        secret.fill(0);
      }
    },

    /**
     * An account hit a limit: it rests until the engine's reset time, or for half an hour. Written by the harness (`setAccountExhausted`)
     * before the failure reaches whoever may retry on another account. A later limit of the same account only moves the end.
     */
    async markResting(accountId: string, reason: CooldownReason, limit?: LimitNotice) {
      const until = restUntil(limit);
      await db
        .insert(engineAccountCooldown)
        .values({ accountId, untilAt: until, reason, windowKind: limit?.window ?? null })
        .onConflictDoUpdate({
          target: engineAccountCooldown.accountId,
          set: { untilAt: until, reason, windowKind: limit?.window ?? null, createdAt: new Date() },
        });
    },

    /** The accounts resting now, with the end of each: for the limits page and the bots' lists. */
    resting,

    /**
     * After a run failed on a limit and its account was marked: is there another account to run the same turn on? The labels of the
     * one that gave out and of the next, or null (no backups listed, or all of them are resting).
     */
    async switchAfterQuota(turn: {
      bot: { id: string; harness: string; model: string | null };
      userId: string;
      payerUserId?: string | undefined;
    }): Promise<{ from: string; to: string } | null> {
      const listed = await plan(turn.payerUserId ?? turn.userId, turn.bot);
      if (!listed) return null;
      const at = listed.ordered.findIndex((a) => !listed.resting.has(a.id));
      if (at <= 0) return null;
      return { from: listed.ordered[at - 1]!.label, to: listed.ordered[at]!.label };
    },

    /** The bot's backup accounts for this person, in order, with the ones resting now. */
    async fallbacks(actor: ActiveActor, b: BotRow) {
      const rows = await fallbackRows(actor.userId, b.id, b.harness as AccountEngine);
      const rest = await resting(rows.map((r) => r.id));
      return {
        botId: b.id,
        max: MAX_FALLBACKS,
        accounts: rows.map((r) => ({
          ...view(r),
          restingUntil: rest.get(r.id)?.toISOString() ?? null,
        })),
      };
    },

    /**
     * Saves the backup accounts, in order. The person's own accounts of the bot's engine; the bot's owner may also name the workspace's.
     * Another person's account is never accepted, here or at run time.
     */
    async setFallbacks(actor: ActiveActor, b: BotRow, accountIds: string[]) {
      if (!isAccountEngine(b.harness))
        throw new EngineAccountError("INVALID", "This bot's engine has no accounts.");
      if (accountIds.length > MAX_FALLBACKS || new Set(accountIds).size !== accountIds.length)
        throw new EngineAccountError("INVALID", `List up to ${MAX_FALLBACKS} different accounts.`);
      const owner = b.ownerUserId === actor.userId;
      if (!owner && (await payerOf(b, actor.userId, false)) === b.ownerUserId)
        throw new EngineAccountError("INVALID", "This bot runs on its owner's account.");
      const found = accountIds.length
        ? await db
            .select()
            .from(engineAccount)
            .where(
              and(
                inArray(engineAccount.id, accountIds),
                owner
                  ? or(and(mine(actor), personal), forWorkspaceUse)
                  : and(mine(actor), personal),
              ),
            )
        : [];
      const byId = new Map(found.map((r) => [r.id, r]));
      for (const id of accountIds) {
        const a = byId.get(id);
        if (!a) throw new EngineAccountError("NOT_FOUND", "That account is not yours.");
        if (a.engine !== b.harness || a.state !== "active")
          throw new EngineAccountError(
            "INVALID",
            "That account is for another engine, or is signed out.",
          );
      }
      await db.transaction(async (tx) => {
        await tx
          .delete(botEngineFallback)
          .where(
            and(eq(botEngineFallback.botId, b.id), eq(botEngineFallback.userId, actor.userId)),
          );
        if (accountIds.length)
          await tx.insert(botEngineFallback).values(
            accountIds.map((accountId, i) => ({
              botId: b.id,
              userId: actor.userId,
              accountId,
              position: i + 1,
            })),
          );
      });
      record(actor.userId, b.id, `fallbacks:${accountIds.length}`);
      return this.fallbacks(actor, b);
    },

    methods: ENGINE_SIGN_IN,
  };
}
export type EngineAccounts = ReturnType<typeof createEngineAccounts>;
