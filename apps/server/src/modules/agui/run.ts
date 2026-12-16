/**
 * A bot turn on a remote AG-UI agent: the run input goes out as one POST, the answer comes back as Server-Sent Events, and what the
 * agent says becomes the same stream a CLI engine gives the turn pipeline (reply text, and progress lines for its steps).
 *
 * - Input: the bot's configuration and Zetta's working guidance as one system message, the conversation's recent messages, then the
 *   turn's text as a user message; a new run id each time, one thread id for every run of one reply.
 * - Zetta's tools are offered as frontend tools (see tools.ts). A call to one ends up as a `zetta:<kind>` block in the reply, so the
 *   chat service's tool loop runs it; the next round of that loop starts the next run, which carries the result as the tool message for
 *   that call, as AG-UI does.
 * - Failures are `HarnessError`s, like a CLI's: a refused address or a missing agent needs a person (`auth_required`), a timeout or a
 *   dropped stream can be tried again. A run never hangs: it has a time to connect, a silence limit, and a total limit.
 * - The time bound of a run nobody watches (run-pause.ts) applies, and the agent's own tool calls count as its steps.
 * - Pictures attached to the turn go as image parts of the user message (inline bytes, never a path), within the limits the chat
 *   accepts for an upload.
 * - An interrupt (a run that ends with outcome `interrupt`: the agent stopped to ask) becomes a `zetta:ask` card in the reply. The
 *   person's next message in that chat answers it: the next run goes on in the same thread with a `resume` entry per interrupt. An
 *   answer that comes after `interruptWaitMs` (or the interrupt's own `expiresAt`) starts a new run instead.
 */
import { uuidv7 } from "@zetta/core/uuid";
import { assertPublicUrl } from "../computer/service";
import { privateAllowed, type PrivateNetwork } from "../settings/private-network";
import { HarnessError, QUOTA_PATTERN } from "../chat/harness";
import { boundOf } from "../chat/run-pause";
import { engineSink } from "../chat/send-check-sink";
import type { CliProgress, TokenUsage } from "../chat/claude-stream";
import { MAX_IMAGE_BYTES, sniffImage } from "../chat/images";
import {
  parseEvent,
  SseDecoder,
  SseOversizedError,
  type AguiEvent,
  type AguiInterrupt,
} from "./protocol";
import {
  AGUI_TOOL_GUIDE,
  fenceFor,
  FenceGuard,
  headerSecrets,
  offeredTools,
  oneLine,
  TOOL_PREFIX,
} from "./tools";

/** `Retry-After` is a number of seconds or a date; the moment the agent says it will answer again, or nothing. */
function retryAfter(value: string | null): { resetsAt: string } | undefined {
  if (!value) return undefined;
  const at = /^\d+$/.test(value.trim()) ? Date.now() + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(at) && at > Date.now() && at < Date.now() + 45 * 24 * 3600_000
    ? { resetsAt: new Date(at).toISOString() }
    : undefined;
}

/** A registered agent, as a run needs it. `authorization` is the sealed header, opened for this run only. */
export type AguiTarget = { id: string; name: string; url: string; authorization: string | null };

export type AguiLimits = {
  /** Until the agent answers the POST with its headers. */
  connectMs: number;
  /** Silence (no byte at all) after which the run is stopped. */
  idleMs: number;
  /** One run, start to end. */
  maxRunMs: number;
  /** "Still working" after this much silence, once each time. */
  heartbeatMs: number;
  maxEventBytes: number;
  maxStreamBytes: number;
  /** Reply text of one run; the run ends there and keeps what it wrote. */
  maxTextChars: number;
  maxToolArgsBytes: number;
  /** Zetta tool calls taken from one run (the tool loop runs at most 8 blocks of a reply). */
  maxToolCalls: number;
  /** 307 and 308 only: each new address is checked again. */
  maxHops: number;
  /** The run input without its pictures; past it the thread starts over from the round's own text, which stands on its own. */
  maxInputBytes: number;
  /** Pictures sent with one message, each at most `maxImageBytes` (the chat's upload limit), all together at most `maxImagesBytes`. */
  maxImages: number;
  maxImageBytes: number;
  maxImagesBytes: number;
  /** How long an agent's question waits for the person's answer. */
  interruptWaitMs: number;
};
export const AGUI_RUN_LIMITS: AguiLimits = {
  connectMs: 30_000,
  idleMs: 120_000,
  maxRunMs: 30 * 60_000,
  heartbeatMs: 40_000,
  maxEventBytes: 1_048_576,
  maxStreamBytes: 16 * 1_048_576,
  maxTextChars: 200_000,
  maxToolArgsBytes: 65_536,
  maxToolCalls: 16,
  maxHops: 3,
  maxInputBytes: 2 * 1_048_576,
  maxImages: 8,
  maxImageBytes: MAX_IMAGE_BYTES,
  maxImagesBytes: 20 * 1_048_576,
  interruptWaitMs: 24 * 60 * 60_000,
};

