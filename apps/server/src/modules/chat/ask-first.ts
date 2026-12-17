/**
 * The kinds of action that ask first (`@zetta/core/action-kinds`), as the chat service reads them from a tool call and from a card. The
 * rules are in core; this file only gathers the facts the server has: the tool's name and what it says about itself (the plugin
 * registry), the names of the arguments, and for computer use the label of the button the bot clicks.
 */
import {
  ACTION_KIND_SETTING,
  classifyAction,
  sortKinds,
  strictestPolicy,
  type ActionKind,
  type AskPolicy,
} from "@zetta/core/action-kinds";
import { pluginToolEffect } from "../integrations/tool-search";
import { readSetting, type SettingsReader } from "../settings/service";

type Call = { kind: string; args?: unknown };
type Effect = "read" | "write" | "send" | undefined;
const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const text = (v: unknown) => (typeof v === "string" ? v : undefined);

/**
 * Plugin tools that run another tool named in an argument. The real tool is that name (a tool identifier, not text the bot wrote), and
 * its arguments are the ones under `args`.
 */
const DISPATCH: Record<string, { name: string; args: string }> = {
  apps_call: { name: "path", args: "input" },
  composio_execute: { name: "tool", args: "arguments" },
  composio_send: { name: "tool", args: "arguments" },
};
/** `apps.github-triage.issues.delete`: the tool is the end of the path; the app's own name does not decide. */
const lastParts = (path: string) => path.split(".").slice(-2).join(".");

/** What a plugin or MCP call is, as the classifier takes it. */
function toolFacts(plugin: string | undefined, tool: string, args: unknown, effectOf: EffectOf) {
  const inner = DISPATCH[tool];
  const a = record(args);
  const named = inner ? text(a[inner.name]) : undefined;
  if (inner && named)
    return { tool: lastParts(named), argNames: Object.keys(record(a[inner.args])) };
  return {
    tool,
    argNames: Object.keys(a),
    effect: plugin === undefined ? undefined : effectOf(plugin, tool),
  };
}
type EffectOf = (plugin: string, tool: string) => Effect;

/** The kind of one tool call, or undefined. Only calls that act outside Zetta, or delete, have one. */
export function callActionKind(
  c: Call,
  effectOf: EffectOf = pluginToolEffect,
): ActionKind | undefined {
  const a = record(c.args);
  if (c.kind === "plugin" && typeof a.tool === "string")
    return classifyAction(toolFacts(text(a.plugin) ?? "", a.tool, a.args, effectOf));
  if (c.kind === "mcp" && typeof a.tool === "string")
    return classifyAction(toolFacts(undefined, a.tool, a.args, effectOf));
  // Computer use: the text of the button the bot clicks. What it types into a field is content, and never decides.
  if (c.kind === "browser" && a.action === "click_text" && typeof a.text === "string")
    return classifyAction({ label: a.text });
  if (c.kind === "discussion" && a.action === "delete") return "delete";
  return undefined;
}

/** What narrows a remembered answer for a call that has a kind: the tool, or the button. */
export function callTarget(c: Call): string {
  const a = record(c.args);
  if (c.kind === "plugin") return `${String(a.plugin ?? "")}.${String(a.tool ?? "")}`;
  if (c.kind === "mcp") return `${String(a.server ?? "")}.${String(a.tool ?? "")}`;
  if (c.kind === "browser")
    return `click:${String(a.text ?? "")
      .trim()
      .toLowerCase()
      .slice(0, 40)}`;
  return `${c.kind}.${String(a.action ?? "")}`;
}

/** The calls of a held bot action (`bot_action`), read from the card's patch. */
const callsOf = (patch: unknown): Call[] => {
  const calls = record(patch).calls;
  return Array.isArray(calls)
    ? calls.filter((c): c is Call => typeof record(c).kind === "string")
    : [];
};

/** The kinds of a card, each once. Empty for a card of no kind: it behaves as it always did. */
export function cardActionKinds(
  kind: string,
  patch: unknown,
  effectOf: EffectOf = pluginToolEffect,
): ActionKind[] {
  const p = record(patch);
  if (kind === "bot_action")
    return sortKinds(callsOf(patch).map((c) => callActionKind(c, effectOf)));
  // A setup change: the operation says what it does (`remove`, `share`, `role_remove`). These are the server's own words for changes
  // inside Zetta, so only deleting and sharing are read from them: `publish` of a skill to the team is not a public post.
  if (kind === "chief_action" && typeof p.op === "string") {
    const found = classifyAction({ tool: p.op, effect: "write" });
    return found === "delete" || found === "share" ? [found] : [];
  }
  if (kind === "tool_resume") {
    const pause = record(p.pause);
    if (pause.mail) return ["send"];
    const plugin = text(p.plugin) ?? "";
    const tool = text(p.pluginTool) ?? "";
    // The plugin's own tool first; a tool that runs another (`apps_call`) is read from the name the service gave the call.
    const own = tool ? classifyAction({ tool, effect: effectOf(plugin, tool) }) : undefined;
    const served = text(pause.tool);
    return sortKinds([
      own ??
        (served && pause.mode === "approval"
          ? classifyAction({ tool: lastParts(served) })
          : undefined),
    ]);
  }
  return [];
}

/** The part of a rule's key that a kind adds: the kinds, and for a held bot action the tools or buttons they were given for. */
export function kindKey(kind: string, patch: unknown, kinds: readonly ActionKind[]): string {
  if (!kinds.length) return "";
  const targets =
    kind === "bot_action"
      ? [
          ...new Set(
            callsOf(patch)
              .filter((c) => callActionKind(c) !== undefined)
              .map(callTarget),
          ),
        ].sort()
      : [];
  return `!${kinds.join("+")}${targets.length ? `@${targets.join(",")}` : ""}`;
}

/**
 * What the workspace of the work decided for a card's kinds: the strictest of them. A card of no kind is `members_choose`, as before the
 * kinds existed. Read on each use (the settings service keeps a short cache), so a change of the setting counts at once.
 */
export async function askPolicy(
  settings: SettingsReader | undefined,
  kinds: readonly ActionKind[],
): Promise<AskPolicy> {
  const policies: AskPolicy[] = [];
  for (const k of kinds)
    policies.push((await readSetting(settings, ACTION_KIND_SETTING[k])) as AskPolicy);
  return strictestPolicy(policies);
}
