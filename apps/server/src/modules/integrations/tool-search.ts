/**
 * Tool search: a source (one plugin, or one MCP server) with more tools than the setting `toolSearchThreshold` is not listed to a bot
 * tool by tool. The bot gets one line that names the search instead, looks a tool up with a few words, and then calls the tool it found
 * by its real name through the same block as always (`zetta:plugin` or `zetta:mcp`).
 *
 * Nothing here opens a new call path. The search is a reserved tool name answered inside the two existing `callTool` functions, after
 * their binding checks, and it only ever returns tools the bot's binding allows. A tool found by search is called like any other, so the
 * permission to the source, the allow list, the audit row, the approval card and the limits of a direct call all apply unchanged.
 */
import { getPlugin } from "./plugins/registry";
import { untrustedList } from "./plugins/untrusted";
import { toolAllowed, type ToolAccess } from "./tool-access";

/** The reserved tool name. A source that has a real tool with this name keeps its own: the real tool runs and the search is off for it. */
export const TOOL_SEARCH = "search_tools";
/** Tools in one answer. With the cuts below, five always fit the 8000 character tool result. */
export const TOOL_SEARCH_PAGE = 5;
const DESCRIPTION_MAX = 240,
  SCHEMA_MAX = 900,
  QUERY_MAX = 200;
/** A source can be searched through `zetta:mcp` only when the block accepts its name (see `schemas.mcp` in chat/tools.ts). */
const BLOCK_NAME = /^[a-z0-9_-]{1,32}$/;

export type SearchableTool = {
  name: string;
  description?: string | undefined;
  inputSchema?: unknown;
};

/** Whether a source with this many tools for the bot is searched instead of listed. */
export const overThreshold = (count: number, threshold: number) => count > threshold;
/** How many of a source's tools the bot's binding allows. */
export const allowedCount = (access: ToolAccess, tools: readonly { name: string }[]) =>
  tools.filter((t) => toolAllowed(access, t.name)).length;
/** Whether the bot can reach this server through the `zetta:mcp` block, which is where its search lives. */
export const searchableServer = (name: string) => BLOCK_NAME.test(name);
/** Whether a call with this tool name is the search: the reserved name, unless the source has a real tool called that. */
export const isToolSearch = (tool: string, real: readonly { name: string }[]) =>
  tool === TOOL_SEARCH && !real.some((t) => t.name === TOOL_SEARCH);
/**
 * A plugin tool's declared effect, for the checks that ask "is this a read?". The search only reads the list of tools, so it is a read
 * for a plugin that has no real tool of that name.
 */
export const pluginToolEffect = (plugin: string, tool: string) => {
  const real = getPlugin(plugin)?.tools?.find((t) => t.name === tool);
  return real ? real.effect : tool === TOOL_SEARCH ? ("read" as const) : undefined;
};

/** What the prompt says in place of a long tool list. `block` is the fenced block the source is called with. */
export function searchPrompt(block: "plugin" | "mcp", id: string, count: number) {
  const key = block === "plugin" ? "plugin" : "server";
  return `${count} tools, too many to list here. Find the one you need first with the tool ${TOOL_SEARCH}: {"${key}":"${id}","tool":"${TOOL_SEARCH}","args":{"query":"a few words","page":1}} returns the best matches with their names, descriptions and input schemas, ${TOOL_SEARCH_PAGE} a page. Then call the tool you found by its name.`;
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "");
/** Lower case words of a name or a sentence: accents dropped, `createIssue`, `create_issue` and `create-issue` all give create + issue. */
export const words = (text: string) =>
  fold(text)
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
/** Words that say nothing about which tool is meant. Dropped from a query only when other words remain. */
const FILLER = new Set(
  "a an the to of for in on and or my me all with o os as um uma de do da dos das para em no na e com meu minha el la los las un una del y con mi".split(
    " ",
  ),
);
/** How well one word of a tool matches one word of the query: the same word, one the start of the other (issue, issues), or contained. */
const near = (word: string, asked: string) =>
  word === asked
    ? 3
    : word.length >= 3 && asked.length >= 3 && (word.startsWith(asked) || asked.startsWith(word))
      ? 2
      : asked.length >= 3 && word.includes(asked)
        ? 1
        : 0;