export type AguiDeps = {
  /** The bot owner's registered agent with this id, or null when there is none (removed, someone else's, revoked). */
  agent(ownerUserId: string, agentId: string): Promise<AguiTarget | null>;
  /** Private addresses (the setting `allowPrivateNetwork`), asked at every check, as for remote MCP servers. */
  allowPrivate?: PrivateNetwork;
  /** The address check for public addresses. Default: `assertPublicUrl`, the one remote MCP servers use. */
  checkPublic?: (url: string) => Promise<void>;
  fetch?: typeof fetch;
  limits?: Partial<AguiLimits>;
};

export type AguiTurn = {
  bot: { id: string; ownerUserId: string; model: string | null };
  /** The bot's configuration and Zetta's guidance (the pipeline's `system`). */
  system: string;
  /** This round's text (the pipeline's prepared turn text, without the history). */
  text: string;
  /** The conversation's recent messages, oldest first, already cut to size and redacted by the bot's hooks. */
  past: readonly { role: string; content: string }[];
  signal?: AbortSignal | undefined;
  onUsage?: ((usage: TokenUsage) => void) | undefined;
  /** Pictures attached to this turn (files on this server): read and sent as image parts, never as paths. */
  images?: readonly { name: string; path: string }[] | undefined;
  /**
   * The chat this turn answers in. Only with it can the agent's question wait for an answer; without it (a room, a routine) the
   * question is shown and the run ends.
   */
  conversationId?: string | undefined;
  /** Who sent this turn: only their next message answers the question the agent asked them. */
  userId?: string | undefined;
  /** The person's message as the bot's hooks left it: the answer to a waiting question goes back as these words. */
  answer?: string | undefined;
};

type ImagePart = {
  type: "image";
  source: { type: "data"; value: string; mimeType: string };
};
type UserContent = string | ({ type: "text"; text: string } | ImagePart)[];
type ResumeEntry = { interruptId: string; status: "resolved" | "cancelled"; payload?: unknown };

type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type Message =
  | { id: string; role: "system"; content: string }
  | { id: string; role: "user"; content: UserContent }
  | { id: string; role: "assistant"; content?: string; toolCalls?: ToolCall[] }
  | { id: string; role: "tool"; content: string; toolCallId: string };
/** One reply's conversation with the agent: every run of the tool loop goes on from here. Keyed by the turn's signal. */
type Thread = { threadId: string; messages: Message[]; pending: { id: string; name: string }[] };
const threads = new WeakMap<AbortSignal, Thread>();
/** An agent's question waiting for the person's answer in one chat (keyed by chat and bot). */
type Waiting = {
  threadId: string;
  messages: Message[];
  interrupts: AguiInterrupt[];
  agentId: string;
  userId: string | undefined;
  until: number;
};
/** At most this many questions of one run go on the card (the card's own limit); the others are answered as cancelled. */
const ASK_MAX = 4;

/** The address rule of an agent, at registration and before every request (and every redirect): the remote MCP server rule. */
export async function checkAgentUrl(
  raw: string,
  o: { allowPrivate?: PrivateNetwork | undefined; checkPublic?: (url: string) => Promise<void> },
): Promise<string> {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new AguiAddressError();
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new AguiAddressError();
  if (u.username || u.password || u.hash || u.href.length > 512) throw new AguiAddressError();
  if (!(await privateAllowed(o.allowPrivate)))
    await (o.checkPublic ?? assertPublicUrl)(u.href).catch(() => {
      throw new AguiAddressError();
    });
  return u.href;
}
export class AguiAddressError extends Error {
  constructor() {
    super("BLOCKED_URL");
  }
}

