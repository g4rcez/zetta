/**
 * Whose AG-UI agent a bot may name. A bot on the `ag-ui` engine runs on its owner's agent (and key), so the agent in its `model` must
 * be one of the owner's own active agents when the bot is created or changed, not only when it runs. Only the name and the framework
 * leave this file: never the address and never the header.
 */
import { AGUI_PROVIDER } from "@zetta/core/agui";
import type { Database } from "@zetta/db";
import { and, asc, eq, ne } from "@zetta/db/query";
import { connection } from "@zetta/db/schema/connections";

export type OwnedAgent = { id: string; name: string; framework: string };

/** The bot names an agent that is not one of its owner's active agents. */
export class AgentNotOwnedError extends Error {
  constructor() {
    super("AGENT_NOT_AVAILABLE");
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const activeOf = (ownerUserId: string) =>
  and(
    eq(connection.ownerUserId, ownerUserId),
    eq(connection.provider, AGUI_PROVIDER),
    eq(connection.state, "active"),
    ne(connection.configBaseUrl, ""),
  );
const fields = { id: connection.id, name: connection.label, framework: connection.configModel };

/** The person's active agents, oldest first (name and framework only). */
export async function ownAgents(db: Database, ownerUserId: string): Promise<OwnedAgent[]> {
  return db
    .select(fields)
    .from(connection)
    .where(activeOf(ownerUserId))
    .orderBy(asc(connection.createdAt));
}

/** One of the person's active agents by id, or null. */
export async function ownAgent(
  db: Database,
  ownerUserId: string,
  id: string,
): Promise<OwnedAgent | null> {
  if (!UUID.test(id)) return null;
  const [row] = await db
    .select(fields)
    .from(connection)
    .where(and(eq(connection.id, id), activeOf(ownerUserId)));
  return row ?? null;
}

/** Throws `AgentNotOwnedError` when a bot of `ownerUserId` on the `ag-ui` engine would name an agent that is not theirs. */
export async function assertOwnAgent(
  db: Database,
  ownerUserId: string,
  harness: string | null | undefined,
  model: string | null | undefined,
) {
  if (harness !== "ag-ui") return;
  if (!model || !(await ownAgent(db, ownerUserId, model))) throw new AgentNotOwnedError();
}

/**
 * The agent a person names in words (the Chief knows agents by name only): an exact name first, ignoring case, then a single partial
 * match. `ambiguous` when several fit.
 */
export function agentByName(
  agents: readonly OwnedAgent[],
  name: string,
): OwnedAgent | "ambiguous" | null {
  const want = name.trim().toLowerCase();
  if (!want) return null;
  const exact = agents.filter((a) => a.name.toLowerCase() === want);
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return "ambiguous";
  const part = agents.filter((a) => a.name.toLowerCase().includes(want));
  return part.length === 1 ? part[0]! : part.length ? "ambiguous" : null;
}

/**
 * A `zetta:create_bot` block on an AG-UI agent. Bots know agents by name only, so the block names one (`agent`), and the owner's
 * agent with that name goes in `model`. `shown` is what the approval card lists: the agent's name and framework, never its id,
 * address or header.
 */
export async function aguiCreateArgs(
  db: Database,
  ownerUserId: string,
  args: Record<string, unknown>,
): Promise<{ args: Record<string, unknown>; shown: Record<string, unknown> } | { error: string }> {
  const { agent: name, model: _model, ...rest } = args;
  if (typeof name !== "string" || !name.trim())
    return {
      error: 'a bot on an AG-UI agent needs "agent": the name of one of the user\'s agents.',
    };
  const hit = agentByName(await ownAgents(db, ownerUserId), name);
  if (hit === "ambiguous")
    return { error: `several of the user's AG-UI agents match "${name}": give its full name.` };
  if (!hit) return { error: `the user has no AG-UI agent called "${name}".` };
  return {
    args: { ...rest, harness: "ag-ui", model: hit.id },
    shown: {
      ...rest,
      harness: "ag-ui",
      agent: hit.framework ? `${hit.name} (${hit.framework})` : hit.name,
    },
  };
}
