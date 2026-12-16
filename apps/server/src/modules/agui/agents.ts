/**
 * Registered AG-UI agents. Each is a `connection` of provider `ag-ui`, as a model on a person's own server is one of provider
 * `compatible` (see @zetta/core/agui): the name is the connection's label, the address `config_base_url`, the framework `config_model`,
 * and the optional `Authorization` header is the sealed secret (or the no-header placeholder). Nothing here returns the header: it is
 * opened only by `forRun`, for one run of the agent's owner's bot.
 *
 * Who: any active person registers their own agents, as they add their own remote MCP servers. The address follows the remote MCP rule
 * (public addresses only unless the setting `allowPrivateNetwork` is on), checked here and again before every run and redirect.
 */
import {
  AGUI_LIMITS,
  AGUI_NO_HEADER,
  AGUI_PROVIDER,
  aguiHeader,
  cleanFramework,
  isHeaderValue,
} from "@zetta/core/agui";
import type { Database } from "@zetta/db";
import { and, asc, eq } from "@zetta/db/query";
import { connection } from "@zetta/db/schema/connections";
import {
  AccessError,
  createMembershipLookup,
  issueBackgroundActor,
  type ActiveActor,
} from "../identity/access";
import type { ConnectionsService } from "../connections/service";
import type { PrivateNetwork } from "../settings/private-network";
import { checkAgentUrl, type AguiTarget } from "./run";

export type AguiAgentView = {
  id: string;
  name: string;
  url: string;
  framework: string;
  createdAt: number;
};
/** What an edit does to the header. Only `replace` carries a value, which is sealed and never read back. */
export type AguiHeaderChange =
  | { action: "keep" }
  | { action: "remove" }
  | { action: "replace"; value: string };
export class AguiInputError extends Error {
  constructor(readonly field: "name" | "header" | "url") {
    super("INVALID");
  }
}

const viewOf = (r: {
  id: string;
  label: string;
  configBaseUrl: string;
  configModel: string;
  createdAt: Date;
}): AguiAgentView => ({
  id: r.id,
  name: r.label,
  url: r.configBaseUrl,
  framework: r.configModel,
  createdAt: r.createdAt.getTime(),
});