const ROLE_OF: Record<string, "user" | "assistant"> = { user: "user", assistant: "assistant" };
/** A chat message as an AG-UI message. A stored system notice is never sent with system authority: it goes as a user message. */
const pastMessage = (m: { role: string; content: string }): Message => ({
  id: uuidv7(),
  role: ROLE_OF[m.role] ?? "user",
  content: ROLE_OF[m.role] ? m.content : `[Zetta notice] ${m.content}`,
});
/** The size of the run input, leaving out the bytes of pictures (they have limits of their own). */
const sizeOf = (v: unknown) =>
  Buffer.byteLength(
    JSON.stringify(v, (k, x) =>
      k === "value" && typeof x === "string" && x.length > 1024 ? "" : (x as unknown),
    ),
  );
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);

const ADDRESS_REFUSED =
  "The agent's address is not allowed on this server (private and local addresses need the administrator's permission). Change it in Studio > Accounts.";

/** Messages for the run: what this thread already said, then the round's text as the tool result or as a new user message. */
function messagesFor(
  turn: AguiTurn,
  max: number,
  images: ImagePart[],
): { thread: Thread; messages: Message[] } {
  const fresh = (): Thread => ({
    threadId: uuidv7(),
    messages: turn.past.map(pastMessage),
    pending: [],
  });
  let thread = (turn.signal && threads.get(turn.signal)) || fresh();
  const next = (t: Thread): Message[] =>
    t.pending.length
      ? [
          ...t.messages,
          // One result text holds every call's result (the tool loop runs them together): it goes with the last call.
          ...t.pending.map((p, i) => ({
            id: uuidv7(),
            role: "tool" as const,
            toolCallId: p.id,
            content:
              i === t.pending.length - 1
                ? turn.text
                : "The result of this call is in the last tool message of this round.",
          })),
        ]
      : [
          ...t.messages,
          {
            id: uuidv7(),
            role: "user",
            content: images.length ? [{ type: "text", text: turn.text }, ...images] : turn.text,
          },
        ];
  let messages = next(thread);
  // Too long to send whole: start the thread over with the round's text, which repeats the request and the results.
  if (sizeOf(messages) > max) {
    thread = { ...fresh(), messages: [] };
    messages = next(thread);
  }
  return { thread, messages };
}

/**
 * The turn's pictures as image parts: the bytes inline with the type they really are. A picture past the size limits, or not a PNG,
 * JPEG, WebP or GIF, is not sent (the chat refuses such an upload too); `refused` counts them so the agent can be told.
 */
export async function imagePartsOf(
  images: readonly { path: string }[],
  limits: Pick<AguiLimits, "maxImages" | "maxImageBytes" | "maxImagesBytes">,
): Promise<{ parts: ImagePart[]; refused: number }> {
  const parts: ImagePart[] = [];
  let refused = 0;
  let total = 0;
  for (const img of images) {
    if (parts.length >= limits.maxImages) {
      refused++;
      continue;
    }
    const file = Bun.file(img.path);
    const size = await file
      .stat()
      .then((s) => (s.isFile() ? s.size : -1))
      .catch(() => -1);
    if (size <= 0 || size > limits.maxImageBytes || total + size > limits.maxImagesBytes) {
      refused++;
      continue;
    }
    const bytes = await file.bytes().catch(() => undefined);
    const type = bytes && bytes.byteLength === size ? sniffImage(bytes) : undefined;
    if (!bytes || !type) {
      refused++;
      continue;
    }
    total += size;
    parts.push({
      type: "image",
      source: { type: "data", value: Buffer.from(bytes).toString("base64"), mimeType: type },
    });
  }
  return { parts, refused };
}

const REFUSED_IMAGES = (n: number) =>
  `[Zetta notice] ${n === 1 ? "One attached picture was" : `${n} attached pictures were`} not sent: larger than ${MAX_IMAGE_BYTES / 1_048_576} MB, too many, or not a PNG, JPEG, WebP or GIF picture.`;

/** The options a card can offer for one interrupt, read from its answer schema: a short list of words, or yes and no. */
function optionsOf(schema: Record<string, unknown> | undefined): string[] {
  if (!schema) return [];
  if (schema.type === "boolean") return ["Yes", "No"];
  const list = schema.enum;
  if (!Array.isArray(list) || list.length < 2 || list.length > 6) return [];
  const words = list.map((v) => (typeof v === "string" ? oneLine(v, 120) : ""));
  return words.every(Boolean) && new Set(words).size === words.length ? words : [];
}
const questionLabel = (i: number) => `Question ${i + 1}`;

