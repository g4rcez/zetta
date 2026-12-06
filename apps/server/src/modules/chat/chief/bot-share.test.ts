import { describe, expect, test } from "bun:test";

import { SharingError } from "../../bot-sharing/service";
import { AccessError } from "../../identity/access";
import { applyBot, runBot } from "./bot";
import { chiefSchemas } from "./schemas";
import type { ApplyCtx, ChiefCtx } from "./types";

const ID = "018f0000-0000-7000-8000-0000000000a1";
const row = (extra: object = {}) => ({
  id: ID,
  name: "Support",
  kind: "specialist",
  harness: "claude",
  model: null,
  visibility: "private",
  computerMode: "off",
  codeAccess: false,
  outputStyle: "default",
  folderId: null,
  version: 3,
  role: "",
  description: "",
  personality: "",
  instructions: "",
  ...extra,
});

const PEOPLE = [
  { userId: "u-ana-s", name: "Ana Souza" },
  { userId: "u-ana-l", name: "Ana Lima" },
  { userId: "u-bruno", name: "Bruno Costa" },
];
const calls: { op: string; args: unknown[] }[] = [];
let current: { visibility: string; version: number; people: string[] };
let conflict = false;

const sharing = {
  read: async () => ({
    visibility: current.visibility,
    version: current.version,
    people: {
      items: current.people.map((name) => ({ userId: `id-${name}`, name })),
      nextCursor: null,
    },
  }),
  set: async (...args: unknown[]) => {
    calls.push({ op: "set", args });
    if (conflict) throw new SharingError("CONFLICT");
    return { visibility: "people", version: 4 };
  },
  people: async (_actor: unknown, q: string) =>
    PEOPLE.filter((p) => p.name.toLowerCase().includes(q.toLowerCase())),
};

const ctxOf = (rows: object[], withSharing = true) => {
  const chain: Record<string, unknown> = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    orderBy: async () => rows,
  };
  return {
    actor: { userId: "u1" },
    deps: { db: chain, ...(withSharing ? { sharing } : {}) },
  } as unknown as ChiefCtx;
};
const parse = (args: unknown) => chiefSchemas.bot.parse(args);
const share = (ctx: ChiefCtx, args: object) =>
  runBot(ctx, parse({ action: "share", bot: "Support", ...args }) as never);
const planOf = (out: Awaited<ReturnType<typeof runBot>>) => {
  if (!("plan" in out)) throw new Error(`expected a plan, got ${JSON.stringify(out)}`);
  return out.plan;
};

describe("the Chief's zetta:bot share", () => {
  test("sharing with named people is one card that lists them, and the patch carries their ids", async () => {
    current = { visibility: "private", version: 3, people: [] };
    const plan = planOf(
      await share(ctxOf([row()]), { visibility: "people", with: ["Bruno Costa", "ana souza"] }),
    );
    expect(plan.diff.map((d) => d.field)).toEqual(["bot", "visibility", "people"]);
    expect(plan.diff[2]).toMatchObject({ to: "Bruno Costa, Ana Souza" });
    expect(plan.patch).toEqual({
      tool: "bot",
      op: "share",
      botId: ID,
      visibility: "people",
      userIds: ["u-bruno", "u-ana-s"],
      expectedVersion: 3,
    });
  });

  test("a name that matches two people or nobody is said, not guessed", async () => {
    current = { visibility: "private", version: 3, people: [] };
    const ambiguous = await share(ctxOf([row()]), { visibility: "people", with: ["Ana"] });
    expect(ambiguous).toMatchObject({ error: expect.stringContaining("matches 2 people") });
    const nobody = await share(ctxOf([row()]), { visibility: "people", with: ["Zelda"] });
    expect(nobody).toMatchObject({
      error: expect.stringContaining('no one in the workspace is called "Zelda"'),
    });
  });

  test("a list belongs with `people` and only with it", async () => {
    current = { visibility: "private", version: 3, people: [] };
    expect(await share(ctxOf([row()]), { visibility: "people" })).toMatchObject({
      error: expect.stringContaining("name the people"),
    });
    expect(
      await share(ctxOf([row()]), { visibility: "team", with: ["Bruno Costa"] }),
    ).toMatchObject({
      error: expect.stringContaining("only a bot shared with some people"),
    });
  });

  test("making a shared bot team or private is a card that shows who loses it", async () => {
    current = { visibility: "people", version: 5, people: ["Bruno Costa"] };
    const plan = planOf(await share(ctxOf([row({ version: 5 })]), { visibility: "private" }));
    expect(plan.diff.find((d) => d.field === "people")).toMatchObject({
      from: "Bruno Costa",
      to: null,
    });
    expect(plan.patch).toMatchObject({ visibility: "private", userIds: [], expectedVersion: 5 });
  });

  test("the same sharing is nothing to change, whatever the order of the names", async () => {
    current = { visibility: "people", version: 3, people: ["Ana Souza", "Bruno Costa"] };
    const out = await share(ctxOf([row()]), {
      visibility: "people",
      with: ["Bruno Costa", "Ana Souza"],
    });
    expect(out).toMatchObject({ error: expect.stringContaining("nothing to change") });
  });

  test("a Chief stays private, and a server without sharing says so", async () => {
    current = { visibility: "private", version: 3, people: [] };
    expect(
      await share(ctxOf([row({ kind: "chief" })]), { visibility: "people", with: ["Bruno Costa"] }),
    ).toMatchObject({ error: expect.stringContaining("always private") });
    expect(await share(ctxOf([row()], false), { visibility: "team" })).toMatchObject({
      error: expect.stringContaining("not available"),
    });
  });
});

describe("applying the Chief's share card", () => {
  const apply = (patch: object) =>
    applyBot({ actor: { userId: "u1" }, deps: { sharing } } as unknown as ApplyCtx, {
      tool: "bot",
      op: "share",
      botId: ID,
      expectedVersion: 3,
      ...patch,
    });

  test("people go with the list, team and private go without one", async () => {
    calls.length = 0;
    conflict = false;
    await apply({ visibility: "people", userIds: ["u-bruno"] });
    await apply({ visibility: "team", userIds: [] });
    expect(calls.map((c) => c.args.slice(1))).toEqual([
      [ID, { expectedVersion: 3, visibility: "people", userIds: ["u-bruno"] }],
      [ID, { expectedVersion: 3, visibility: "team" }],
    ]);
  });

  test("a bot that changed since the card was made marks the card stale", async () => {
    conflict = true;
    await expect(apply({ visibility: "team", userIds: [] })).rejects.toBeInstanceOf(AccessError);
    conflict = false;
  });
});
