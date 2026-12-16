/** Harnesses Zetta can run a bot on, and the models each one may be asked for. Shared by the web app (select options) and the server (validation). */
export const HARNESSES = [
  "fixture",
  "claude-code",
  "codex",
  "pi",
  "omp",
  "opencode",
  "cursor",
  "hermes",
  "deepseek",
  "decision",
] as const;
export type Harness = (typeof HARNESSES)[number];

type ModelOption = { value: string; label: string };
/** Models each harness may run, passed to its CLI as `--model`. Empty value = the harness's own default. */
export const HARNESS_MODELS: Record<Harness, ModelOption[]> = {
  fixture: [],
  "claude-code": [
    { value: "claude-opus-5-5", label: "Opus 5.5 · most capable" },
    { value: "claude-sonnet-5-5", label: "Sonnet 5.5 · balanced" },
    { value: "claude-haiku-5-5", label: "Haiku 5.5 · fast and cheap" },
    { value: "claude-fable-5-1", label: "Fable 5.1" },
    { value: "opus", label: "Latest Opus (alias)" },
    { value: "sonnet", label: "Latest Sonnet (alias)" },
    { value: "haiku", label: "Latest Haiku (alias)" },
  ],
  codex: [
    { value: "gpt-5-codex", label: "GPT-5 Codex" },
    { value: "gpt-5", label: "GPT-5" },
    { value: "gpt-5-mini", label: "GPT-5 mini" },
  ],
  pi: [
    { value: "anthropic/claude-sonnet-5-5", label: "Anthropic · Sonnet 5.5" },
    { value: "anthropic/claude-haiku-5-5", label: "Anthropic · Haiku 5.5" },
    { value: "openai/gpt-5", label: "OpenAI · GPT-5" },
    // The plans Pi signs in to: a model here runs on an account of its provider.
    { value: "openai-codex/gpt-6.2-sol", label: "ChatGPT plan · GPT-6.2 Sol" },
    { value: "openai-codex/gpt-6-luna", label: "ChatGPT plan · GPT-6 Luna" },
    { value: "github-copilot/claude-sonnet-5.5", label: "Copilot · Sonnet 5.5" },
    { value: "github-copilot/gpt-6.2-sol", label: "Copilot · GPT-6.2 Sol" },
    { value: "xai/grok-4.7", label: "SuperGrok · Grok 4.7" },
    { value: "kimi-coding/kimi-for-coding", label: "Kimi Code · for coding" },
    { value: "meta/muse-spark-1.3", label: "Meta · Muse Spark 1.3" },
  ],
  omp: [
    { value: "anthropic/claude-sonnet-5-5", label: "Anthropic · Sonnet 5.5" },
    { value: "anthropic/claude-haiku-5-5", label: "Anthropic · Haiku 5.5" },
    { value: "openai/gpt-5", label: "OpenAI · GPT-5" },
  ],
  opencode: [
    { value: "anthropic/claude-sonnet-5-5", label: "Anthropic · Sonnet 5.5" },
    { value: "anthropic/claude-opus-5-5", label: "Anthropic · Opus 5.5" },
    { value: "openai/gpt-5", label: "OpenAI · GPT-5" },
  ],
  cursor: [
    { value: "auto", label: "Auto" },
    { value: "sonnet-4.5", label: "Claude Sonnet 4.5" },
    { value: "gpt-5", label: "GPT-5" },
  ],
  // Hermes picks its model and provider from its own config; naming one here would have to match the provider it is signed in to.
  hermes: [],
  // dsh reads its model from its own config (~/.dsh), not from a flag, so Zetta offers no list.
  deepseek: [],
  // No LLM: the builtin Laya model (default) or hosted Jev classifies the message and the bot sends the chosen option's reply.
  decision: [
    { value: "laya", label: "Laya · built in, free, private" },
    { value: "jev", label: "Jev · Typesafe, hosted, needs your Jev key" },
  ],
};

/** Select options for a harness's models; a saved model outside the list is kept so editing never silently drops it. */
export const modelOptions = (harness: string, current?: string | null): ModelOption[] => {
  const list = HARNESS_MODELS[harness as keyof typeof HARNESS_MODELS] ?? [];
  const extra =
    current && !list.some((m) => m.value === current) ? [{ value: current, label: current }] : [];
  return [{ value: "", label: "Harness default" }, ...list, ...extra];
};
/**
 * A bot on a remote AG-UI agent (`ag-ui`, see @zetta/core/agui) names the agent in its model: the id of one registered agent, never
 * empty. Whose agent it is gets checked where the bot runs.
 */
const AGENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Empty or null means "harness default" and is always allowed; the offline fixture takes no model at all. */
export const isAllowedModel = (harness: string, model: string | null | undefined) =>
  harness === "ag-ui"
    ? AGENT_ID.test(model ?? "")
    : !model ||
      (HARNESS_MODELS[harness as keyof typeof HARNESS_MODELS] ?? []).some((m) => m.value === model);

/**
 * How hard an engine can be told to think, in the engine's own words. An engine not listed has no such setting. Whether the chosen
 * model takes a level is the engine's own matter.
 */
export const THINKING_LEVELS: Partial<Record<Harness, readonly ThinkingLevel[]>> = {
  "claude-code": ["low", "medium", "high", "xhigh", "max"],
  codex: ["minimal", "low", "medium", "high", "xhigh"],
  pi: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
  omp: ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"],
  hermes: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
};
export const ALL_THINKING_LEVELS = [
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "auto",
] as const;
export type ThinkingLevel = (typeof ALL_THINKING_LEVELS)[number];

export const thinkingLevels = (harness: string): readonly ThinkingLevel[] =>
  THINKING_LEVELS[harness as Harness] ?? [];

/** The level to give this engine: a bot's saved level may belong to another engine (a fallback, a person's own choice). */
export const thinkingFor = (harness: string, level: string | null | undefined) =>
  thinkingLevels(harness).find((l) => l === level);