export function createAguiAgents(deps: {
  db: Database;
  connections: Pick<ConnectionsService, "create" | "replace" | "revoke" | "secretFor">;
  allowPrivate?: PrivateNetwork | undefined;
  checkPublic?: (url: string) => Promise<void>;
  /** The owner as an actor for a run outside their request (their membership checked now). Default: `issueBackgroundActor`. */
  actorFor?: (userId: string) => Promise<ActiveActor | null>;
}) {
  const { db } = deps;
  const lookup = createMembershipLookup(db);
  const actorFor = deps.actorFor ?? ((userId: string) => issueBackgroundActor(lookup, userId));
  const columns = {
    id: connection.id,
    label: connection.label,
    configBaseUrl: connection.configBaseUrl,
    configModel: connection.configModel,
    createdAt: connection.createdAt,
    revision: connection.revision,
  };
  const active = (ownerUserId: string) =>
    and(
      eq(connection.ownerUserId, ownerUserId),
      eq(connection.provider, AGUI_PROVIDER),
      eq(connection.state, "active"),
    );
  /** One of the person's active agents (the address saved), or undefined. */
  const one = async (ownerUserId: string, id: string) =>
    (
      await db
        .select(columns)
        .from(connection)
        .where(and(eq(connection.id, id), active(ownerUserId)))
    ).find((r) => r.configBaseUrl !== "");

  return {
    /** The person's agents, oldest first. At most 100: a list, not a catalogue. */
    async list(a: ActiveActor): Promise<AguiAgentView[]> {
      const rows = await db
        .select(columns)
        .from(connection)
        .where(active(a.userId))
        .orderBy(asc(connection.createdAt))
        .limit(100);
      return rows.filter((r) => r.configBaseUrl !== "").map(viewOf);
    },

    async register(
      a: ActiveActor,
      v: { name: string; url: string; framework?: string | undefined; header?: string | null },
    ): Promise<AguiAgentView> {
      const name = v.name.trim();
      if (!name || name.length > AGUI_LIMITS.name) throw new AguiInputError("name");
      if (v.header != null && !isHeaderValue(v.header)) throw new AguiInputError("header");
      if (v.url.trim().length > AGUI_LIMITS.url) throw new AguiInputError("url");
      const url = await checkAgentUrl(v.url, deps);
      const created = await deps.connections.create(a, {
        provider: AGUI_PROVIDER,
        label: name,
        secret: v.header ?? AGUI_NO_HEADER,
      });
      const framework = cleanFramework(v.framework ?? "");
      await db
        .update(connection)
        .set({ configBaseUrl: url, configModel: framework })
        .where(and(eq(connection.id, created.id), active(a.userId)));
      const saved = await one(a.userId, created.id);
      if (!saved) throw new AccessError("NOT_FOUND");
      return viewOf(saved);
    },

    /**
     * Changes one of the person's agents in place: the id stays, so every bot that names it keeps working. The address is checked
     * again exactly as at registration. The header is write-only: `keep` leaves it, `replace` seals the new value over it (the
     * connection store's replace: same id, new credential version), `remove` puts the no-header placeholder in its place.
     */
    async update(
      a: ActiveActor,
      id: string,
      v: {
        name?: string | undefined;
        url?: string | undefined;
        framework?: string | undefined;
        header: AguiHeaderChange;
      },
    ): Promise<AguiAgentView> {
      const row = await one(a.userId, id);
      if (!row) throw new AccessError("NOT_FOUND");
      const name = v.name === undefined ? row.label : v.name.trim();
      if (!name || name.length > AGUI_LIMITS.name) throw new AguiInputError("name");
      if (v.header.action === "replace" && !isHeaderValue(v.header.value))
        throw new AguiInputError("header");
      if (v.url !== undefined && v.url.trim().length > AGUI_LIMITS.url)
        throw new AguiInputError("url");
      // Every check before any write: a refused address leaves the agent as it was.
      const url = v.url === undefined ? row.configBaseUrl : await checkAgentUrl(v.url, deps);
      const framework = v.framework === undefined ? row.configModel : cleanFramework(v.framework);
      if (v.header.action !== "keep")
        await deps.connections.replace(
          a,
          id,
          row.revision,
          v.header.action === "replace" ? v.header.value : AGUI_NO_HEADER,
        );
      await db
        .update(connection)
        .set({ label: name, configBaseUrl: url, configModel: framework, updatedAt: new Date() })
        .where(and(eq(connection.id, id), active(a.userId)));
      const saved = await one(a.userId, id);
      if (!saved) throw new AccessError("NOT_FOUND");
      return viewOf(saved);
    },

    async remove(a: ActiveActor, id: string) {
      const row = await one(a.userId, id);
      if (!row) throw new AccessError("NOT_FOUND");
      await deps.connections.revoke(a, id, row.revision);
      return { id };
    },

    /**
     * The agent a run of the owner's bot calls, with its header opened for this run. The owner, never the person who asks: an agent
     * is part of the bot's configuration, like its engine, and its header stays with whoever registered it.
     */
    async forRun(ownerUserId: string, id: string): Promise<AguiTarget | null> {
      const row = await one(ownerUserId, id);
      if (!row) return null;
      // A person who left the workspace gets no actor: their agent stops with them.
      const owner = await actorFor(ownerUserId).catch(() => null);
      const secret = owner
        ? await deps.connections.secretFor(owner, id).catch(() => undefined)
        : undefined;
      if (!secret) return null;
      const header = aguiHeader(secret.toString("utf8"));
      secret.fill(0);
      return { id: row.id, name: row.label, url: row.configBaseUrl, authorization: header };
    },
  };
}
export type AguiAgents = ReturnType<typeof createAguiAgents>;
