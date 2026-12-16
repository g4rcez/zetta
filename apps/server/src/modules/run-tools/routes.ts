/** POST /api/run-tools/mcp: the computer as tools inside a Claude Code run (see computer/run-tools.ts). */
export { createRunToolRoutes } from "../computer/run-tools";
/** POST /api/run-tools/rules: the workspace rules hook of a Claude Code run asks here before each tool call. */
export { createEngineRuleRoutes } from "../workspace-rules/engine-hook";
