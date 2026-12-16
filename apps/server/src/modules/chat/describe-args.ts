/** Plain text for the arguments of a call a card holds, so the person sees what Approve sends before clicking. */
import { SEND_FIELDS, type SendField } from "@zetta/core/action-kinds";

/** Keys whose value is a credential: the card shows that the argument exists but not what it holds. */
export const HIDDEN_KEY = /token|secret|password|passphrase|api[_-]?key|authorization|cookie/i;
export const HIDDEN = "[hidden]";
export const VALUE_LIMIT = 300;
export const TOTAL_LIMIT = 1500;
/** Text added to a bot's standing instructions: shown up to this long, then a note of how much is left out (the stored change keeps it all). */
export const APPEND_PROMPT_SHOWN = 4000;

/** The text cut to `limit` characters with a visible note of how much is left out. */
export const cutText = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}… ${text.length - limit} more characters` : text;

const compact = (value: unknown) => {
  try {
    return (
      JSON.stringify(value, (key, v: unknown) => (key && HIDDEN_KEY.test(key) ? HIDDEN : v)) ??
      String(value)
    );
  } catch {
    return "[unreadable]";
  }
};

const showValue = (key: string, value: unknown) => {
  if (HIDDEN_KEY.test(key)) return HIDDEN;
  const text =
    typeof value === "string"
      ? value
      : typeof value === "object" && value !== null
        ? compact(value)
        : String(value);
  // A value with several lines keeps them, indented under its key so the next key still starts a line.
  return cutText(text, VALUE_LIMIT).replaceAll("\n", "\n  ");
};

/** One `key: value` line per argument. Empty when there is nothing to show. */
export function describeArgs(args: unknown): string {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return "";
  const lines = Object.entries(args)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${cutText(key, 60)}: ${showValue(key, value)}`);
  return cutText(lines.join("\n"), TOTAL_LIMIT);
}

/** The text of a message a card sends: shown up to this long, then a note of how much is left out. */
const SEND_TEXT_SHOWN = 4000;
/** A recipient as text: an address, a list of them, or `{ email, name }` objects as the mail tools take them. */
const recipients = (value: unknown): string => {
  const one = (v: unknown): string => {
    if (typeof v === "string" || typeof v === "number") return String(v);
    if (typeof v !== "object" || v === null) return "";
    const o = v as Record<string, unknown>;
    const address = [o.email, o.address, o.id].find((x) => typeof x === "string") as
      | string
      | undefined;
    const name = typeof o.name === "string" ? o.name : undefined;
    return name && address ? `${name} <${address}>` : (address ?? name ?? compact(v));
  };
  return (Array.isArray(value) ? value : [value]).map(one).filter(Boolean).join(", ");
};

/**
 * A send as the person reads it before approving: who gets it, the subject and the text, taken from the argument names a send usually
 * has (`SEND_FIELDS` in `@zetta/core/action-kinds`), then every other argument as `describeArgs` shows it, so nothing Approve sends is
 * left off the card. Rows are named `send_to`, `send_cc`, `send_bcc`, `send_subject`, `send_text` and `send_more`. Empty when the
 * arguments name no recipient and no text: the caller then shows them as it always did.
 */
export function describeSend(args: unknown): { field: string; to: string }[] {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return [];
  const a = args as Record<string, unknown>;
  const used = new Set<string>();
  const rows: { field: string; to: string }[] = [];
  for (const field of Object.keys(SEND_FIELDS) as SendField[]) {
    // A credential is never shown, whatever its name also looks like.
    const key = SEND_FIELDS[field].find(
      (k) => a[k] !== undefined && a[k] !== null && a[k] !== "" && !HIDDEN_KEY.test(k),
    );
    if (key === undefined) continue;
    used.add(key);
    const value = a[key];
    const shown =
      field === "text"
        ? cutText(typeof value === "string" ? value : compact(value), SEND_TEXT_SHOWN)
        : field === "subject"
          ? textOf(value, VALUE_LIMIT)
          : cutText(recipients(value), VALUE_LIMIT);
    if (shown) rows.push({ field: `send_${field}`, to: shown });
  }
  if (!rows.some((r) => r.field === "send_to" || r.field === "send_text")) return [];
  const rest = describeArgs(Object.fromEntries(Object.entries(a).filter(([k]) => !used.has(k))));
  return rest ? [...rows, { field: "send_more", to: rest }] : rows;
}

