/**
 * Zetta's own tools for a remote AG-UI agent, and the guard on what it writes.
 *
 * A CLI bot calls a Zetta tool by writing a `zetta:<kind>` block in its reply, and the chat service runs every block it finds
 * (`parseTools`, then the tool loop of `finishReply`: permissions, approval cards, audit, untrusted-content wrapping). An agent gets the
 * same tools as AG-UI frontend tools (`zetta_<kind>`). When it calls one, Zetta writes the block itself from the call's arguments, so the
 * call takes exactly the path a CLI bot's block takes, with no extra powers. The agent's own text can never become such a block: a fence
 * that opens with `zetta` in it is broken before the text reaches the chat (`FenceGuard`).
 */
import { z } from "zod";
import { noControl } from "@zetta/core/agui";
import { planSchema, toolSchemas } from "../chat/tools";

export const TOOL_PREFIX = "zetta_";

/** What the agent reads about the tools, in front of the bot's own system text. */
export const AGUI_TOOL_GUIDE =
  "You run as a Zetta bot. The Zetta tools described below as `zetta:<name>` blocks are offered to you as tools named `zetta_<name>`: call the tool with the block's JSON object as its arguments, and you get its result in the next run. Never write those blocks in your text: here they are shown as plain text and do nothing.";

export type AguiTool = { name: string; description: string; parameters: Record<string, unknown> };

const KINDS = [...Object.keys(toolSchemas), "plan"] as const;
const schemaOf = (kind: string): z.ZodType =>
  kind === "plan" ? planSchema : (toolSchemas[kind as keyof typeof toolSchemas] as z.ZodType);
const MAX_SCHEMA_BYTES = 48_000;
const cache = new Map<string, Record<string, unknown>>();

/** The JSON Schema of a tool's arguments. A union becomes an object with `anyOf` (frameworks want an object at the top). */
function parametersOf(kind: string): Record<string, unknown> {
  const hit = cache.get(kind);
  if (hit) return hit;
  let schema: Record<string, unknown>;
  try {
    const { $schema: _drop, ...json } = z.toJSONSchema(schemaOf(kind), {
      io: "input",
      unrepresentable: "any",
    }) as Record<string, unknown>;
    schema =
      json.type === "object"
        ? json
        : json.oneOf || json.anyOf
          ? { type: "object", anyOf: json.oneOf ?? json.anyOf }
          : { type: "object" };
    if (JSON.stringify(schema).length > MAX_SCHEMA_BYTES) schema = { type: "object" };
  } catch {
    schema = { type: "object" };
  }
  cache.set(kind, schema);
  return schema;
}

/**
 * The tools offered for one run: every Zetta tool the bot's prompt describes (the same text a CLI bot reads), and nothing it was not
 * told about. Offering a tool grants nothing: the tool loop checks each call as it checks a CLI bot's block.
 */
export function offeredTools(prompt: string): AguiTool[] {
  return KINDS.filter((kind) => new RegExp(`zetta:${kind}(?![a-z_])`).test(prompt)).map((kind) => ({
    name: `${TOOL_PREFIX}${kind}`,
    description: `The Zetta tool zetta:${kind}. Its actions and fields are in the Zetta tool guide of the system message.`,
    parameters: parametersOf(kind),
  }));
}

/** The `zetta:<kind>` block for one call of an offered tool. Arguments that are not JSON become a JSON string, which the tool loop refuses with a reason. */
export function fenceFor(kind: string, args: string): string {
  let body: string;
  try {
    body = JSON.stringify(JSON.parse(args.trim() || "{}"));
  } catch {
    body = JSON.stringify(args.slice(0, 2000));
  }
  // A backtick can only sit inside a JSON string here: escaped, it cannot close the block early.
  body = body.replaceAll("`", "\\u0060");
  return `\n\n\`\`\`zetta:${kind}\n${body}\n\`\`\`\n`;
}

/** A fence (three or more backticks or tildes) whose info text starts with `zetta`, anywhere in the text. */
const CARD_FENCE = /(`{3,}|~{3,})([ \t]*)(?=zetta)/gi;
/** The end of the text that could still become such a fence, or a secret, once more text arrives. */
const FENCE_TAIL = /(?:`+|~+)[ \t]*(?:z(?:e(?:t(?:t(?:a)?)?)?)?)?$/i;

/**
 * The agent's text on its way to the chat. A fence opening with `zetta` is broken (`'''zetta`), so no agent text becomes a tool call
 * or a card. Every secret given (the agent's own authorization header) is replaced with `[redacted]`. Works on text that arrives in
 * pieces: the end of a piece that could still be the start of one of those is held until the next piece (or `end`).
 */
export class FenceGuard {
  private held = "";
  constructor(private secrets: readonly string[] = []) {}

  push(delta: string): string {
    const all = this.held + delta;
    const keep = this.holdLength(all);
    this.held = all.slice(all.length - keep);
    return this.clean(all.slice(0, all.length - keep));
  }

  end(): string {
    const rest = this.held;
    this.held = "";
    return this.clean(rest);
  }

  /** Text that did not arrive as a stream (an error message, a step name, tool arguments). */
  clean(text: string): string {
    let out = text.replace(CARD_FENCE, "'''$2");
    for (const s of this.secrets) out = out.replaceAll(s, "[redacted]");
    return out;
  }

  private holdLength(text: string): number {
    let keep = FENCE_TAIL.exec(text)?.[0].length ?? 0;
    for (const s of this.secrets)
      for (let n = Math.min(s.length - 1, text.length); n > keep; n--)
        if (text.endsWith(s.slice(0, n))) {
          keep = n;
          break;
        }
    return keep;
  }
}

/** The secrets to keep out of the chat for one header: the whole value and its credential (after `Bearer `), when long enough to matter. */
export const headerSecrets = (header: string | null): string[] => {
  if (!header) return [];
  const credential = header.split(/\s+/).slice(1).join(" ");
  return [header, credential].filter((s) => s.length >= 6);
};

/** One line of agent text for a step label or an error: no control characters, no fences, bounded. */
export const oneLine = (s: string, max = 80) => {
  const line = noControl(s)
    .replace(/[`~]{3,}/g, "'''")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
