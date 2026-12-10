// Every Chief read is classified: its result either carries words someone else chose (OUTSIDE_TEXT_READS) or only the owner's own
// setup (OWN_SETUP_READS). A new read action that is in neither table fails here, so it is never trusted by default.
import { describe, expect, test } from "bun:test";
import { OUTSIDE_TEXT_READS, OWN_SETUP_READS, READS } from "./kinds";
import { chiefSchemas } from "./schemas";

/**
 * Actions that return a result (or, for `source:briefing`, are listed beside the reads) although they are not in `READS`. They are
 * checked by hand against their handlers: `bot:history` (version numbers), `phone:calls` (a call list), `skill_library:read` (a skill
 * body) and `source:briefing` (returns a card, reads nothing).
 */
const OTHER_READS: readonly string[] = [
  "bot:history",
  "phone:calls",
  "skill_library:read",
  "source:briefing",
];

type Def = { type?: string; options?: unknown[]; shape?: Record<string, unknown> };
const defOf = (s: unknown): Def => ((s as { _zod?: { def?: Def } })._zod?.def ?? {}) as Def;

/** The action names of one kind's schema: a discriminated union of objects that each carry an `action` literal. */
function actionsOf(schema: unknown): string[] | undefined {
  const d = defOf(schema);
  if (d.type === "union" && d.options) {
    const all = d.options.map(actionsOf);
    return all.some((a) => a === undefined) ? undefined : all.flat().filter((a) => a !== undefined);
  }
  const action = d.shape?.action;
  if (!action) return undefined;
  const a = defOf(action) as { type?: string; values?: string[]; entries?: Record<string, string> };
  if (a.type === "literal") return [...(a.values ?? [])];
  return a.type === "enum" ? Object.values(a.entries ?? {}) : undefined;
}

const kinds = Object.entries(chiefSchemas).map(([kind, schema]) => ({
  kind,
  actions: actionsOf(schema),
}));
const isRead = (kind: string, action: string) =>
  READS.has(action) || OTHER_READS.includes(`${kind}:${action}`);
const reads = kinds.flatMap(({ kind, actions }) =>
  (actions ?? []).filter((a) => isRead(kind, a)).map((a) => `${kind}:${a}`),
);
const flat = (table: Record<string, readonly string[]>) =>
  Object.entries(table).flatMap(([kind, actions]) => actions.map((a) => `${kind}:${a}`));

const FIX =
  "classify this read: add it to OUTSIDE_TEXT_READS (its result carries words someone else chose; add a test) or to OWN_SETUP_READS (only the owner's own setup; say why), both in chat/chief/kinds.ts";

describe("every Chief read is classified", () => {
  test("every kind has actions this test can list", () => {
    expect(kinds.filter((k) => !k.actions).map((k) => k.kind)).toEqual([]);
    expect(reads.length).toBeGreaterThan(0);
  });

  test("each read action is in exactly one of the two tables", () => {
    const outside = new Set(flat(OUTSIDE_TEXT_READS));
    const own = new Set(flat(OWN_SETUP_READS));
    const unclassified = reads.filter((r) => !outside.has(r) && !own.has(r));
    const both = reads.filter((r) => outside.has(r) && own.has(r));
    expect(unclassified, `${unclassified.join(", ")}: ${FIX}`).toEqual([]);
    expect(both, `${both.join(", ")} is in both tables: choose one`).toEqual([]);
  });

  test("every table entry names a kind and a read action that exist", () => {
    const known = new Set(reads);
    const stale = [...flat(OUTSIDE_TEXT_READS), ...flat(OWN_SETUP_READS)].filter(
      (e) => !known.has(e),
    );
    expect(stale, `${stale.join(", ")}: no such read action; remove or rename the entry`).toEqual(
      [],
    );
  });
});