/** Long text a card writes (a memory item's content, an app's code): shown up to this long, then a note of how much is left out. */
export const LONG_TEXT_SHOWN = 4000;
/** The most the steps of a workflow take on a card; the steps that do not fit end in a note of how many are left out. */
export const GRAPH_SHOWN = 6000;
/** A workflow with more steps than this is refused instead of shown in part: nobody could read it on a card. */
export const GRAPH_REVIEW_MAX_NODES = 60;
/** An app change that touches more files than this is refused for the same reason. */
export const APP_FILES_REVIEW_MAX = 200;
/** What a tool step of a workflow sends: the arguments, shown up to this long. */
const NODE_ARGS_SHOWN = 1000;

/** A value as card text: a list of words on one line, an object as compact JSON, cut at `limit` with a note. */
const textOf = (value: unknown, limit: number) => {
  if (typeof value === "string") return cutText(value, limit);
  if (Array.isArray(value) && value.every((v) => typeof v === "string"))
    return cutText(value.join(", "), limit);
  return cutText(
    typeof value === "object" && value !== null ? compact(value) : String(value),
    limit,
  );
};

/** Memory fields in the order a card lists them; the long ones are cut at `LONG_TEXT_SHOWN`, the rest at `VALUE_LIMIT`. */
const MEMORY_FIELDS = [
  "title",
  "type",
  "tags",
  "howto",
  "content",
  "match",
  "to",
  "relation",
  "teams",
  "project",
  "score",
  "version",
  "sources",
  "reason",
];
const MEMORY_LONG = new Set(["content", "howto", "match", "sources", "reason"]);

/** One row per field a memory action writes: the item, the action, then every argument. Nothing is cut without a note. */
export function describeMemoryAction(
  args: Record<string, unknown>,
): { field: string; to: string }[] {
  const known = new Set(["action", "slug", ...MEMORY_FIELDS]);
  const rest = Object.keys(args).filter((k) => !known.has(k));
  return [
    { field: "memory", to: cutText(String(args.slug ?? args.title ?? "memory"), VALUE_LIMIT) },
    { field: "action", to: cutText(String(args.action ?? ""), VALUE_LIMIT) },
    ...[...MEMORY_FIELDS, ...rest]
      .filter((k) => args[k] !== undefined && args[k] !== null && args[k] !== "")
      .map((k) => ({
        field: k,
        to: textOf(args[k], MEMORY_LONG.has(k) ? LONG_TEXT_SHOWN : VALUE_LIMIT),
      })),
  ];
}

/** Keys of a workflow step that point at another step: they are listed as connections, not as fields. */
const EDGE_KEYS = new Set(["next", "then", "else", "choices", "body"]);
const nodeFields = (node: Record<string, unknown>) =>
  Object.entries(node)
    .filter(([k, v]) => k !== "type" && !EDGE_KEYS.has(k) && v !== undefined)
    .map(
      ([k, v]) =>
        `  ${k}: ${textOf(v, k === "args" ? NODE_ARGS_SHOWN : VALUE_LIMIT).replaceAll("\n", "\n    ")}`,
    );
const nodeEdges = (id: string, node: Record<string, unknown>) => {
  const edge = (to: unknown, when?: string) =>
    to === undefined ? [] : [`  ${id} -> ${cutText(String(to), 60)}${when ? ` (${when})` : ""}`];
  const choices =
    typeof node.choices === "object" && node.choices !== null
      ? Object.entries(node.choices).flatMap(([choice, to]) =>
          edge(to, `when ${cutText(JSON.stringify(choice), VALUE_LIMIT)}`),
        )
      : [];
  const test =
    typeof node.contains === "string" ? cutText(JSON.stringify(node.contains), VALUE_LIMIT) : "";
  return [
    ...edge(node.then, `when it contains ${test}`),
    ...edge(node.else, "otherwise"),
    ...choices,
    ...edge(node.body, "for each item"),
    ...edge(node.next, node.body === undefined ? undefined : "after the loop"),
  ];
};

