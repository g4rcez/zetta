import { topics } from "@zetta/core/live-topics";
import { tenant, type Database } from "@zetta/db";
import { and, eq, inArray } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { attentionItem } from "@zetta/db/schema/features";
import { installationIdentity } from "@zetta/db/schema/identity";

import { events } from "../events/bus";
import { closeAttentionIds, raiseAttention } from "../features/attention";
import { audit } from "../features/audit";
import { isRoot, type ActiveActor, type MembershipLookup } from "../identity/access";
import type { SettingsService } from "../settings/service";
import { StackError, type Stack, type StackProgress } from "./stack";

export const SERVICE = "firecrawl";
const LABEL = "Firecrawl";
/** Where the person installs it, and where a card leads. */
export const SERVICE_PATH = "/plugins/firecrawl";

export class ServiceSetupError extends Error {
  constructor(
    readonly code: "FORBIDDEN" | "UNAVAILABLE" | "INVALID",
    message: string,
  ) {
    super(message);
  }
}

/** One request card per person and workspace, in the workspace of whoever runs the server. */
const requestKey = (workspaceId: string, userId: string) =>
  `service-install:${SERVICE}:${workspaceId}:${userId}`;

type Asked = { id: string; userId: string; workspaceId: string | undefined };

const inWorkspace = <T>(workspaceId: string | undefined, work: () => Promise<T>): Promise<T> =>
  workspaceId ? tenant.run(workspaceId, work) : work();

type Phase = "idle" | "installing" | "removing";

export type FirecrawlStatus = {
  /** What the page may offer this person. */
  may: "install" | "ask";
  phase: Phase;
  progress: StackProgress | null;
  /** Why the last install did not finish. */
  error: string | null;
  containers: Awaited<ReturnType<Stack["containers"]>>;
  /** Is there an address Local mode can use? */
  setUp: "yes" | "no";
  /** That address, shown to the person who runs the server only; empty for anybody else. */
  address: string;
  /** Why it cannot be installed here. */
  problem: string | null;
  requested: boolean;
};

/**
 * The Firecrawl of Local mode: one for the whole server, installed and removed by the person who runs it (it changes what runs for
 * everybody). Anyone else asks, which puts a card in that person's Catch up, and is told when it is running.
 */