/** The `zetta:ask` card for an agent's questions (the chat's own card, see @zetta/render/ask). Agent text, cleaned and bounded. */
export function askFence(interrupts: readonly AguiInterrupt[], clean: (s: string) => string) {
  const shown = interrupts.slice(0, ASK_MAX);
  const questions = shown.map((i, n) => ({
    question: oneLine(clean(i.message || i.reason), 300) || "The agent needs your answer to go on.",
    ...(shown.length > 1 ? { header: questionLabel(n) } : {}),
    options: optionsOf(i.responseSchema),
    mode: "single",
  }));
  const body = JSON.stringify({ questions }).replaceAll("`", "\\u0060");
  return `\n\n\`\`\`zetta:ask\n${body}\n\`\`\`\n`;
}

/** The answer to one interrupt as its schema wants it when that is plain (yes/no, a number), else the person's words. */
function payloadOf(i: AguiInterrupt, text: string): unknown {
  const t = text.trim();
  const type = i.responseSchema?.type;
  if (type === "boolean") {
    if (/^(yes|y|true|sim|s)$/i.test(t)) return true;
    if (/^(no|n|false|n[aã]o)$/i.test(t)) return false;
  }
  if ((type === "number" || type === "integer") && t && Number.isFinite(Number(t)))
    return Number(t);
  return t;
}

/**
 * The resume entries for a waiting question: the person's message answers it. With several questions the card sends one line per
 * question (`Question 2: ...`, see `answerText`); a line that is missing gives that question the whole message.
 */
export function resumeFor(w: Pick<Waiting, "interrupts">, answer: string): ResumeEntry[] {
  const several = Math.min(w.interrupts.length, ASK_MAX) > 1;
  return w.interrupts.map((i, n) => {
    if (n >= ASK_MAX) return { interruptId: i.id, status: "cancelled" };
    const prefix = `${questionLabel(n)}: `;
    const line = several
      ? answer
          .split("\n")
          .find((l) => l.startsWith(prefix))
          ?.slice(prefix.length)
      : undefined;
    return { interruptId: i.id, status: "resolved", payload: payloadOf(i, line ?? answer) };
  });
}

/** When a question stops waiting: the runner's limit, or sooner when the agent said so. */
const untilOf = (interrupts: readonly AguiInterrupt[], now: number, waitMs: number) =>
  interrupts.reduce((until, i) => {
    const at = i.expiresAt ? Date.parse(i.expiresAt) : Number.NaN;
    return Number.isFinite(at) ? Math.min(until, at) : until;
  }, now + waitMs);

