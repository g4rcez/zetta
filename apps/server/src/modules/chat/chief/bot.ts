import { botRole } from "@zetta/core/bot-role";
import { and, asc, eq } from "@zetta/db/query";
import { bot } from "@zetta/db/schema/chat";

import { snapshotBotConfig } from "../../bots/bot-revision";
import { SharingError } from "../../bot-sharing/service";
import { AccessError } from "../../identity/access";
import type { BotInput } from "../service";
import { changedFields, createBotQuality, restorePatch } from "../../bot-quality/service";
import { agentByName, ownAgents, type OwnedAgent } from "../../agui/owned";
import { pick, sameValue, short } from "./resolve";
import type { ChiefArgs } from "./schemas";
import type { Applied, ApplyCtx, ChiefCtx, DiffLine, Outcome } from "./types";

type Row = typeof bot.$inferSelect;
export const owned = (ctx: ChiefCtx): Promise<Row[]> =>
  ctx.deps.db
    .select()
    .from(bot)
    .where(and(eq(bot.ownerUserId, ctx.actor.userId), eq(bot.archived, false)))
    .orderBy(asc(bot.createdAt));

/** A bot on an AG-UI agent shows the agent's name, never its id (the Chief knows agents by name and framework only). */
const agentOf = (b: Row, agents: readonly OwnedAgent[]) =>
  b.harness === "ag-ui"
    ? (agents.find((x) => x.id === b.model)?.name ?? "an agent that is no longer registered")
    : undefined;
const summary = (b: Row, agents: readonly OwnedAgent[]) => ({
  id: b.id,
  name: b.name,
  kind: b.kind,
  harness: b.harness,
  ...(b.harness === "ag-ui" ? { agent: agentOf(b, agents) } : { model: b.model }),
  visibility: b.visibility,
  computerMode: b.computerMode,
  codeAccess: b.codeAccess,
  outputStyle: b.outputStyle,
  folderId: b.folderId,
  version: b.version,
});

const FIELDS = [
  "name",
  "description",
  "role",
  "personality",
  "instructions",
  "harness",
  "model",
  "outputStyle",
  "outputStyleId",
  "visibility",
  "computerMode",
  "codeAccess",
  "commitIdentity",
  "commitEmail",
  "requiredConnections",
  "contextBytes",
  "summaryMode",
  "summaryMaxChars",
  "summaryGapBytes",
  "chatSearchLimit",
  "voice",
  "voiceLanguage",
] as const;

