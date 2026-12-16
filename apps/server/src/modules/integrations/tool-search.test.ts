import { describe, expect, test } from "bun:test";
import { createTestSettings } from "../settings/testing";
import { PluginPause, registerPlugin, type PluginTool } from "./plugins/registry";
import { actor, world } from "./plugins/test-world";
import {
  pluginToolEffect,
  rankTools,
  searchTools,
  TOOL_SEARCH,
  TOOL_SEARCH_PAGE,
} from "./tool-search";

/** A plugin with `n` tools: `thing_0_get` ... plus three with names a search can aim at. One of them stops for the person's approval. */
const called: string[] = [];
const tool = (name: string, description: string, extra: Partial<PluginTool> = {}): PluginTool => ({
  name,
  description,
  effect: "read",
  inputSchema: {
    type: "object",
    properties: { id: { type: "string", description: `The id for ${name}` } },
    required: ["id"],
  },
  async handler(_ctx, args) {
    called.push(`${name}:${String(args.id)}`);
    return `ran ${name}`;
  },
  ...extra,
});
const many = (n: number) => [
  ...Array.from({ length: n - 3 }, (_, i) => tool(`thing_${i}_get`, `Reads thing number ${i}.`)),
  tool("create_invoice", "Creates a new invoice for a customer.", { effect: "write" }),
  tool("list_invoices", "Lists the invoices of a customer, newest first."),
  tool("refund_payment", "Gives the money of a payment back.", {
    effect: "write",
    async handler() {
      throw new PluginPause(
        {
          requestId: "apr_refund",
          mode: "approval",
          tool: "payments.refund",
          message: "Refund this payment?",
          expiresAt: Date.now() + 60_000,
        },
        "search-big",
      );
    },
  }),
];
const def = (id: string, tools: PluginTool[]) =>
  registerPlugin({
    id,
    name: id,
    description: "Only for the tool search tests.",
    icon: "plug",
    category: "other",
    kind: "native",
    auth: "none",
    fields: [],
    tools,
  });
def("search-big", many(60));
def("search-small", many(8));

/** A database that only records what the audit trail writes. */
const auditDb = () => {
  const rows: { kind: string; detail: string | null; outcome: string; botId: string | null }[] = [];
  return { rows, db: { insert: () => ({ values: async (v: never) => void rows.push(v) }) } };
};
const a = actor("u1");
const find = (out: string) =>
  JSON.parse(out) as {
    total: number;
    page: number;
    pages: number;
    tools: { name: string; description: string; inputSchema: { required?: string[] } }[];
  };

describe("ranking", () => {
  const tools = many(60);
  test("the obvious match comes first, and words in the name beat words in the description", () => {
    expect(rankTools(tools, "create invoice")[0]!.name).toBe("create_invoice");
    expect(rankTools(tools, "list the invoices of a customer")[0]!.name).toBe("list_invoices");
    expect(rankTools(tools, "refund").map((t) => t.name)).toEqual(["refund_payment"]);
    // "money" is only in a description; camelCase and accents in the query do not matter.
    expect(rankTools(tools, "money back")[0]!.name).toBe("refund_payment");
    expect(rankTools(tools, "createInvoice")[0]!.name).toBe("create_invoice");
    expect(rankTools(tools, "zzz nothing")).toEqual([]);
  });
  test("an empty query lists every tool by name", () => {
    const all = rankTools(tools, "  ");
    expect(all).toHaveLength(60);
    expect(all[0]!.name).toBe("create_invoice");
  });
  test("a page holds five tools with their schemas, and the pages cover every match once", () => {
    const o = { source: "x", origin: "own", block: "plugin", id: "x" } as const;
    const first = find(searchTools(tools, { query: "thing" }, o));
    expect(first).toMatchObject({ total: 57, page: 1, pages: 12 });
    expect(first.tools).toHaveLength(TOOL_SEARCH_PAGE);
    expect(first.tools[0]!.inputSchema.required).toEqual(["id"]);
    const seen = new Set<string>();
    for (let page = 1; page <= first.pages; page++)
      for (const t of find(searchTools(tools, { query: "thing", page }, o)).tools) seen.add(t.name);
    expect(seen.size).toBe(57);
    expect(find(searchTools(tools, { query: "thing", page: 99 }, o)).page).toBe(12); // past the end is the last page
  });
  test("a page always fits one tool result, and a third-party list is framed as untrusted data", () => {
    const huge = Array.from({ length: 12 }, (_, i) =>
      tool(`big_${i}_${"n".repeat(50)}`, "d".repeat(900), {
        inputSchema: {
          type: "object",
          properties: Object.fromEntries(
            Array.from({ length: 80 }, (_, k) => [
              `field_${k}`,
              { type: "string", description: "x".repeat(200) },
            ]),
          ),
          required: ["field_0"],
        },
      }),
    );
    const out = searchTools(
      huge,
      { query: "big" },
      { source: "the MCP server x", origin: "outside", block: "mcp", id: "x" },
    );
    expect(out.length).toBeLessThanOrEqual(7500);
    const parsed = JSON.parse(out) as {
      notice: string;
      omitted?: number;
      tools: { schemaCut?: string }[];
    };
    expect(parsed.notice).toContain("UNTRUSTED EXTERNAL CONTENT from the MCP server x");
    expect(parsed.omitted).toBeUndefined(); // nothing dropped, so the next page starts where this one ends
    expect(parsed.tools).toHaveLength(TOOL_SEARCH_PAGE);
    expect(parsed.tools[0]!.schemaCut).toContain("property names and types only");
  });
});

