import { describe, expect, test } from "bun:test";

import { runBot } from "./bot";
import { runHook } from "./hook";
import { chiefSchemas } from "./schemas";
import type { ChiefCtx } from "./types";

const ID = "018f0000-0000-7000-8000-0000000000b1";
const HOOK_ID = "018f0000-0000-7000-8000-0000000000b2";
const row = {
  id: ID,
  name: "Researcher",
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
};

// `owned(ctx)` awaits `db.select().from().where().orderBy()`: a chain whose last call resolves to the bot rows is enough.
const chain: Record<string, unknown> = {
  select: () => chain,
  from: () => chain,
  where: () => chain,
  orderBy: async () => [row],
};
const longPattern = "p".repeat(500);
const ctx = {
  actor: { userId: "u1" },
  deps: {
    db: chain,
    features: {
      listHooks: async () => [
        {
          id: HOOK_ID,
          kind: "redact",
          pattern: longPattern,
          value: "",
          enabled: true,
          position: 0,
        },
      ],
    },
  },
} as unknown as ChiefCtx;

/** The text of a card row holds the whole value, or ends with a count that adds up to what it leaves out. */
const showsAllOrCounts = (shown: unknown, whole: string) => {
  const text = String(shown);
  if (text.includes(whole)) return true;
  const m = /… (\d+) more characters$/.exec(text);
  return !!m && text.length - m[0].length + Number(m[1]) === whole.length;
};

describe("a Chief card never cuts text without saying how much", () => {
  test("a new value of 1,000 characters is shown whole or ends with the exact count left out", async () => {
    const instructions = `${"a".repeat(999)}Z`;
    const out = await runBot(
      ctx,
      chiefSchemas.bot.parse({ action: "update", bot: "Researcher", instructions }) as never,
    );
    if (!("plan" in out)) throw new Error("expected a plan");
    const line = out.plan.diff.find((d) => d.field === "instructions")!;
    expect(showsAllOrCounts(line.to, instructions)).toBe(true);
    // The stored patch keeps the whole value.
    expect(out.plan.patch).toMatchObject({ changes: { instructions } });
  });

  test("a value beyond the card limit ends with the exact count of what is left out", async () => {
    const instructions = "b".repeat(9000);
    const out = await runBot(
      ctx,
      chiefSchemas.bot.parse({ action: "update", bot: "Researcher", instructions }) as never,
    );
    if (!("plan" in out)) throw new Error("expected a plan");
    const line = out.plan.diff.find((d) => d.field === "instructions")!;
    expect(String(line.to)).toMatch(/… 5000 more characters$/);
    expect(showsAllOrCounts(line.to, instructions)).toBe(true);
  });

  test("removing a hook with a 500-character pattern shows the whole pattern or a counted marker", async () => {
    const out = await runHook(
      ctx,
      chiefSchemas.hook.parse({ action: "remove", bot: "Researcher", hook: HOOK_ID }) as never,
    );
    if (!("plan" in out)) throw new Error("expected a plan");
    const line = out.plan.diff.find((d) => d.field === "remove hook")!;
    expect(showsAllOrCounts(line.from, `redact ${longPattern}`)).toBe(true);
  });
});