/**
 * Every step of a workflow graph and every connection, as text for a card: one block per step (its fields, then `from -> to (when …)`
 * lines). The steps that do not fit in `GRAPH_SHOWN` end in a note of how many are left out; a graph above `GRAPH_REVIEW_MAX_NODES`
 * is refused (`tooLarge` is its step count) so no card holds a graph nobody could read.
 */
export function describeGraph(graph: unknown): { text: string } | { tooLarge: number } {
  const g = typeof graph === "object" && graph !== null ? (graph as Record<string, unknown>) : {};
  const nodes =
    typeof g.nodes === "object" && g.nodes !== null && !Array.isArray(g.nodes)
      ? Object.entries(g.nodes as Record<string, unknown>)
      : [];
  if (nodes.length > GRAPH_REVIEW_MAX_NODES) return { tooLarge: nodes.length };
  const blocks = nodes.map(([id, n]) => {
    const node = typeof n === "object" && n !== null ? (n as Record<string, unknown>) : undefined;
    if (!node) return `${cutText(id, 60)}: ${textOf(n, VALUE_LIMIT)}`;
    return [
      `${cutText(id, 60)}: ${textOf(node.type, 60)}`,
      ...nodeFields(node),
      ...nodeEdges(id, node),
    ].join("\n");
  });
  const shown: string[] = [];
  let size = 0;
  for (const block of blocks) {
    if (shown.length && size + block.length + 1 > GRAPH_SHOWN) break;
    shown.push(block);
    size += block.length + 1;
  }
  const left = blocks.length - shown.length;
  const start = typeof g.start === "string" ? [`start: ${cutText(g.start, 60)}`] : [];
  return { text: [...start, ...shown, ...(left ? [`… ${left} more steps`] : [])].join("\n") };
}

/** The file names of an app change, one per line; a change of more than `APP_FILES_REVIEW_MAX` files is refused (`tooMany` is its count). */
export function describeFileList(paths: readonly string[]): { text: string } | { tooMany: number } {
  if (paths.length > APP_FILES_REVIEW_MAX) return { tooMany: paths.length };
  return { text: paths.join("\n") };
}

/**
 * The code an app change writes outside its page (`ui/`): each file by name with its text cut at `LONG_TEXT_SHOWN` and a note of how
 * much is left out. `content` is undefined for a file this call does not carry; the card says so instead of leaving it out.
 */
export function describeAppCode(
  files: readonly { path: string; content: string | undefined; removed?: boolean }[],
): string {
  return files
    .filter((f) => !f.path.startsWith("ui/"))
    .map((f) =>
      f.removed
        ? `--- ${f.path} (removed)`
        : f.content === undefined
          ? `--- ${f.path} (kept as stored; this call does not carry its text)`
          : `--- ${f.path}\n${cutText(f.content, LONG_TEXT_SHOWN)}`,
    )
    .join("\n");
}

/**
 * The rows of a create card (bot, routine, workflow): one per argument, with the argument names the web labels use. A text longer
 * than `LONG_TEXT_SHOWN` ends with a note of how much is left out, and so does a list or object whose JSON is that long; the stored
 * proposal keeps the whole value. A value that fits is passed as is.
 */
export function createCardRows(args: Record<string, unknown>, skip: readonly string[] = []) {
  return Object.entries(args)
    .filter(([key]) => !skip.includes(key))
    .map(([field, value]) => {
      if (typeof value === "string")
        return { field, from: null, to: cutText(value, LONG_TEXT_SHOWN) };
      if (typeof value === "object" && value !== null) {
        const text = compact(value);
        if (text.length > LONG_TEXT_SHOWN)
          return { field, from: null, to: cutText(text, LONG_TEXT_SHOWN) };
      }
      return { field, from: null, to: value };
    });
}
