// Reads the conversations file of a chat history export from another assistant. Pure: bytes and JSON in, plain objects out.
// Two shapes are known, told apart by the data of each conversation and never by a file name:
// - `tree`: a `mapping` of message nodes linked by `parent`, with `current_node` naming the last message of the branch the person kept;
// - `flat`: a `chat_messages` list already in order.
import { createHash } from "node:crypto";

export const HISTORY_IMPORT_ERRORS = {
  EMPTY_FILE: [400, "This file is empty."],
  TOO_LARGE: [413, "This file is too big to import."],
  UNREADABLE_ARCHIVE: [400, "This archive could not be opened. It may be damaged or protected."],
  NO_CONVERSATIONS_FILE: [400, "This archive has no conversations file."],
  NOT_JSON: [400, "The conversations file is not valid JSON."],
  UNKNOWN_FORMAT: [400, "This file is not a chat history export this server can read."],
} as const satisfies Record<string, readonly [number, string]>;
export type HistoryImportErrorCode = keyof typeof HISTORY_IMPORT_ERRORS;

export class HistoryImportError extends Error {
  constructor(readonly code: HistoryImportErrorCode) {
    super(HISTORY_IMPORT_ERRORS[code][1]);
  }
}

export const HISTORY_SHAPES = ["tree", "flat"] as const;
export type HistoryShape = (typeof HISTORY_SHAPES)[number];

export type ParseLimits = {
  /** A longer message is left out (the `message.content` column holds 65,536 characters). */
  messageChars: number;
  /** Messages after this many in one conversation are left out. */
  messagesPerConversation: number;
};

