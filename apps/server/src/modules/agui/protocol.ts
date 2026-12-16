/**
 * The part of AG-UI Zetta speaks, as its own schemas. Pinned to the protocol version 1.0 as published in `@ag-ui/core` 1.0.5 (its zod
 * schemas, `dist/schemas.mjs`); no client library is used. The transport is the protocol's HTTP one: a POST of the run input as JSON,
 * answered with Server-Sent Events whose `data` is one JSON event each.
 *
 * The agent is untrusted. Every event is parsed with a schema, an event of a type not listed here (or one that does not match its
 * schema) is dropped, and an event larger than the limit is refused. Fields Zetta does not read (`rawEvent`, `metadata`, `timestamp`)
 * are stripped by the schemas.
 */
import { z } from "zod";

/** The protocol version these schemas follow (`PROTOCOL_VERSION` of `@ag-ui/core` 1.0.5). */
export const AGUI_PROTOCOL_VERSION = "1.0";

const id = z.string().min(1).max(256);
const name = z.string().min(1).max(256);
const text = z.string();
const subagent = { subagentRunId: z.string().max(256).optional() };
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional();
/** Token counts for one provider and model, as AG-UI reports them: input and output are totals, the cache counts are parts of input. */
const usage = z
  .array(
    z.object({
      inputTokens: count,
      outputTokens: count,
      cachedInputTokens: count,
      cacheWriteInputTokens: count,
    }),
  )
  .max(64)
  .optional();
const textRole = z.enum(["developer", "system", "assistant", "user"]).optional();
/**
 * Something the run needs from outside before it goes on (`Interrupt`): the run ends with outcome `interrupt`, and the next run on the
 * thread answers it with a `resume` entry naming its id. `responseSchema` is a JSON Schema the protocol carries opaquely.
 */
const interrupt = z.object({
  id,
  reason: z.string().max(256),
  message: z.string().max(2000).optional(),
  toolCallId: id.optional(),
  subagentRunId: z.string().max(256).optional(),
  responseSchema: z.record(z.string(), z.unknown()).optional().catch(undefined),
  expiresAt: z.string().max(64).optional().catch(undefined),
});
export type AguiInterrupt = z.infer<typeof interrupt>;

export const aguiEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("RUN_STARTED"), threadId: id.optional(), runId: id.optional() }),
  z.object({
    type: z.literal("RUN_FINISHED"),
    threadId: id.optional(),
    runId: id.optional(),
    // An outcome Zetta cannot read (an interrupt without a valid one) is not dropped with the event: it reads as no outcome.
    outcome: z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("success") }),
        z.object({ type: z.literal("cancelled") }),
        z.object({ type: z.literal("interrupt"), interrupts: z.array(interrupt).min(1).max(16) }),
      ])
      .optional()
      .catch(undefined),
    usage,
  }),
  z.object({
    type: z.literal("RUN_ERROR"),
    message: z.string().max(10_000),
    code: z.string().max(256).optional(),
    usage,
  }),
  z.object({ type: z.literal("TEXT_MESSAGE_START"), messageId: id, role: textRole, ...subagent }),
  z.object({ type: z.literal("TEXT_MESSAGE_CONTENT"), messageId: id, delta: text, ...subagent }),
  z.object({ type: z.literal("TEXT_MESSAGE_END"), messageId: id, ...subagent }),
  z.object({
    type: z.literal("TEXT_MESSAGE_CHUNK"),
    messageId: id.optional(),
    role: textRole,
    delta: text.optional(),
    ...subagent,
  }),
  z.object({
    type: z.literal("TOOL_CALL_START"),
    toolCallId: id,
    toolCallName: name,
    parentMessageId: id.optional(),
    ...subagent,
  }),
  z.object({ type: z.literal("TOOL_CALL_ARGS"), toolCallId: id, delta: text, ...subagent }),
  z.object({ type: z.literal("TOOL_CALL_END"), toolCallId: id, ...subagent }),
  z.object({
    type: z.literal("TOOL_CALL_CHUNK"),
    toolCallId: id.optional(),
    toolCallName: name.optional(),
    parentMessageId: id.optional(),
    delta: text.optional(),
    ...subagent,
  }),
  // `content` is what the agent's own tool returned: a source for the check of what the bot sends (chat/send-check.ts).
  z.object({
    type: z.literal("TOOL_CALL_RESULT"),
    messageId: id,
    toolCallId: id,
    content: text.optional(),
    ...subagent,
  }),
  z.object({ type: z.literal("STEP_STARTED"), stepName: name, ...subagent }),
  z.object({ type: z.literal("STEP_FINISHED"), stepName: name, ...subagent }),
  // State is the agent's own: Zetta keeps none of it, so only the shape is checked.
  z.object({ type: z.literal("STATE_SNAPSHOT"), snapshot: z.unknown() }),
  z.object({ type: z.literal("STATE_DELTA"), delta: z.array(z.unknown()) }),
  z.object({ type: z.literal("CUSTOM"), name: name, value: z.unknown() }),
  z.object({ type: z.literal("REASONING_START"), ...subagent }),
]);
export type AguiEvent = z.infer<typeof aguiEvent>;
export type AguiTokenUsage = NonNullable<
  Extract<AguiEvent, { type: "RUN_FINISHED" }>["usage"]
