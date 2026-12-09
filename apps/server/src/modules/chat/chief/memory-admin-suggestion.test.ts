import { expect, test } from "bun:test";
import type { ApplyCtx, ChiefCtx } from "./types";
import { applyMemoryAdmin, runMemoryAdmin } from "./work";

const WHEN = new Date("2026-01-02T03:04:05.678Z");
const open = {
  id: "01a25c7f-f29e-7c0c-8e95-697e7023e9b9",
  currentContent: "hello",
  content: "hi there",
  createdAt: WHEN,
};

test("a suggestion card carries the text and the token it was built on, and the apply sends the token", async () => {
  const applied: unknown[][] = [];
  const memory = {
    suggestions: async () => ({ incoming: [open], outgoing: [] }),
    decide: async (...a: unknown[]) => void applied.push(a),
  };
  const ctx = { actor: { userId: "u1" }, deps: { memory } } as unknown as ChiefCtx;
  const out = await runMemoryAdmin(ctx, {
    action: "decide_suggestion",
    suggestion: open.id,
    accept: true,
  });
  if (!("plan" in out)) throw new Error("expected a card");
  expect(out.plan.diff).toContainEqual({ field: "new text", from: "hello", to: "hi there" });
  expect(out.plan.patch).toMatchObject({ op: "decide", id: open.id, seen: WHEN.toISOString() });
  await applyMemoryAdmin(ctx as unknown as ApplyCtx, out.plan.patch);
  expect(applied).toEqual([["u1", open.id, "accept", WHEN.toISOString()]]);
});

test("a suggestion that is not open gets no card", async () => {
  const memory = {
    suggestions: async () => ({ incoming: [], outgoing: [] }),
    decide: async () => {},
  };
  const ctx = { actor: { userId: "u1" }, deps: { memory } } as unknown as ChiefCtx;
  const out = await runMemoryAdmin(ctx, {
    action: "decide_suggestion",
    suggestion: open.id,
    accept: true,
  });
  expect("plan" in out).toBe(false);
});