describe("a plugin's tools in the prompt", () => {
  test("under the threshold every tool is listed as before, with no search", async () => {
    const { plugins } = world();
    await plugins.install(a, "search-small", {}, ["bot-1"]);
    const prompt = await plugins.promptFor(a, "bot-1");
    expect(prompt).toContain("    create_invoice: Creates a new invoice for a customer. args ");
    expect(prompt).toContain("    thing_4_get: ");
    expect(prompt).not.toContain(TOOL_SEARCH);
  });
  test("over the threshold only the search is listed", async () => {
    const { plugins } = world();
    await plugins.install(a, "search-big", {}, ["bot-1"]);
    const prompt = await plugins.promptFor(a, "bot-1");
    expect(prompt).toContain(
      `60 tools, too many to list here. Find the one you need first with the tool ${TOOL_SEARCH}: {"plugin":"search-big","tool":"${TOOL_SEARCH}"`,
    );
    expect(prompt).not.toContain("create_invoice");
    expect(prompt).not.toContain("thing_4_get");
    expect(prompt).toContain("```zetta:plugin"); // the call block is the same one
  });
  test("the threshold counts the tools this bot may use, not the whole plugin", async () => {
    const { plugins, bindings } = world();
    await plugins.install(a, "search-big", {}, ["bot-1"]);
    Object.assign(bindings[0]!, {
      toolsMode: "selected",
      allowedTools: ["create_invoice", "list_invoices"],
    });
    const prompt = await plugins.promptFor(a, "bot-1");
    expect(prompt).toContain("    create_invoice: ");
    expect(prompt).not.toContain(TOOL_SEARCH);
    expect(prompt).not.toContain("refund_payment");
  });
  test("changing the setting moves the threshold, with no restart", async () => {
    const settings = createTestSettings();
    const { plugins } = world({
      toolSearchThreshold: () => settings.service.get("toolSearchThreshold"),
    });
    await plugins.install(a, "search-big", {}, ["bot-1"]);
    await plugins.install(a, "search-small", {}, ["bot-1"]);
    const listed = async (id: string) =>
      !(await plugins.promptFor(a, "bot-1")).includes(`{"plugin":"${id}","tool":"${TOOL_SEARCH}"`);
    expect([await listed("search-big"), await listed("search-small")]).toEqual([false, true]); // default 50
    await settings.set("toolSearchThreshold", 60);
    expect([await listed("search-big"), await listed("search-small")]).toEqual([true, true]); // 60 tools is not more than 60
    await settings.set("toolSearchThreshold", 7);
    expect([await listed("search-big"), await listed("search-small")]).toEqual([false, false]);
    await settings.unset("toolSearchThreshold");
    expect([await listed("search-big"), await listed("search-small")]).toEqual([false, true]);
  });
});

