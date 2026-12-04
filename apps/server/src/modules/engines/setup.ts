import {
  engineSetupPath,
  INSTALLABLE_ENGINES,
  isInstallableEngine,
  type InstallableEngine,
} from "@zetta/core/engine-install";
import { topics } from "@zetta/core/live-topics";
import { tenant, type Database } from "@zetta/db";
import { and, eq, inArray } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { attentionItem } from "@zetta/db/schema/features";
import { installationIdentity } from "@zetta/db/schema/identity";

import { forgetHarnessVersions } from "../chat/harness";
import { HARNESS_LABELS } from "../chat/harnesses";
import { events } from "../events/bus";
import { closeAttentionIds, raiseAttention } from "../features/attention";
import { audit } from "../features/audit";
import { isRoot, type ActiveActor, type MembershipLookup } from "../identity/access";
import { installEngine, installState, resolveEngineExe } from "./managed";
import { engineWay, harnessBinary } from "./way";

export class EngineSetupError extends Error {
  constructor(
    readonly code: "FORBIDDEN" | "UNAVAILABLE" | "INVALID",
    message: string,
  ) {
    super(message);
  }
}

/** One request card per person, workspace and engine, in the workspace of whoever runs the server. */
const requestKey = (engine: InstallableEngine, workspaceId: string, userId: string) =>
  `engine-install:${engine}:${workspaceId}:${userId}`;

type Asked = { id: string; userId: string; workspaceId: string | undefined };

const inWorkspace = <T>(workspaceId: string | undefined, work: () => Promise<T>): Promise<T> =>
  workspaceId ? tenant.run(workspaceId, work) : work();

/**
 * Installing a missing engine from the app. Only the person who runs the server installs, since it changes what runs for everybody;
 * anyone else asks, which puts a card in that person's Catch up, and is told when the engine is there.
 */
