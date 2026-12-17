// What a Composio tool does to the world, read from the slug Composio gives it and the tags it carries. This decides which of the plugin's
// tools may run it (composio_read, composio_execute or composio_send), and with that which card a bot's call waits behind.
//
// The rule fails toward the safer side: only a tool Composio itself tags `readOnlyHint` is a read; a tool whose slug says it puts
// something in front of other people is a send; anything else, known or not, is a write.
import type { PluginTool } from "../registry";

export type ToolEffect = NonNullable<PluginTool["effect"]>;

/** Words in a slug (`GMAIL_SEND_EMAIL`) that mean the tool puts something in front of other people, in the person's name. */
const SEND_WORDS = new Set([
  "SEND",
  "REPLY",
  "FORWARD",
  "PUBLISH",
  "TWEET",
  "POST",
  "BROADCAST",
  "INVITE",
  "SHARE",
  "NOTIFY",
]);

/**
 * `slug` is the tool's slug with its toolkit prefix; `tags` are Composio's tool tags (`readOnlyHint`, `destructiveHint`, ...).
 * A destructive tool is never a read, whatever else it says.
 */
export function classifyTool(slug: string, tags: readonly unknown[] = []): ToolEffect {
  const has = (tag: string) => tags.includes(tag);
  if (has("readOnlyHint") && !has("destructiveHint")) return "read";
  const words = slug
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  // The first word is the toolkit (`SLACK_...`): a toolkit called Post or Send does not make all its tools sends.
  return words.slice(1).some((w) => SEND_WORDS.has(w)) ? "send" : "write";
}