export function createFirecrawlSetup(
  db: Database,
  deps: {
    standing: MembershipLookup;
    stack: Stack;
    settings: Pick<SettingsService, "get" | "set" | "unset">;
  },
) {
  const { stack, settings } = deps;
  // In memory: the engine says what is installed, this only says what is happening now.
  let phase: Phase = "idle";
  let progress: StackProgress | null = null;
  let error: string | null = null;
  let running: Promise<void> = Promise.resolve();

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

  async function asked(): Promise<Asked[]> {
    const admin = await root();
    if (!admin) return [];
    const rows = await inWorkspace(admin.workspaceId, async () =>
      db
        .select({ id: attentionItem.id, sourceKey: attentionItem.sourceKey })
        .from(attentionItem)
        .where(
          and(
            eq(attentionItem.ownerUserId, admin.userId),
            eq(attentionItem.kind, "service_install"),
            eq(attentionItem.subjectId, SERVICE),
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
    person: { userId: string; workspaceId: string | undefined },
    failure?: string,
  ) {
    const admin = await root();
    if (!admin) throw new ServiceSetupError("UNAVAILABLE", "Nobody runs this server yet.");
    const [who] = await db.select({ name: user.name }).from(user).where(eq(user.id, person.userId));
    await inWorkspace(admin.workspaceId, () =>
      raiseAttention(db, admin.userId, {
        kind: "service_install",
        subjectId: SERVICE,
        title: failure ? `${LABEL} could not be installed` : `${LABEL} was asked for`,
        detail: failure ?? `${who?.name ?? "Somebody"} asks for ${LABEL} to run on this server.`,
        nextAction: "Install it, or dismiss the request.",
        resultLink: SERVICE_PATH,
        sourceKey: requestKey(person.workspaceId ?? "", person.userId),
      }),
    );
    return admin.userId;
  }

  async function succeeded(actor: ActiveActor, closed: Asked[]) {
    // Somebody may have asked while it was installing.
    const late = await asked();
    await close(late);
    const people = new Map([...closed, ...late].map((c) => [`${c.workspaceId}:${c.userId}`, c]));
    await inWorkspace(actor.workspaceId, () =>
      audit(db, actor.userId, { kind: "service_install", outcome: "ok", detail: SERVICE }),
    );
    for (const person of people.values()) {
      if (person.userId === actor.userId) continue;
      await inWorkspace(person.workspaceId, () =>
        raiseAttention(db, person.userId, {
          kind: "service_ready",
          subjectId: SERVICE,
          title: `${LABEL} is running`,
          detail: "Choose Local in the plugin's settings and give it to a bot.",
          resultLink: SERVICE_PATH,
          sourceKey: `service-ready:${SERVICE}`,
        }),
      );
    }
    return [...people.values()].map((p) => p.userId);
  }

  const notify = (userIds: string[]) => events.publish(userIds, topics.services);

  const onlyRoot = (actor: ActiveActor, verb: string) => {
    if (!isRoot(actor))
      throw new ServiceSetupError(
        "FORBIDDEN",
        `Only the administrator of this server can ${verb} ${LABEL}.`,
      );
  };

  const notBusy = () => {
    if (phase !== "idle")
      throw new ServiceSetupError("UNAVAILABLE", `${LABEL} is busy. Try again in a moment.`);
  };

  return {
    async status(actor: ActiveActor): Promise<FirecrawlStatus> {
      const [containers, address, requests] = await Promise.all([
        stack.containers(),
        settings.get("firecrawlUrl"),
        asked(),
      ]);
      return {
        may: isRoot(actor) ? "install" : "ask",
        setUp: address ? "yes" : "no",
        phase,
        progress: phase === "installing" ? progress : null,
        error,
        containers,
        address: isRoot(actor) ? address : "",
        problem: containers === "none" && !address ? await stack.problem() : null,
        requested: requests.some((c) => c.userId === actor.userId),
      };
    },

    /** Starts the install and returns; status says how it goes. A second call while one runs does nothing. */
    async install(actor: ActiveActor) {
      onlyRoot(actor, "install");
      if (phase === "installing") return;
      notBusy();
      const why = await stack.problem();
      if (why) throw new ServiceSetupError("UNAVAILABLE", why);
      // Two calls may have passed the checks above together.
      if (phase !== ("idle" as Phase)) return;
      phase = "installing";
      progress = null;
      error = null;
      const waiting = await asked();
      await close(waiting);
      notify([actor.userId]);
      running = (async () => {
        try {
          const url = await stack.install((p) => {
            progress = p;
            notify([actor.userId]);
          });
          await settings.set(actor, "firecrawlUrl", url, { via: "person" });
          phase = "idle";
          notify([actor.userId, ...(await succeeded(actor, waiting))]);
        } catch (e) {
          phase = "idle";
          error = e instanceof StackError ? e.message : "The install did not finish.";
          if (!(e instanceof StackError)) console.error("firecrawl install failed", e);
          await inWorkspace(actor.workspaceId, () =>
            audit(db, actor.userId, {
              kind: "service_install",
              outcome: "failed",
              detail: SERVICE,
            }),
          );
          // The requests were not met: they come back, saying why.
          for (const person of waiting) await raiseRequest(person, error);
          notify([actor.userId, ...waiting.map((p) => p.userId)]);
        } finally {
          progress = null;
        }
      })().catch((e: unknown) => console.error("firecrawl install follow-up failed", e));
    },

    /** Stops and removes what Zetta installed. An address the person typed themselves stays. */
    async remove(actor: ActiveActor) {
      onlyRoot(actor, "remove");
      notBusy();
      phase = "removing";
      error = null;
      notify([actor.userId]);
      try {
        const ours = await stack.address();
        await stack.remove();
        if (ours && ours === (await settings.get("firecrawlUrl")))
          await settings.unset(actor, "firecrawlUrl", { via: "person" });
        await inWorkspace(actor.workspaceId, () =>
          audit(db, actor.userId, { kind: "service_install", outcome: "ok", detail: "removed" }),
        );
      } catch (e) {
        if (e instanceof StackError) throw new ServiceSetupError("UNAVAILABLE", e.message);
        throw e;
      } finally {
        phase = "idle";
        notify([actor.userId]);
      }
    },

    /** "Ask an admin": a card for the person who runs the server. Asking again updates the same card. */
    async request(actor: ActiveActor) {
      if (isRoot(actor))
        throw new ServiceSetupError("INVALID", "You run this server: install it yourself.");
      if (await settings.get("firecrawlUrl"))
        throw new ServiceSetupError("UNAVAILABLE", "It is already installed.");
      const admin = await raiseRequest({ userId: actor.userId, workspaceId: actor.workspaceId });
      notify([actor.userId, admin]);
    },

    /** Resolves when the running install ended (tests). */
    settled: () => running,
  };
}
export type FirecrawlSetup = ReturnType<typeof createFirecrawlSetup>;