export async function runBot(ctx: ChiefCtx, a: ChiefArgs<"bot">): Promise<Outcome> {
  const bots = await owned(ctx);
  // Read only where agents matter: a list or get, and a change that touches an AG-UI agent.
  const wantAgents =
    a.action === "list" ||
    a.action === "get" ||
    (a.action === "update" && (a.agent !== undefined || a.harness === "ag-ui")) ||
    bots.some((b) => b.harness === "ag-ui");
  const agents = wantAgents ? await ownAgents(ctx.deps.db, ctx.actor.userId) : [];
  if (a.action === "list")
    return {
      read: `bot.list:\n${JSON.stringify(bots.map((b) => ({ ...summary(b, agents), role: botRole(b), description: b.description.slice(0, 200) })))}${agents.length ? `\nThe user's AG-UI agents (a bot runs on one with harness "ag-ui" and "agent": its name):\n${JSON.stringify(agents.map((x) => ({ name: x.name, framework: x.framework || undefined })))}` : ""}`,
    };
  if (a.action === "get") {
    const r = pick(bots, a.bot, (b) => b.name, "bot");
    if ("error" in r) return r;
    const b = r.hit;
    return {
      read: `bot.get:\n${JSON.stringify({ ...summary(b, agents), role: b.role, shownAs: botRole(b), description: b.description, personality: b.personality, instructions: b.instructions, commitIdentity: b.commitIdentity, commitEmail: b.commitEmail, requiredConnections: b.requiredConnections, contextBytes: b.contextBytes, summaryMode: b.summaryMode, summaryMaxChars: b.summaryMaxChars, summaryGapBytes: b.summaryGapBytes, chatSearchLimit: b.chatSearchLimit, voice: b.voice, voiceLanguage: b.voiceLanguage })}`,
    };
  }
  const r = pick(bots, a.bot, (b) => b.name, "bot");
  if ("error" in r) return r;
  const target = r.hit;
  if (a.action === "stats" || a.action === "history" || a.action === "restore") {
    // Reads and the restore card need only the database and `updateBot`; the saved-test runner (which needs the chat) is not used here.
    const quality = createBotQuality(ctx.deps.db, { chat: ctx.deps.chat as never });
    if (a.action === "stats") {
      const {
        series: _series,
        days: _days,
        ...volume
      } = await quality.activity(ctx.actor, target.id);
      return {
        read: `bot.stats:\n${JSON.stringify({ ...(await quality.stats(ctx.actor, target.id, a.days ?? 7)), activity30Days: volume })}`,
      };
    }
    if (a.action === "history") {
      const h = await quality.revisions(ctx.actor, target.id);
      return {
        read: `bot.history:\n${JSON.stringify(
          h.revisions.map((v) => ({
            version: v.version,
            current: v.current,
            at: v.createdAt,
            changed: v.changed,
          })),
        )}`,
      };
    }
    const h = await quality.revisions(ctx.actor, target.id);
    const old = h.revisions.find((v) => v.version === a.version);
    if (!old) return { error: `${target.name} has no saved version ${a.version}.` };
    if (old.current) return { error: `version ${a.version} is what ${target.name} has now.` };
    const changes = restorePatch(old.config);
    const fields = changedFields(snapshotBotConfig(target), changes);
    if (!fields.length) return { error: `version ${a.version} would change nothing.` };
    return {
      plan: {
        title: `Bring back version ${a.version} of ${target.name}`,
        diff: fields.map((f): DiffLine => ({
          field: f,
          from: short((snapshotBotConfig(target) as Record<string, unknown>)[f]),
          to: short((changes as Record<string, unknown>)[f]),
        })),
        patch: {
          tool: "bot",
          op: "update",
          botId: target.id,
          expectedVersion: target.version,
          changes,
        },
      },
    };
  }
  if (a.action === "share") {
    const { sharing } = ctx.deps;
    if (!sharing) return { error: "sharing a bot is not available on this server." };
    if (target.kind === "chief") return { error: "the chief is always private." };
    if (a.visibility !== "people" && a.with?.length)
      return { error: "only a bot shared with some people has a list of people." };
    if (a.visibility === "people" && !a.with?.length)
      return { error: "name the people to share it with, as with: [names]." };
    const now = await sharing.read(ctx.actor, target.id);
    const wanted: { userId: string; name: string }[] = [];
    for (const name of a.visibility === "people" ? (a.with ?? []) : []) {
      const found = await sharing.people(ctx.actor, name);
      const exact = found.filter((p) => p.name.toLowerCase() === name.toLowerCase());
      const hits = exact.length ? exact : found;
      if (hits.length !== 1)
        return {
          error: hits.length
            ? `"${name}" matches ${hits.length} people (${hits.map((p) => p.name).join(", ")}): give the full name.`
            : `no one in the workspace is called "${name}".`,
        };
      if (!wanted.some((w) => w.userId === hits[0]!.userId)) wanted.push(hits[0]!);
    }
    const listed = now.people.items.map((p) => p.name);
    const to = wanted.map((p) => p.name);
    if (
      now.visibility === a.visibility &&
      (a.visibility !== "people" ||
        JSON.stringify(listed.slice().sort()) === JSON.stringify(to.slice().sort()))
    )
      return { error: `${target.name} is already shared like that; nothing to change.` };
    return {
      plan: {
        title: `Change who can use ${target.name}`,
        diff: [
          { field: "bot", from: null, to: target.name },
          { field: "visibility", from: now.visibility, to: a.visibility },
          ...(a.visibility === "people" || listed.length
            ? [{ field: "people", from: listed.join(", ") || null, to: to.join(", ") || null }]
            : []),
        ],
        patch: {
          tool: "bot",
          op: "share",
          botId: target.id,
          visibility: a.visibility,
          userIds: wanted.map((p) => p.userId),
          expectedVersion: now.version,
        },
        baseVersion: now.version,
      },
    };
  }
  if (a.action === "archive") {
    if (target.kind === "chief") return { error: "the chief cannot be archived." };
    return {
      plan: {
        title: `Archive ${target.name}`,
        diff: [{ field: "archive", from: target.name, to: "archived" }],
        patch: { tool: "bot", op: "archive", botId: target.id },
      },
    };
  }
  if (a.action === "move") {
    const spaces = await ctx.deps.chat.listFolders(ctx.actor);
    let to: { id: string; name: string } | null = null;
    if (a.folder !== null) {
      const w = pick(spaces, a.folder, (x) => x.name, "folder");
      if ("error" in w) return w;
      to = w.hit;
    }
    if ((target.folderId ?? null) === (to?.id ?? null))
      return { error: `${target.name} is already there.` };
    const from = spaces.find((s) => s.id === target.folderId)?.name ?? null;
    return {
      plan: {
        title: `Move ${target.name}`,
        diff: [
          { field: "bot", from: null, to: target.name },
          { field: "folder", from, to: to?.name ?? null },
        ],
        patch: { tool: "bot", op: "move", botId: target.id, folderId: to?.id ?? null },
      },
    };
  }
  const { action: _a, bot: _b, agent, ...fields } = a;
  if (target.kind === "chief" && fields.visibility === "team")
    return { error: "the chief is always private." };
  const changes: Record<string, unknown> = {};
  const diff: DiffLine[] = [{ field: "bot", from: null, to: target.name }];
  // An AG-UI agent is named by its name; the card shows names, never the id that goes in `model`.
  const agentNow = agentOf(target, agents) ?? null;
  if (agent !== undefined || fields.harness === "ag-ui") {
    const hit =
      agent !== undefined
        ? agentByName(agents, agent)
        : (agents.find((x) => target.harness === "ag-ui" && x.id === target.model) ?? null);
    if (hit === "ambiguous")
      return { error: `several of the user's AG-UI agents match "${agent}": give its full name.` };
    if (!hit)
      return {
        error:
          agent !== undefined
            ? `the user has no AG-UI agent called "${agent}".`
            : 'name the agent: "agent" with its name from bot.list.',
      };
    fields.harness = "ag-ui";
    fields.model = hit.id;
    if (target.harness !== "ag-ui" || target.model !== hit.id)
      diff.push({ field: "agent", from: agentNow, to: hit.name });
  }
  // Off an agent: its id is no model of the new engine, so the engine's default applies unless one is named.
  if (target.harness === "ag-ui" && fields.harness && fields.harness !== "ag-ui")
    fields.model ??= null;
  const onAgent = (fields.harness ?? target.harness) === "ag-ui";
  for (const k of FIELDS) {
    const to = (fields as Record<string, unknown>)[k];
    if (to === undefined || sameValue(to, target[k])) continue;
    changes[k] = to;
    // The agent row above stands for the model of a bot on an AG-UI agent.
    if (k === "model" && onAgent) continue;
    diff.push({
      field: k,
      from: k === "model" && agentNow ? agentNow : short(target[k]),
      to: short(to),
    });
  }
  if (!Object.keys(changes).length)
    return { error: `${target.name} already has those settings; nothing to change.` };
  return {
    plan: {
      title: `Change ${target.name}`,
      diff,
      patch: {
        tool: "bot",
        op: "update",
        botId: target.id,
        changes,
        expectedVersion: target.version,
      },
      baseVersion: target.version,
    },
  };
}