describe("searching and calling a plugin tool", () => {
  test("a search ranks the obvious tool first and leaves an audit row", async () => {
    const trail = auditDb();
    const { plugins } = world({ db: trail.db });
    await plugins.install(a, "search-big", {}, ["bot-1"]);
    const out = find(
      await plugins.callTool(a, "bot-1", "search-big", TOOL_SEARCH, { query: "new invoice" }),
    );
    expect(out.tools[0]).toMatchObject({
      name: "create_invoice",
      inputSchema: { required: ["id"] },
    });
    expect(trail.rows.filter((r) => r.kind === "tool_call")).toEqual([
      expect.objectContaining({
        detail: `plugin:${TOOL_SEARCH}`,
        outcome: "ok",
        botId: "bot-1",
      }),
    ]);
  });
  test("a found tool runs by its real name through the same call, with the same audit row and the same approval stop", async () => {
    const trail = auditDb();
    const { plugins } = world({ db: trail.db });
    await plugins.install(a, "search-big", {}, ["bot-1"]);
    const name = find(
      await plugins.callTool(a, "bot-1", "search-big", TOOL_SEARCH, { query: "list invoices" }),
    ).tools[0]!.name;
    called.length = 0;
    expect(await plugins.callTool(a, "bot-1", "search-big", name, { id: "c1" })).toBe(
      "ran list_invoices",
    );
    expect(called).toEqual(["list_invoices:c1"]);
    expect(trail.rows.at(-1)).toMatchObject({ detail: "plugin:list_invoices", outcome: "ok" });
    // The required arguments of a direct call are still checked.
    await expect(plugins.callTool(a, "bot-1", "search-big", name, {})).rejects.toMatchObject({
      code: "INVALID_ARGS",
    });
    // A write that stops for the person stops here too: the chat service turns this into the Approve card.
    const refund = find(
      await plugins.callTool(a, "bot-1", "search-big", TOOL_SEARCH, { query: "refund" }),
    ).tools[0]!.name;
    const stopped = await plugins
      .callTool(a, "bot-1", "search-big", refund, { id: "p1" })
      .catch((e) => e);
    expect(stopped).toBeInstanceOf(PluginPause);
    expect((stopped as PluginPause).pluginTool).toBe("refund_payment");
    expect(trail.rows.at(-1)).toMatchObject({ detail: "plugin:refund_payment", outcome: "ok" });
  });
  test("a tool the bot was not granted is neither found nor callable", async () => {
    const trail = auditDb();
    const { plugins, bindings } = world({ db: trail.db });
    await plugins.install(a, "search-big", {}, ["bot-1"]);
    Object.assign(bindings[0]!, {
      toolsMode: "selected",
      allowedTools: Array.from({ length: 55 }, (_, i) => `thing_${i}_get`),
    });
    expect(await plugins.promptFor(a, "bot-1")).toContain("55 tools, too many to list here");
    expect(
      find(
        await plugins.callTool(a, "bot-1", "search-big", TOOL_SEARCH, { query: "refund payment" }),
      ).tools,
    ).toEqual([]);
    const all = find(await plugins.callTool(a, "bot-1", "search-big", TOOL_SEARCH, {}));
    expect(all.total).toBe(55);
    await expect(
      plugins.callTool(a, "bot-1", "search-big", "refund_payment", { id: "p1" }),
    ).rejects.toMatchObject({
      code: "TOOL_NOT_ALLOWED",
    });
    expect(trail.rows.at(-1)).toMatchObject({ detail: "plugin:refund_payment", outcome: "denied" });
  });
  test("a bot without the plugin, or another person, cannot search it or call what it holds", async () => {
    const { plugins } = world();
    await plugins.install(a, "search-big", {}, ["bot-1"]);
    for (const [who, botId] of [
      [a, "bot-2"],
      [actor("u2"), "bot-1"],
    ] as const) {
      await expect(
        plugins.callTool(who, botId, "search-big", TOOL_SEARCH, { query: "invoice" }),
      ).rejects.toMatchObject({
        code: "NOT_BOUND",
      });
      await expect(
        plugins.callTool(who, botId, "search-big", "list_invoices", { id: "c1" }),
      ).rejects.toMatchObject({
        code: "NOT_BOUND",
      });
      expect(await plugins.promptFor(who, botId)).not.toContain("too many to list");
    }
  });
  test("the search counts as a read; a plugin's own tool of that name keeps its meaning", () => {
    expect(pluginToolEffect("search-big", TOOL_SEARCH)).toBe("read");
    expect(pluginToolEffect("search-big", "create_invoice")).toBe("write");
    expect(pluginToolEffect("search-big", "nope")).toBeUndefined();
  });
});