export type ParsedMessage = { role: "user" | "assistant"; text: string; at: Date | null };
export type ParsedConversation = {
  shape: HistoryShape;
  /** Stable for the same source conversation in every export of it: what a second import is matched on. */
  key: string;
  title: string;
  createdAt: Date | null;
  updatedAt: Date | null;
  messages: ParsedMessage[];
  skipped: { tooLong: number; overLimit: number };
};
export type ParsedExport = {
  conversations: ParsedConversation[];
  /** Entries of the file that are not a conversation of a known shape. */
  invalid: number;
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");
/** Postgres text holds no NUL character. */
// oxlint-disable-next-line no-control-regex
const clean = (text: string) => text.replace(/\u0000/g, "");

export const TITLE_MAX = 120;
const FIRST_YEAR = Date.UTC(1990, 0, 1);

/** A date of the export: seconds since 1970 (`tree`) or an ISO string (`flat`). Anything else, or a date that cannot be real, is no date. */
export function toDate(v: unknown, now = Date.now()): Date | null {
  const ms = typeof v === "number" ? v * 1000 : typeof v === "string" && v ? Date.parse(v) : NaN;
  // A day of slack for a clock that runs ahead.
  return Number.isFinite(ms) && ms >= FIRST_YEAR && ms <= now + 86_400_000 ? new Date(ms) : null;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 40);

/** The source's own id when it has one; otherwise what identifies the conversation: its title, its date and how it starts. */
function keyOf(id: string, title: string, created: unknown, messages: ParsedMessage[]) {
  return id
    ? hash(`id:${id}`)
    : hash(`content:${title}\n${String(created ?? "")}\n${messages[0]?.text ?? ""}`);
}

function titleOf(raw: unknown, messages: ParsedMessage[]) {
  const line = (text: string) => clean(text).replace(/\s+/g, " ").trim();
  const title = line(str(raw)) || line(messages.find((m) => m.role === "user")?.text ?? "");
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title || "Imported chat";
}

/** Applies the limits to the messages of one conversation, in order. */
function bounded(all: ParsedMessage[], limits: ParseLimits) {
  const skipped = { tooLong: 0, overLimit: 0 };
  const messages: ParsedMessage[] = [];
  for (const m of all) {
    if (m.text.length > limits.messageChars) skipped.tooLong++;
    else if (messages.length >= limits.messagesPerConversation) skipped.overLimit++;
    else messages.push(m);
  }
  return { messages, skipped };
}

/** The text of a `tree` message: its string parts. Pictures, files and tool payloads (objects) are left out. */
function treeText(message: Json) {
  const content = isObject(message.content) ? message.content : {};
  const parts = Array.isArray(content.parts) ? content.parts : [];
  return clean(parts.filter((p): p is string => typeof p === "string").join("\n")).trim();
}

/**
 * The messages of the branch the person kept: from `current_node` up through each `parent` to the root, then reversed. An edited
 * question or a regenerated answer leaves other branches in the tree; they are not imported. Without a usable `current_node`, the
 * branch is the last child at every step from the root.
 */
function treeBranch(mapping: Json, current: unknown): Json[] {
  const node = (id: unknown) => {
    const found = typeof id === "string" ? mapping[id] : null;
    return isObject(found) ? found : null;
  };
  const seen = new Set<Json>();
  const path: Json[] = [];
  let at = node(current);
  if (at) {
    // `seen` stops a file whose parents form a loop.
    for (; at && !seen.has(at); at = node(at.parent)) {
      seen.add(at);
      path.push(at);
    }
    return path.reverse();
  }
  at = Object.values(mapping).find((n): n is Json => isObject(n) && !node(n.parent)) ?? null;
  for (; at && !seen.has(at); at = node(Array.isArray(at.children) ? at.children.at(-1) : null)) {
    seen.add(at);
    path.push(at);
  }
  return path;
}

export function parseTree(raw: Json, limits: ParseLimits, now = Date.now()): ParsedConversation {
  const mapping = isObject(raw.mapping) ? raw.mapping : {};
  const all: ParsedMessage[] = [];
  for (const node of treeBranch(mapping, raw.current_node)) {
    const message = isObject(node.message) ? node.message : null;
    if (!message) continue;
    const role = isObject(message.author) ? message.author.role : undefined;
    // System and tool messages are not part of what the person and the assistant said.
    if (role !== "user" && role !== "assistant") continue;
    // An assistant message addressed to a tool is a tool call, not an answer.
    if (typeof message.recipient === "string" && message.recipient !== "all") continue;
    const text = treeText(message);
    if (text) all.push({ role, text, at: toDate(message.create_time, now) });
  }
  const { messages, skipped } = bounded(all, limits);
  const title = titleOf(raw.title, messages);
  return {
    shape: "tree",
    key: keyOf(str(raw.conversation_id) || str(raw.id), title, raw.create_time, messages),
    title,
    createdAt: toDate(raw.create_time, now),
    updatedAt: toDate(raw.update_time, now),
    messages,
    skipped,
  };
}

/** The text of a `flat` message: `text`, or its text blocks when `text` is empty. */
function flatText(message: Json) {
  const blocks = Array.isArray(message.content) ? message.content : [];
  const fromBlocks = () =>
    blocks
      .filter((b): b is Json => isObject(b) && b.type === "text")
      .map((b) => str(b.text))
      .join("\n");
  return clean(str(message.text) || fromBlocks()).trim();
}

export function parseFlat(raw: Json, limits: ParseLimits, now = Date.now()): ParsedConversation {
  const list = Array.isArray(raw.chat_messages) ? raw.chat_messages : [];
  const all: ParsedMessage[] = [];
  for (const message of list) {
    if (!isObject(message)) continue;
    const role =
      message.sender === "human" ? "user" : message.sender === "assistant" ? "assistant" : null;
    if (!role) continue;
    const text = flatText(message);
    if (text) all.push({ role, text, at: toDate(message.created_at, now) });
  }
  const { messages, skipped } = bounded(all, limits);
  const title = titleOf(raw.name, messages);
  return {
    shape: "flat",
    key: keyOf(str(raw.uuid), title, raw.created_at, messages),
    title,
    createdAt: toDate(raw.created_at, now),
    updatedAt: toDate(raw.updated_at, now),
    messages,
    skipped,
  };
}

/** Which shape one conversation has, read from its own fields. */
export function shapeOf(raw: unknown): HistoryShape | null {
  if (!isObject(raw)) return null;
  if (isObject(raw.mapping)) return "tree";
  if (Array.isArray(raw.chat_messages)) return "flat";
  return null;
}

/**
 * Every conversation of a parsed conversations file. The file must be a list holding at least one conversation of a known shape;
 * entries that are something else are counted in `invalid` and left out.
 */
export function parseExport(value: unknown, limits: ParseLimits, now = Date.now()): ParsedExport {
  if (!Array.isArray(value)) throw new HistoryImportError("UNKNOWN_FORMAT");
  const conversations: ParsedConversation[] = [];
  let invalid = 0;
  for (const raw of value) {
    const shape = shapeOf(raw);
    if (shape === "tree") conversations.push(parseTree(raw as Json, limits, now));
    else if (shape === "flat") conversations.push(parseFlat(raw as Json, limits, now));
    else invalid++;
  }
  if (value.length > 0 && conversations.length === 0)
    throw new HistoryImportError("UNKNOWN_FORMAT");
  return { conversations, invalid };
}

/** The text of a conversations file, parsed. */
export function parseExportText(text: string, limits: ParseLimits, now = Date.now()): ParsedExport {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HistoryImportError("NOT_JSON");
  }
  return parseExport(value, limits, now);
}

/**
 * Text from the export shown as it was written, never as one of this server's own blocks: a fenced `zetta:` block in a stored message
 * is drawn as a card (a question, a form), and a file from outside must not be able to draw one.
 */
export const neutralize = (text: string) =>
  text.replaceAll("```zetta:", "```text zetta:").replaceAll("~~~zetta:", "~~~text zetta:");
