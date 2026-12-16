/**
 * The workspace rules for what Claude Code runs inside its own process: its Bash, file and web tools, and the MCP servers bound into the
 * run. A `PreToolUse` hook (engine-hook-cli.ts), added when a rule could concern the run, sends each tool call here before it happens
 * and the answer allows or denies it. See docs/decisions/workspace-rules.md, "Claude Code's own tools".
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Database } from "@zetta/db";
import { tenant } from "@zetta/db";
import {
  ruleMatches,
  UNKNOWN,
  type ActionFacts,
  type LoadedRule,
} from "@zetta/core/workspace-rules";
import { Elysia } from "elysia";

import { audit, auditToolDetail } from "../features/audit";
import { currentReach } from "../server-reach";
import { callFacts, commandPrograms, urlFacts } from "./facts";
import type { EngineRules, RunGuard, RunGuardInput } from "./run-guard";
import { refusalForBot, type RuleGate } from "./store";

/** Tools that change nothing outside the run; what they lead to (a subagent's calls, a workflow's) is checked call by call. */
const INSIDE_THE_RUN = new Set([
  "Agent",
  "Task",
  "Skill",
  "SlashCommand",
  "ToolSearch",
  "TodoWrite",
  "TaskCreate",
  "TaskGet",
  "TaskList",
  "TaskUpdate",
  "TaskStop",
  "TaskOutput",
  "KillShell",
  "BashOutput",
  "AskUserQuestion",
  "EnterPlanMode",
  "ExitPlanMode",
  "EnterWorktree",
  "ExitWorktree",
  "ListAgents",
  "SendMessage",
  "SubagentHandback",
  "ReportFindings",
  "ScheduleWakeup",
  "CronCreate",
  "CronDelete",
  "CronList",
  "StructuredOutput",
  "EndConversation",
  "Workflow",
  "WaitForMcpServers",
  "LSP",
]);
const SHELL = new Set(["Bash", "Monitor", "PowerShell", "REPL"]);
const FILE_READ = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead"]);
const FILE_WRITE = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
/** Tools that put something on claude.ai. */
const PUBLISHES = new Set(["Artifact", "ShareOnboardingGuide"]);
const CLAUDE_AI = new Set([...PUBLISHES, "RemoteTrigger", "SendUserFile", "PushNotification"]);

export type EngineCall = {
  tool: string;
  input: Record<string, unknown>;
  /** File paths the call touches, as the hook resolved them (with what a link points to). */
  paths?: readonly string[];
};
type Run = Pick<RunGuardInput, "botId" | "userId" | "startedBy" | "mcpNames">;
const text = (v: unknown) => (typeof v === "string" ? v : undefined);

/** The facts of one tool call of the engine, or undefined when no rule is asked about it. */
export function engineFacts(call: EngineCall, run: Run): ActionFacts | undefined {
  const { tool, input } = call;
  const who = { bot: run.botId, person: run.userId, started_by: run.startedBy };
  const base = { action_kind: "none", ...who };
  const paths = call.paths?.length
    ? call.paths
    : [text(input.file_path) ?? text(input.notebook_path) ?? text(input.path)].filter(
        (p): p is string => Boolean(p),
      );
  const files = paths.length ? paths : UNKNOWN;
  if (tool.startsWith("mcp__")) {
    const rest = tool.slice("mcp__".length);
    const at = rest.indexOf("__");
    const server = at < 0 ? rest : rest.slice(0, at);
    const name = at < 0 ? "" : rest.slice(at + 2);
    if (server === "zetta_computer")
      // Acting on the computer is checked by the tool itself, with the address it opens (computer/run-tools.ts).
      return name === "computer_act" ? undefined : { tool: "computer", ...base };
    return callFacts(
      { kind: "mcp", args: { server: run.mcpNames?.[server] ?? server, tool: name, args: input } },
      { botId: run.botId, personId: run.userId, startedBy: run.startedBy },
    );
  }
  if (tool === "ListMcpResourcesTool" || tool === "ReadMcpResourceTool") {
    const server = text(input.server);
    return {
      tool: "mcp",
      plugin_tool: tool,
      ...(server ? { plugin: run.mcpNames?.[server] ?? server } : {}),
      ...base,
    };
  }
  if (SHELL.has(tool)) {
    const socket = (input.ws as { url?: unknown } | undefined)?.url;
    if (tool === "Monitor" && typeof socket === "string")
      return { tool: "web", ...urlFacts(socket), ...base };
    // Only a Bourne shell command line can be read; PowerShell and code are not.
    const command = tool === "Bash" || tool === "Monitor" ? text(input.command) : undefined;
    return {
      tool: "shell",
      command: command === undefined ? UNKNOWN : commandPrograms(command),
      ...base,
    };
  }
  if (FILE_READ.has(tool)) return { tool: "file_read", file_path: files, ...base };
  if (FILE_WRITE.has(tool)) return { tool: "file_write", file_path: files, ...base };
  if (tool === "WebFetch") return { tool: "web", ...urlFacts(text(input.url) ?? ""), ...base };
  if (tool === "WebSearch") return { tool: "web", ...base };
  if (CLAUDE_AI.has(tool))
    return {
      tool: "web",
      ...urlFacts("https://claude.ai/"),
      ...base,
      ...(PUBLISHES.has(tool) ? { action_kind: "share" } : {}),
      ...(paths.length ? { file_path: paths } : {}),
    };
  if (INSIDE_THE_RUN.has(tool)) return undefined;
  // A tool this server does not know: what it is cannot be told, so a rule that names tools refuses it.
  return { tool: UNKNOWN, ...base };
}