export function createAguiRunner(deps: AguiDeps) {
  const limits = { ...AGUI_RUN_LIMITS, ...deps.limits };
  const doFetch = deps.fetch ?? fetch;
  /** Questions waiting for an answer, in this server process only. Keyed by chat and bot. */
  const waiting = new Map<string, Waiting>();
  const waitKey = (turn: AguiTurn) =>
    turn.conversationId ? `${turn.conversationId}:${turn.bot.id}` : undefined;
  const keep = (key: string, w: Waiting) => {
    const now = Date.now();
    for (const [k, v] of waiting) if (v.until <= now) waiting.delete(k);
    // A bound on what the process holds: the oldest question goes first.
    while (waiting.size >= 1000) waiting.delete(waiting.keys().next().value!);
    waiting.set(key, w);
  };

  /** POSTs the run input, following 307/308 redirects only, each new address checked again. The header never goes to another origin. */
  async function post(target: AguiTarget, body: string, signal: AbortSignal) {
    let url = await checkAgentUrl(target.url, deps).catch(() => {
      throw new HarnessError("auth_required", ADDRESS_REFUSED);
    });
    const origin = new URL(url).origin;
    for (let hop = 0; ; hop++) {
      const sameOrigin = new URL(url).origin === origin;
      const res = await doFetch(url, {
        method: "POST",
        redirect: "manual",
        signal,
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          ...(target.authorization && sameOrigin ? { Authorization: target.authorization } : {}),
        },
        body,
      });
      if (res.status < 300 || res.status >= 400) return res;
      await res.body?.cancel().catch(() => undefined);
      const location = res.headers.get("location");
      if ((res.status !== 307 && res.status !== 308) || !location || hop >= limits.maxHops)
        throw new HarnessError(
          "failed",
          "The agent's address redirects in a way Zetta does not follow. Use its final address in Studio > Accounts.",
        );
      let next: string;
      try {
        next = new URL(location, url).href;
      } catch {
        throw new HarnessError("failed", "The agent sent an unusable redirect.");
      }
      url = await checkAgentUrl(next, deps).catch(() => {
        throw new HarnessError("auth_required", ADDRESS_REFUSED);
      });
    }
  }

  async function* stream(turn: AguiTurn): AsyncGenerator<string | CliProgress, void> {
    if (turn.signal?.aborted) throw new HarnessError("cancelled");
    const target = turn.bot.model
      ? await deps.agent(turn.bot.ownerUserId, turn.bot.model).catch(() => null)
      : null;
    if (!target)
      throw new HarnessError(
        "auth_required",
        "This bot's AG-UI agent is not registered any more. Choose another agent or engine in the bot's settings.",
      );
    const guard = new FenceGuard(headerSecrets(target.authorization));
    const bound = boundOf(turn.signal);
    const unwatched = () => Boolean(bound) && !bound!.watched?.();
    // Stop here, and a later run of a reply that is already paused: text only, no tools offered.
    const noSteps = Boolean(bound) && (bound!.mode === "final" || Boolean(bound!.paused));
    const tools = noSteps ? [] : offeredTools(`${turn.system}\n${turn.text}`);
    const offered = new Map(tools.map((t) => [t.name, t.name.slice(TOOL_PREFIX.length)]));
    // The first run of a reply may answer the question the agent asked in this chat; later runs (tool rounds) go on in their thread.
    const first = !(turn.signal && threads.has(turn.signal));
    const key = waitKey(turn);
    const held = first && key ? waiting.get(key) : undefined;
    if (held && key) waiting.delete(key);
    const resuming =
      held &&
      held.until > Date.now() &&
      held.agentId === target.id &&
      held.userId === turn.userId &&
      turn.answer !== undefined
        ? held
        : undefined;
    let thread: Thread;
    let messages: Message[];
    let resume: ResumeEntry[] | undefined;
    if (resuming) {
      // The answer goes in the resume entries, the protocol's way back into a paused run: no new user message.
      thread = { threadId: resuming.threadId, messages: resuming.messages, pending: [] };
      messages = resuming.messages;
      resume = resumeFor(resuming, turn.answer!);
    } else {
      const pics =
        first && turn.images?.length
          ? await imagePartsOf(turn.images, limits)
          : { parts: [], refused: 0 };
      const said = pics.refused
        ? { ...turn, text: `${turn.text}\n\n${REFUSED_IMAGES(pics.refused)}` }
        : turn;
      ({ thread, messages } = messagesFor(said, limits.maxInputBytes, pics.parts));
    }
    const system = [tools.length ? AGUI_TOOL_GUIDE : "", turn.system].filter(Boolean).join("\n\n");
    const input = {
      threadId: thread.threadId,
      runId: uuidv7(),
      state: {},
      messages: [
        ...(system ? [{ id: uuidv7(), role: "system", content: system }] : []),
        ...messages,
      ],
      tools,
      context: [],
      forwardedProps: {},
      ...(resume ? { resume } : {}),
    };

    const ctrl = new AbortController();
    let stop: "cancel" | "connect" | "idle" | "run" | "paused" | "text_cap" | undefined;
    const end = (why: NonNullable<typeof stop>) => {
      stop ??= why;
      ctrl.abort();
    };
    const onAbort = () => end("cancel");
    turn.signal?.addEventListener("abort", onAbort, { once: true });
    const timers: ReturnType<typeof setTimeout>[] = [];
    const later = (ms: number, fn: () => void) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      timers.push(t);
      return t;
    };
    later(limits.maxRunMs, () => end("run"));
    // A run nobody watches carries a bound: this engine's time counts like a CLI that prints plain text.
    const armTime = (ms: number) => {
      if (!bound || bound.maxMs <= 0) return;
      later(ms, () => {
        if (!unwatched()) return armTime(60_000);
        bound.paused ??= { reason: "time" };
        end("paused");
      });
    };
    armTime(bound?.maxMs ?? 0);
    const connectTimer = later(limits.connectMs, () => end("connect"));

    const fail = (): never => {
      if (stop === "cancel") throw new HarnessError("cancelled");
      if (stop === "connect")
        throw new HarnessError("timeout", "The agent did not answer in time. Try again.");
      if (stop === "idle")
        throw new HarnessError(
          "timeout",
          "The agent stopped sending anything and the run was ended. Try again.",
        );
      if (stop === "run")
        throw new HarnessError("timeout", "The agent's run took too long and was stopped.");
      throw new HarnessError(
        "failed",
        "Zetta could not reach the agent at its address. Try again.",
      );
    };

    let finished = false;
    let interrupts: AguiInterrupt[] | undefined;
    let reply = "";
    let textChars = 0;
    const usage: TokenUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    let measured = false;
    const roles = new Map<string, string>();
    const calls = new Map<string, { name: string; args: string; ours: boolean; done: boolean }>();
    let lastCall: string | undefined;
    const ours: string[] = [];
    // The agent's own tool results go to the check of what the bot sends (chat/send-check-sink.ts); `withResult`: calls whose result came.
    const sink = engineSink(turn.signal);
    const withResult = new Set<string>();
    try {
      let res: Response;
      try {
        res = await post(target, JSON.stringify(input), ctrl.signal);
      } catch (e) {
        if (e instanceof HarnessError) throw e;
        return fail();
      }
      clearTimeout(connectTimer);
      if (res.status === 401 || res.status === 403)
        throw new HarnessError(
          "auth_required",
          `The agent refused the request (HTTP ${res.status}). Check its authorization header in Studio > Accounts.`,
        );
      if (res.status === 429)
        throw new HarnessError(
          "quota",
          "The agent is limiting requests (HTTP 429). Try again later.",
          retryAfter(res.headers.get("retry-after")),
        );
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => undefined);
        throw new HarnessError("failed", `The agent answered HTTP ${res.status}. Try again.`);
      }
      if (!(res.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream")) {
        await res.body.cancel().catch(() => undefined);
        throw new HarnessError(
          "failed",
          "The agent did not answer with an event stream. Check that its address is an AG-UI endpoint.",
        );
      }
      const reader = res.body.getReader();
      const sse = new SseDecoder(limits.maxEventBytes);
      let bytes = 0;
      let lastByte = Date.now();
      let lastShown = Date.now();
      let pending: ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]> | undefined;
      const tick = Math.max(10, Math.min(limits.heartbeatMs, limits.idleMs));

      const usageOf = (list: Extract<AguiEvent, { type: "RUN_FINISHED" }>["usage"]) => {
        for (const u of list ?? []) {
          measured = true;
          const cached = (u.cachedInputTokens ?? 0) + (u.cacheWriteInputTokens ?? 0);
          usage.input += Math.max(0, (u.inputTokens ?? 0) - cached);
          usage.cacheRead += u.cachedInputTokens ?? 0;
          usage.cacheWrite += u.cacheWriteInputTokens ?? 0;
          usage.output += u.outputTokens ?? 0;
        }
      };
      const startCall = (id: string, name: string): CliProgress | undefined => {
        if (calls.has(id) || calls.size >= 256) return undefined;
        const kind = offered.get(name);
        calls.set(id, { name, args: "", ours: kind !== undefined, done: false });
        lastCall = id;
        return { activity: `Using ${kind ?? oneLine(guard.clean(name), 60)}` };
      };
      const addArgs = (id: string | undefined, delta: string) => {
        const c = id ? calls.get(id) : undefined;
        if (c && Buffer.byteLength(c.args) + Buffer.byteLength(delta) <= limits.maxToolArgsBytes)
          c.args += delta;
      };
      const endCall = (id: string) => {
        const c = calls.get(id);
        if (!c || c.done) return;
        c.done = true;
        if (c.ours) {
          if (ours.length < limits.maxToolCalls) ours.push(id);
          return;
        }
        // The agent's own tool: one step of the run, counted against the bound like a CLI's.
        if (!bound) return;
        bound.steps += 1;
        if (!bound.paused && bound.steps >= bound.maxSteps && unwatched()) {
          bound.paused = { reason: "steps" };
          end("paused");
        }
      };
      /** What one event adds to the turn: reply text, a progress line, or nothing. */
      const handle = (e: AguiEvent): (string | CliProgress)[] => {
        switch (e.type) {
          case "RUN_FINISHED":
            usageOf(e.usage);
            finished = true;
            if (e.outcome?.type === "interrupt") interrupts = e.outcome.interrupts;
            return [];
          case "RUN_ERROR": {
            usageOf(e.usage);
            const said = oneLine(guard.clean(e.message), 300);
            throw new HarnessError(
              QUOTA_PATTERN.test(`${e.code ?? ""} ${e.message}`) ? "quota" : "failed",
              `The agent reported an error${said ? `: ${said}` : "."}`,
            );
          }
          case "TEXT_MESSAGE_START":
            if (e.role) roles.set(e.messageId, e.role);
            return [];
          case "TEXT_MESSAGE_CONTENT":
          case "TEXT_MESSAGE_CHUNK": {
            if (e.type === "TEXT_MESSAGE_CHUNK" && e.messageId && e.role)
              roles.set(e.messageId, e.role);
            const role = e.messageId ? (roles.get(e.messageId) ?? "assistant") : "assistant";
            // Only the agent's own answer is the reply: text it marks as another role, or a sub-agent's, is not shown.
            if (role !== "assistant" || e.subagentRunId || !e.delta) return [];
            const room = limits.maxTextChars - textChars;
            const delta = e.delta.length > room ? e.delta.slice(0, room) : e.delta;
            textChars += delta.length;
            if (textChars >= limits.maxTextChars) end("text_cap");
            const out = guard.push(delta);
            reply += out;
            return out ? [out] : [];
          }
          case "TOOL_CALL_START": {
            const p = startCall(e.toolCallId, e.toolCallName);
            return p ? [p] : [];
          }
          case "TOOL_CALL_CHUNK": {
            const id = e.toolCallId ?? lastCall;
            const p = id && e.toolCallName ? startCall(id, e.toolCallName) : undefined;
            if (e.delta) addArgs(id, e.delta);
            return p ? [p] : [];
          }
          case "TOOL_CALL_ARGS":
            addArgs(e.toolCallId, e.delta);
            return [];
          case "TOOL_CALL_END":
            endCall(e.toolCallId);
            return [];
          case "TOOL_CALL_RESULT": {
            // A result for one of Zetta's tools is not the agent's to give: Zetta runs those and returns their results itself.
            const c = calls.get(e.toolCallId);
            if (c?.ours) return [];
            withResult.add(e.toolCallId);
            let input: unknown = c?.args;
            try {
              input = JSON.parse(c?.args ?? "");
            } catch {
              // Kept as text.
            }
            sink?.({ name: c?.name ?? "", input, content: e.content ?? "", failed: false });
            return [];
          }
          case "STEP_STARTED": {
            const label = oneLine(guard.clean(e.stepName), 80);
            return label ? [{ activity: label }] : [];
          }
          case "REASONING_START":
            return [{ activity: "Thinking" }];
          default:
            return [];
        }
      };

      while (!finished && !stop) {
        pending ??= reader.read();
        let tickTimer: ReturnType<typeof setTimeout> | undefined;
        const step = await Promise.race([
          pending.then(
            (r) => ({ kind: "read" as const, r }),
            () => ({ kind: "gone" as const }),
          ),
          new Promise<{ kind: "tick" }>((r) => {
            tickTimer = setTimeout(() => r({ kind: "tick" }), tick);
          }),
        ]);
        clearTimeout(tickTimer);
        if (step.kind === "tick") {
          const now = Date.now();
          if (now - lastByte >= limits.idleMs) end("idle");
          else if (now - lastShown >= limits.heartbeatMs) {
            lastShown = now;
            yield { activity: "Still working" };
          }
          continue;
        }
        pending = undefined;
        if (step.kind === "gone") break;
        const chunk = step.r.done ? undefined : step.r.value;
        lastByte = Date.now();
        if (chunk) {
          bytes += chunk.byteLength;
          if (bytes > limits.maxStreamBytes)
            throw new HarnessError("failed", "The agent sent more than Zetta reads for one run.");
        }
        let datas: string[];
        try {
          datas = chunk ? sse.push(chunk) : sse.end();
        } catch (e) {
          if (e instanceof SseOversizedError)
            throw new HarnessError(
              "failed",
              "The agent sent an event larger than Zetta accepts, so the run was stopped.",
            );
          throw e;
        }
        for (const data of datas) {
          const parsed = parseEvent(data, limits.maxEventBytes);
          if (!parsed.ok) {
            if (parsed.reason === "oversized")
              throw new HarnessError(
                "failed",
                "The agent sent an event larger than Zetta accepts, so the run was stopped.",
              );
            continue; // unknown or malformed: dropped
          }
          for (const item of handle(parsed.event)) {
            if (typeof item !== "string") lastShown = Date.now();
            yield item;
          }
          if (finished || stop) break;
        }
        if (!chunk) break;
      }
      reader.cancel().catch(() => undefined);
      // Ended on purpose (a limit nobody watches, or the text cap): what it wrote stands. Otherwise it must have finished.
      if (!finished && stop !== "paused" && stop !== "text_cap") {
        if (stop) fail();
        throw new HarnessError(
          "failed",
          "The agent's stream ended before its run finished. Try again.",
        );
      }
      // An own tool of the agent with no result shown: what it read is not all known, and the check lets this turn pass.
      const unseen = [...calls].find(([id, c]) => !c.ours && !withResult.has(id));
      if (unseen)
        sink?.({
          name: unseen[1].name,
          input: undefined,
          content: undefined,
          failed: false,
          seen: "none",
        });
      const tail = guard.end();
      if (tail) {
        reply += tail;
        yield tail;
      }
      // Zetta's tools the agent called: each becomes the block the tool loop runs, in the order the calls ended. A run that stopped to
      // ask runs none: it goes on only once the person answers.
      const called =
        noSteps || stop === "paused" || interrupts
          ? []
          : ours.map((id) => ({ id, ...calls.get(id)! }));
      for (const c of called) yield fenceFor(offered.get(c.name)!, guard.clean(c.args));
      // The agent stopped to ask: its questions become the chat's question card. Where nobody can answer (no chat, a paused run),
      // they are shown and the run ends there.
      const askAt = interrupts && !noSteps ? key : undefined;
      if (interrupts) {
        const card = askFence(interrupts, (t) => guard.clean(t));
        if (askAt) yield card;
        else
          yield `\n\n${interrupts
            .slice(0, ASK_MAX)
            .map((i) => `> ${oneLine(guard.clean(i.message || i.reason), 300)}`)
            .join(
              "\n",
            )}\n\nThe agent stopped to ask this, but it cannot be answered here, so its run ended.`;
      }
      if (turn.signal) {
        thread.messages = [
          ...messages,
          {
            id: uuidv7(),
            role: "assistant",
            ...(reply ? { content: clip(reply, 100_000) } : {}),
            ...(called.length
              ? {
                  toolCalls: called.map((c) => ({
                    id: c.id,
                    type: "function" as const,
                    function: { name: c.name, arguments: clip(c.args, limits.maxToolArgsBytes) },
                  })),
                }
              : {}),
          },
        ];
        thread.pending = called.map((c) => ({ id: c.id, name: c.name }));
        threads.set(turn.signal, thread);
      }
      if (interrupts && askAt)
        keep(askAt, {
          threadId: thread.threadId,
          messages: [
            ...messages,
            {
              id: uuidv7(),
              role: "assistant",
              ...(reply ? { content: clip(reply, 100_000) } : {}),
            },
          ],
          interrupts,
          agentId: target.id,
          userId: turn.userId,
          until: untilOf(interrupts, Date.now(), limits.interruptWaitMs),
        });
    } catch (e) {
      if (e instanceof HarnessError) throw e;
      return fail();
    } finally {
      for (const t of timers) clearTimeout(t);
      turn.signal?.removeEventListener("abort", onAbort);
      ctrl.abort();
      if (measured) turn.onUsage?.(usage);
    }
  }

  /** The same run, collected: for the pipeline's non-streaming path (the tool loop's rounds). */
  async function run(
    turn: AguiTurn & { onActivity?: ((label: string) => void) | undefined },
  ): Promise<string> {
    let out = "";
    for await (const item of stream(turn)) {
      if (typeof item === "string") out += item;
      else turn.onActivity?.(item.activity);
    }
    return out;
  }
  return { stream, run };
}
export type AguiRunner = ReturnType<typeof createAguiRunner>;
