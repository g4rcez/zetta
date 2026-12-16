/**
 * What the harness asks before it starts an engine run: do the workspace rules concern the tools this engine runs inside its own process?
 * No imports from the rest of the server, so the harness can read it (engine-hook.ts is what services.ts puts here).
 */
import { UNKNOWN, type RunStarter } from "@zetta/core/workspace-rules";

export type RunGuardInput = {
  botId: string;
  userId: string;
  startedBy: RunStarter | typeof UNKNOWN;
  /** The run has the computer tools (computer/run-tools.ts). */
  computer: boolean;
  /** MCP server names of the run that differ from the name a rule uses (see McpRun.ruleNames). */
  mcpNames?: Readonly<Record<string, string>> | undefined;
};

/** One run's check: the address its hook asks and the token that names the run. `revoke` when the process ends. */
export type EngineRules = { url: string; token: string; revoke(): void };
export type RunGuard = (run: RunGuardInput) => Promise<EngineRules | undefined>;

let current: RunGuard | undefined;
export const setRunGuard = (guard: RunGuard | undefined) => {
  current = guard;
};
export const runGuard = () => current;

/** What started the turn that runs under a signal, kept like its step bound (chat/run-pause.ts). */
const starters = new WeakMap<AbortSignal, RunStarter>();
export const bindRunStarter = (signal: AbortSignal | undefined, starter: RunStarter) => {
  if (signal) starters.set(signal, starter);
};
/** Unknown for a run nobody bound: a rule that depends on the starter then refuses. */
export const runStarterOf = (signal: AbortSignal | undefined): RunStarter | typeof UNKNOWN =>
  (signal && starters.get(signal)) ?? UNKNOWN;
