/**
 * The workspace rules at the chat's tool loop (`runTools` in chat/service.ts): the facts of a call, the starter of its run, and what the
 * loop does with the answer. Kept here so the chat service only calls in.
 */
import {
  UNKNOWN,
  type RuleDecision,
  type RuleRef,
  type RunStarter,
} from "@zetta/core/workspace-rules";

import { audit } from "../features/audit";
import type { Database } from "@zetta/db";
import { callFacts, computerFacts } from "./facts";
import { refusalForBot, type RuleGate } from "./store";

/** The parts of a chat tool scope that say what started the run. */
type ScopeLike = {
  policy?: "default" | "inbound";
  startedFrom?: RunStarter | undefined;
  startedBy?: "user_message" | "server" | undefined;
  loopId?: string | undefined;
  discussionId?: string | undefined;
  by?: "command" | undefined;
};

/**
 * What started the run a call belongs to. An explicit `startedFrom` wins; otherwise: outside people for an inbound chat, a loop, a room
 * (bots talking to bots), the person's own message or typed command, and else Zetta itself.
 */
export function runStarter(scope: ScopeLike | undefined): RunStarter {
  if (scope?.policy === "inbound") return "inbound";
  if (scope?.startedFrom) return scope.startedFrom;
  if (scope?.loopId) return "loop";
  if (scope?.discussionId) return "bot";
  if (scope?.by === "command" || scope?.startedBy === "user_message") return "person";
  return "system";
}

type Call = { kind: string; args?: unknown };
export type CallVerdict =
  | { outcome: "run" }
  | { outcome: "refuse"; forBot: string; note: string }
  | { outcome: "ask"; rule: RuleRef };

/** A short closed token for the audit row: the call kind and, for a plugin or MCP call, its tool. */
const detailOf = (c: Call) => {
  const a = (c.args ?? {}) as {
    plugin?: unknown;
    server?: unknown;
    tool?: unknown;
    action?: unknown;
  };
  const d = `${c.kind}:${String(a.tool ?? a.action ?? "")}`.toLowerCase();
  return /^[a-z0-9_:.-]{1,40}$/.test(d) ? d : c.kind;
};

/**
 * Checks one call. A refusal is audited with the rule and comes back with what the bot and the person are told; an ask is audited when the
 * card is made (the caller holds the call). `approved`: the call runs because a person approved its card, which answers an ask (a forbid
 * still refuses: a rule added since the card was made counts).
 */
export async function checkCall<C extends Call>(
  db: Pick<Database, "insert">,
  gate: RuleGate | undefined,
  c: C,
  run: { botId: string; botName: string; personId: string; scope: ScopeLike | undefined },
  describe: (c: C) => string,
  approved: boolean,
): Promise<CallVerdict> {
  if (!gate) return { outcome: "run" };
  const facts = callFacts(c, {
    botId: run.botId,
    personId: run.personId,
    startedBy: runStarter(run.scope),
  });
  const d: RuleDecision = await gate.check(facts);
  if (d.outcome === "forbid") {
    await audit(db, run.personId, {
      kind: "workspace_rule",
      outcome: "denied",
      botId: run.botId,
      detail: detailOf(c),
      ...(d.rule.id ? { rule: d.rule } : {}),
    });
    return {
      outcome: "refuse",
      forBot: refusalForBot(d, describe(c)),
      note: `🛡 ${run.botName} tried ${describe(c)}, which a workspace rule does not allow: “${d.rule.description}”.`,
    };
  }
  if (d.outcome === "ask" && !approved) return { outcome: "ask", rule: d.rule };
  return { outcome: "run" };
}

/** The audit row of a call held for a card by a rule. */
export const auditHeld = (
  db: Pick<Database, "insert">,
  personId: string,
  botId: string,
  c: Call,
  rule: RuleRef,
) =>
  audit(db, personId, {
    kind: "workspace_rule",
    outcome: "held",
    botId,
    detail: detailOf(c),
    rule,
  });

/**
 * The check the computer tools inside a Claude Code run ask before each action (computer/run-tools.ts). A run cannot show a card, so an
 * ask refuses there too, with a note that the person can do the step or ask for it in chat.
 */
export function computerCheck(
  db: Pick<Database, "insert">,
  gate: RuleGate | undefined,
  run: { botId: string; personId: string; scope: ScopeLike | undefined },
) {
  if (!gate) return undefined;
  return async (action: { type: string; url?: string | undefined }) => {
    const d = await gate.check(
      computerFacts(action, {
        botId: run.botId,
        personId: run.personId,
        startedBy: runStarter(run.scope),
      }),
    );
    if (d.outcome === "continue") return undefined;
    await audit(db, run.personId, {
      kind: "workspace_rule",
      outcome: "denied",
      botId: run.botId,
      detail: `computer:${action.type}`.slice(0, 40),
      ...(d.rule.id ? { rule: d.rule } : {}),
    });
    return d.outcome === "forbid"
      ? refusalForBot(d, `computer ${action.type}`)
      : `computer ${action.type}: not done. The workspace rule “${d.rule.description}” asks a person to approve this first, and the computer tools of this run cannot show the card. Stop and tell the user in one line what you wanted to do, so they can do it or ask you in the chat.`;
  };
}

/**
 * A workflow's `tool` step (modules/features/workflows): checked as the workflow's bot, started by the workflow. A step cannot show the
 * rule's card, so an ask refuses it as a forbid does; the workflow's own approval step does not answer a rule.
 */
export async function workflowStepAllowed(
  db: Pick<Database, "insert">,
  gate: RuleGate | undefined,
  step: { kind: string; target: string; tool: string; args: unknown; botId?: string | undefined },
  personId: string,
): Promise<boolean> {
  if (!gate) return true;
  const call =
    step.kind === "mcp"
      ? { kind: "mcp", args: { server: step.target, tool: step.tool, args: step.args } }
      : step.kind === "plugin"
        ? { kind: "plugin", args: { plugin: step.target, tool: step.tool, args: step.args } }
        : { kind: step.kind, args: { tool: step.tool, args: step.args } };
  const facts = callFacts(call, { botId: step.botId ?? "", personId, startedBy: "workflow" });
  if (step.kind !== "plugin" && step.kind !== "mcp") {
    facts.plugin = step.target;
    facts.plugin_tool = step.tool;
  }
  if (!step.botId) delete facts.bot;
  const d = await gate.check(facts);
  if (d.outcome === "continue") return true;
  await audit(db, personId, {
    kind: "workspace_rule",
    outcome: "denied",
    botId: step.botId ?? null,
    detail: detailOf(call),
    ...(d.rule.id ? { rule: d.rule } : {}),
  });
  return false;
}

/**
 * One connection through the egress gateway (modules/egress): only its host is known there, and not what started the run. A refusal is
 * audited; an ask refuses, since a connection cannot wait for a card.
 */
export async function egressHostAllowed(
  db: Pick<Database, "insert">,
  gate: RuleGate | undefined,
  who: { userId: string; botId: string },
  host: string,
): Promise<boolean> {
  if (!gate) return true;
  const d = await gate.check({
    tool: "web",
    action_kind: "none",
    web_host: host,
    person: who.userId,
    started_by: UNKNOWN,
    ...(who.botId ? { bot: who.botId } : {}),
  });
  if (d.outcome === "continue") return true;
  await audit(db, who.userId, {
    kind: "workspace_rule",
    outcome: "denied",
    botId: who.botId || null,
    detail: "web:connect",
    ...(d.rule.id ? { rule: d.rule } : {}),
  });
  return false;
}
