// The Studio, the Agenda and the Chief ask which plugins are installed. The catalog has dozens of them: asking the database once for
// each, for mine and for the team's, makes one page cost scores of round trips.
import { describe, expect, test } from "bun:test";
import { registerPlugin } from "./registry";
import { actor, world } from "./test-world";

registerPlugin({
  id: "list-cost",
  name: "List cost",
  kind: "native",
  auth: "api-key",
  fields: [{ key: "apiKey", label: "API key", secret: true, kind: "password" }],
  tools: [],
} as never);

describe("the installed plugins", () => {
  test("are read in one lookup, mine before the team's", async () => {
    const w = world();
    const admin = actor("admin", true);
    await w.plugins.install(admin, "list-cost", { apiKey: "team-key-TT" }, [], "team");
    await w.plugins.install(admin, "list-cost", { apiKey: "own-key-OO" }, [], "mine");
    let lookups = 0;
    const mcp = w.mcp as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const [name, real] of Object.entries(mcp))
      mcp[name] = (...args) => {
        lookups++;
        return real(...args);
      };
    const listed = await w.plugins.list(admin);
    expect(listed.filter((p) => p.id === "list-cost").map((p) => p.sharing)).toEqual([
      "private",
      "team",
    ]);
    expect(lookups).toBe(1);
  });

  test("every bot's bindings come at once, the same as asked one bot at a time", async () => {
    const w = world();
    const admin = actor("admin", true);
    await w.plugins.install(admin, "list-cost", { apiKey: "team-key-TT" }, ["bot-a"], "team");
    await w.plugins.install(
      admin,
      "list-cost",
      { apiKey: "own-key-OO" },
      ["bot-a", "bot-b"],
      "mine",
    );
    const all = await w.plugins.bindingScopesByBot(admin);
    expect(Object.keys(all).sort()).toEqual(["bot-a", "bot-b"]);
    for (const botId of ["bot-a", "bot-b"])
      expect(all[botId]).toEqual(await w.plugins.bindingScopes(admin, botId));
    expect(await w.plugins.bindingScopesByBot(actor("someone-else"))).toEqual({});
  });
});