const best = (list: string[], asked: string) =>
  list.reduce((m, w) => Math.max(m, near(w, asked)), 0);

/**
 * The tools that match a query, best first. A word found in the name counts four times a word found in the description, every query
 * word that is found adds to the score, and a name made of exactly the query's words comes first. Ties keep the order of the name. An
 * empty query gives every tool by name, so a bot can also browse.
 */
export function rankTools<T extends SearchableTool>(tools: readonly T[], query: string): T[] {
  const byName = (a: T, b: T) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const every = words(query);
  const meaningful = every.filter((w) => !FILLER.has(w));
  const asked = meaningful.length ? meaningful : every;
  if (!asked.length) return [...tools].sort(byName);
  return tools
    .map((tool) => {
      const name = words(tool.name),
        description = words(tool.description ?? "");
      let score = 0;
      for (const w of asked) {
        const inName = best(name, w),
          inDescription = best(description, w);
        if (inName || inDescription) score += 5 + inName * 4 + inDescription;
      }
      if (score && name.join(" ") === asked.join(" ")) score += 50;
      return { tool, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || byName(a.tool, b.tool))
    .map((x) => x.tool);
}

/** The input schema as the bot gets it. One past the budget is cut to its property names and types, so five tools always fit one answer. */
function shownSchema(schema: unknown): { inputSchema: unknown; schemaCut?: string } {
  const full = schema ?? { type: "object", properties: {} };
  if (JSON.stringify(full).length <= SCHEMA_MAX) return { inputSchema: full };
  const s = full as { properties?: Record<string, { type?: unknown }>; required?: unknown };
  const required = Array.isArray(s.required) ? s.required.map(String) : [];
  const properties: Record<string, string> = {};
  const short = () => ({ type: "object", properties, ...(required.length ? { required } : {}) });
  for (const [key, value] of Object.entries(s.properties ?? {})) {
    properties[key] = typeof value?.type === "string" ? value.type : "any";
    if (JSON.stringify(short()).length > SCHEMA_MAX) {
      delete properties[key];
      break;
    }
  }
  if (JSON.stringify(short()).length > SCHEMA_MAX) required.length = 0;
  return {
    inputSchema: short(),
    schemaCut: "The full schema is too long to show: property names and types only.",
  };
}

/**
 * One page of a search, as the text of a tool result. `tools` must already be only the tools the bot may call: this function ranks and
 * formats, it decides nothing about access. `origin` "outside" frames the answer as untrusted data, because the names and descriptions
 * were written by a third-party server; a plugin that ships with Zetta ("own") describes its tools in Zetta's own words.
 */
export function searchTools(
  tools: readonly SearchableTool[],
  args: Record<string, unknown>,
  o: { source: string; origin: "own" | "outside"; block: "plugin" | "mcp"; id: string },
): string {
  const query = typeof args.query === "string" ? args.query.trim().slice(0, QUERY_MAX) : "";
  const asked = Number(args.page);
  const ranked = rankTools(tools, query);
  const pages = Math.max(1, Math.ceil(ranked.length / TOOL_SEARCH_PAGE));
  const page = Number.isFinite(asked) ? Math.min(pages, Math.max(1, Math.trunc(asked))) : 1;
  const items = ranked.slice((page - 1) * TOOL_SEARCH_PAGE, page * TOOL_SEARCH_PAGE).map((t) => ({
    name: t.name,
    description: (t.description ?? "").slice(0, DESCRIPTION_MAX),
    ...shownSchema(t.inputSchema),
  }));
  const key = o.block === "plugin" ? "plugin" : "server";
  const extra = {
    query,
    total: ranked.length,
    page,
    pages,
    ...(ranked.length
      ? {
          next:
            page < pages
              ? `More matches: repeat the search with "page":${page + 1}.`
              : "This is the last page.",
          call: `Call one by its name: zetta:${o.block} {"${key}":"${o.id}","tool":"<name>","args":{...}}.`,
        }
      : {
          hint: tools.length
            ? `Nothing matched. Try other words, or an empty query to browse all ${tools.length} tools.`
            : "This bot is allowed no tool of this source.",
        }),
  };
  return o.origin === "outside"
    ? untrustedList(o.source, "tools", items, extra)
    : JSON.stringify({ ...extra, tools: items });
}