type BotPatch = {
  op: "update" | "move" | "archive" | "share";
  visibility?: "private" | "people" | "team";
  userIds?: string[];
  botId: string;
  changes?: Partial<BotInput>;
  expectedVersion?: number;
  folderId?: string | null;
  /** The key of a card stored before the rename; it must still apply. */
  workspaceId?: string | null;
};
export async function applyBot(ctx: ApplyCtx, p: Record<string, unknown>): Promise<Applied> {
  const v = p as unknown as BotPatch;
  const { chat } = ctx.deps;
  // A stale version makes updateBot throw NOT_FOUND, which marks the proposal stale like a form that lost a race.
  if (v.op === "update") await chat.updateBot(ctx.actor, v.botId, v.expectedVersion!, v.changes!);
  else if (v.op === "share") {
    const { sharing } = ctx.deps;
    if (!sharing) throw new AccessError("NOT_FOUND");
    try {
      await sharing.set(ctx.actor, v.botId, {
        expectedVersion: v.expectedVersion!,
        visibility: v.visibility!,
        ...(v.visibility === "people" ? { userIds: v.userIds ?? [] } : {}),
      });
    } catch (e) {
      // A bot that changed since the card was made marks the proposal stale, like a form that lost a race.
      if (e instanceof SharingError && e.code === "CONFLICT") throw new AccessError("NOT_FOUND");
      throw e;
    }
  } else if (v.op === "move")
    await chat.moveBot(ctx.actor, v.botId, v.folderId ?? v.workspaceId ?? null);
  else await chat.archiveBot(ctx.actor, v.botId);
}