export function createEngineSetup(db: Database, deps: { standing: MembershipLookup }) {
  /** Who runs the server, and the workspace their cards are in. */
  async function root() {
    const [identity] = await db
      .select({ userId: installationIdentity.adminUserId })
      .from(installationIdentity)
      .where(eq(installationIdentity.id, 1));
    if (!identity?.userId) return undefined;
    const standing = await deps.standing(identity.userId);
    return { userId: identity.userId, workspaceId: standing?.workspaceId };
  }

  /** The open request cards of one engine. */
  async function asked(engine: InstallableEngine): Promise<Asked[]> {
    const admin = await root();
    if (!admin) return [];
    const rows = await inWorkspace(admin.workspaceId, async () =>
      db
        .select({ id: attentionItem.id, sourceKey: attentionItem.sourceKey })
        .from(attentionItem)
        .where(
          and(
            eq(attentionItem.ownerUserId, admin.userId),
            eq(attentionItem.kind, "engine_install"),
            eq(attentionItem.subjectId, engine),
            inArray(attentionItem.status, ["open", "acknowledged"]),
          ),
        ),
    );
    return rows.map((r) => {
      const [, , workspaceId, userId] = r.sourceKey!.split(":");
      return { id: r.id, userId: userId!, workspaceId: workspaceId || undefined };
    });
  }

  async function close(cards: readonly Asked[]) {
    const admin = await root();
    if (!admin || !cards.length) return;
    await inWorkspace(admin.workspaceId, () =>
      closeAttentionIds(
        db,
        admin.userId,
        cards.map((c) => c.id),
        "resolved",
      ),
    );
  }

  async function raiseRequest(
    engine: InstallableEngine,
    person: { userId: string; workspaceId: string | undefined },
    failure?: string,
  ) {
    const admin = await root();
    if (!admin) throw new EngineSetupError("UNAVAILABLE", "Nobody runs this server yet.");
    const [who] = await db.select({ name: user.name }).from(user).where(eq(user.id, person.userId));
    const label = HARNESS_LABELS[engine];
    await inWorkspace(admin.workspaceId, () =>
      raiseAttention(db, admin.userId, {
        kind: "engine_install",
        subjectId: engine,
        title: failure ? `${label} could not be installed` : `${label} was asked for`,
        detail:
          failure ??
          `${who?.name ?? "Somebody"} asks for ${label}, which this server does not have.`,
        nextAction: "Install it, or dismiss the request.",
        resultLink: engineSetupPath(engine),
        sourceKey: requestKey(engine, person.workspaceId ?? "", person.userId),
      }),
    );
    return admin.userId;
  }

  async function succeeded(engine: InstallableEngine, actor: ActiveActor, closed: Asked[]) {
    forgetHarnessVersions();
    // Somebody may have asked while it was downloading.
    const late = await asked(engine);
    await close(late);
    const people = new Map([...closed, ...late].map((c) => [`${c.workspaceId}:${c.userId}`, c]));
    await inWorkspace(actor.workspaceId, async () => {
      await audit(db, actor.userId, { kind: "engine_install", outcome: "ok", detail: engine });
    });
    for (const person of people.values()) {
      if (person.userId === actor.userId) continue;
      await inWorkspace(person.workspaceId, () =>
        raiseAttention(db, person.userId, {
          kind: "engine_ready",
          subjectId: engine,
          title: `${HARNESS_LABELS[engine]} is installed`,
          detail: "Connect your account for it, then choose it for a bot.",
          resultLink: engineSetupPath(engine),
          sourceKey: `engine-ready:${engine}`,
        }),
      );
    }
    events.publish([actor.userId, ...[...people.values()].map((p) => p.userId)], topics.engines);
  }

  async function failed(engine: InstallableEngine, actor: ActiveActor, closed: Asked[]) {
    await inWorkspace(actor.workspaceId, async () => {
      await audit(db, actor.userId, { kind: "engine_install", outcome: "failed", detail: engine });
    });
    // The requests were not met: they come back, saying why.
    const reason = installState(engine).error ?? "The install did not finish.";
    for (const person of closed) await raiseRequest(engine, person, reason);
    events.publish([actor.userId, ...closed.map((p) => p.userId)], topics.engines);
  }

  const installable = (engine: string): InstallableEngine => {
    if (!isInstallableEngine(engine))
      throw new EngineSetupError("INVALID", "Zetta cannot install this engine.");
    return engine;
  };

  return {
    /** Starts the download and returns; readiness says how it goes. A second call while one runs does nothing. */
    async install(actor: ActiveActor, name: string) {
      const engine = installable(name);
      if (!isRoot(actor))
        throw new EngineSetupError(
          "FORBIDDEN",
          "Only the administrator of this server can install an engine. Ask them to.",
        );
      const { way } = engineWay(engine);
      if (way !== "button")
        throw new EngineSetupError(
          "UNAVAILABLE",
          way === "image"
            ? "Bot runs happen in a container image here. Rebuild the image to add this engine."
            : "Zetta cannot download this engine for this server. Install it on the computer.",
        );
      const waiting = await asked(engine);
      if (installState(engine).phase === "installing") return;
      const done = installEngine(engine);
      // The cards close before either ending is handled, so a failure that comes back at once cannot be closed by mistake.
      const closing = close(waiting);
      void done
        .then(
          () => closing.then(() => succeeded(engine, actor, waiting)),
          () => closing.then(() => failed(engine, actor, waiting)),
        )
        .catch((e: unknown) => console.error("engine install follow-up failed", e));
      await closing;
      events.publish([actor.userId], topics.engines);
    },

    /** "Ask an admin": a card for the person who runs the server. Asking again updates the same card. */
    async request(actor: ActiveActor, name: string) {
      const engine = installable(name);
      if (isRoot(actor))
        throw new EngineSetupError("INVALID", "You run this server: install it yourself.");
      if (engineWay(engine).way !== "image" && resolveEngineExe(harnessBinary(engine)))
        throw new EngineSetupError("UNAVAILABLE", "It is already installed.");
      const admin = await raiseRequest(engine, {
        userId: actor.userId,
        workspaceId: actor.workspaceId,
      });
      events.publish([actor.userId, admin], topics.engines);
    },

    /** The engines this person asked for that nobody installed or dismissed yet. */
    async requested(actor: ActiveActor): Promise<InstallableEngine[]> {
      const out: InstallableEngine[] = [];
      for (const engine of INSTALLABLE_ENGINES)
        if ((await asked(engine)).some((c) => c.userId === actor.userId)) out.push(engine);
      return out;
    },
  };
}
export type EngineSetupService = ReturnType<typeof createEngineSetup>;