/**
 * Whether any rule could refuse something the engine does in this run: the same evaluator, with what only the call will tell left
 * unknown. A rule that names another bot, person or starter, or another kind of tool, does not count, and neither does a permit.
 */
export function rulesConcern(rules: readonly LoadedRule[], run: RunGuardInput): boolean {
  const who = { bot: run.botId, person: run.userId, started_by: run.startedBy };
  const u = UNKNOWN;
  const calls: ActionFacts[] = [
    { tool: "shell", action_kind: "none", command: u },
    { tool: "file_read", action_kind: "none", file_path: u },
    { tool: "file_write", action_kind: "none", file_path: u },
    { tool: "web", action_kind: u, web_host: u, web_url: u, file_path: u },
    {
      tool: "mcp",
      action_kind: u,
      plugin: u,
      plugin_tool: u,
      recipient_domain: u,
      web_host: u,
      web_url: u,
    },
    ...(run.computer ? [{ tool: "computer", action_kind: "none" }] : []),
  ];
  return rules.some(
    (r) =>
      r.state === "enabled" &&
      r.effect !== "permit" &&
      (!r.condition || calls.some((c) => ruleMatches(r.condition!, { ...c, ...who }) !== "no")),
  );
}

type Grant = Run & {
  workspaceId?: string | undefined;
  check(call: EngineCall): Promise<string | undefined>;
};
const grants = new Map<string, Grant>();

function grantOf(header: string | null): Grant | undefined {
  const token = /^Bearer (\S{20,200})$/.exec(header ?? "")?.[1];
  if (!token) return undefined;
  for (const [k, g] of grants) {
    const a = Buffer.from(k),
      b = Buffer.from(token);
    if (a.length === b.length && timingSafeEqual(a, b)) return g;
  }
  return undefined;
}

/** The address the hook reaches this server at, as the computer tools do (computer/run-tools.ts). */
export const rulesUrl = () => `${currentReach().origin}/api/run-tools/rules`;

/** The reason a call is refused, after the audit row naming the rule, or undefined to let it run. */
async function judge(
  db: Pick<Database, "insert">,
  gate: RuleGate,
  run: Run,
  call: EngineCall,
): Promise<string | undefined> {
  const facts = engineFacts(call, run);
  if (!facts) return undefined;
  const d = await gate.check(facts);
  if (d.outcome === "continue") return undefined;
  await audit(db, run.userId, {
    kind: "workspace_rule",
    outcome: "denied",
    botId: run.botId,
    detail: call.tool.startsWith("mcp__")
      ? auditToolDetail("mcp", String(facts.plugin_tool ?? ""))
      : auditToolDetail("engine", call.tool),
    ...(d.rule.id ? { rule: d.rule } : {}),
  });
  const what = `the ${call.tool} tool`;
  return d.outcome === "forbid"
    ? refusalForBot(d, what)
    : `${what}: not done. The workspace rule “${d.rule.description}” asks a person to approve this first, and a tool of this run cannot show the card. Do not try it again another way; tell the user in one line what you wanted to do, so they can do it themselves or ask an administrator.`;
}

/** What the harness asks before a run (run-guard.ts): nothing when no rule concerns it, so a workspace without rules pays nothing. */
export function createEngineRunGuard(
  db: Pick<Database, "insert">,
  gate: RuleGate,
  url: () => string = rulesUrl,
): RunGuard {
  return async (run): Promise<EngineRules | undefined> => {
    // Rules that cannot be read concern every run: the hook asks, and the answer refuses.
    const rules = await gate.active?.().catch(() => undefined);
    if (rules && !rulesConcern(rules, run)) return undefined;
    const token = randomBytes(32).toString("base64url");
    grants.set(token, {
      botId: run.botId,
      userId: run.userId,
      startedBy: run.startedBy,
      mcpNames: run.mcpNames,
      workspaceId: tenant.current(),
      check: (call) => judge(db, gate, run, call),
    });
    return { url: url(), token, revoke: () => void grants.delete(token) };
  };
}

/** POST /api/run-tools/rules: only the token of a run that is going is accepted. */
export function createEngineRuleRoutes() {
  return new Elysia().post("/api/run-tools/rules", async ({ request, body }) => {
    const g = grantOf(request.headers.get("authorization"));
    if (!g) return Response.json({ error: "unauthorized" }, { status: 401 });
    if (g.workspaceId) tenant.claim(g.workspaceId);
    const b = (body ?? {}) as { tool?: unknown; input?: unknown; paths?: unknown };
    if (typeof b.tool !== "string" || !b.tool)
      return Response.json({ error: "invalid" }, { status: 400 });
    const reason = await g.check({
      tool: b.tool,
      input: typeof b.input === "object" && b.input ? (b.input as Record<string, unknown>) : {},
      paths: Array.isArray(b.paths) ? b.paths.filter((p) => typeof p === "string") : [],
    });
    return reason ? { decision: "deny", reason } : { decision: "allow" };
  });
}