>[number];

/** Limits of one event. */
export const MAX_EVENT_BYTES = 1_048_576;

export type ParsedEvent =
  | { ok: true; event: AguiEvent }
  | { ok: false; reason: "oversized" | "not_json" | "unknown" | "invalid" };

/** One SSE `data` payload as an event. `unknown`: a type Zetta does not handle (dropped); `invalid`: a known type with a bad shape. */
export function parseEvent(data: string, maxBytes = MAX_EVENT_BYTES): ParsedEvent {
  if (Buffer.byteLength(data) > maxBytes) return { ok: false, reason: "oversized" };
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return { ok: false, reason: "not_json" };
  }
  const type = (json as { type?: unknown } | null)?.type;
  if (typeof type !== "string" || !KNOWN.has(type)) return { ok: false, reason: "unknown" };
  const parsed = aguiEvent.safeParse(json);
  return parsed.success ? { ok: true, event: parsed.data } : { ok: false, reason: "invalid" };
}
const KNOWN = new Set<string>(aguiEvent.options.map((o) => o.shape.type.value));

export class SseOversizedError extends Error {
  constructor() {
    super("oversized");
  }
}

/**
 * Server-Sent Events, decoded as the bytes arrive. `push` returns the `data` of every event completed by this chunk; `end` the last one,
 * when the stream ended without the blank line. `event:`, `id:`, `retry:` and comment lines are ignored (AG-UI sends one kind of
 * event). Throws `SseOversizedError` when one event (or one line still being read) grows past `maxBytes`.
 */
export class SseDecoder {
  private decoder = new TextDecoder();
  private line = "";
  private data: string[] = [];
  private size = 0;
  private lastCr = false;
  constructor(private maxBytes = MAX_EVENT_BYTES) {}

  push(chunk: Uint8Array | string): string[] {
    const s = typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
    const out: string[] = [];
    let start = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c !== "\n" && c !== "\r") continue;
      // A CRLF pair ends one line: the LF right after a CR that closed a line is skipped.
      if (c === "\n" && i === start && this.lastCr && this.line === "") {
        this.lastCr = false;
        start = i + 1;
        continue;
      }
      this.line += s.slice(start, i);
      this.takeLine(out);
      this.lastCr = c === "\r";
      start = i + 1;
    }
    if (start < s.length) {
      this.lastCr = false;
      this.line += s.slice(start);
    }
    if (Buffer.byteLength(this.line) + this.size > this.maxBytes) throw new SseOversizedError();
    return out;
  }

  end(): string[] {
    const out: string[] = [];
    if (this.line) this.takeLine(out);
    if (this.data.length) out.push(this.flush());
    return out;
  }

  private takeLine(out: string[]) {
    const line = this.line;
    this.line = "";
    if (line === "") {
      if (this.data.length) out.push(this.flush());
      return;
    }
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    if (field !== "data") return;
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    this.size += Buffer.byteLength(value) + 1;
    if (this.size > this.maxBytes) throw new SseOversizedError();
    this.data.push(value);
  }

  private flush() {
    const v = this.data.join("\n");
    this.data = [];
    this.size = 0;
    return v;
  }
}
