// Which engines a person is offered: the ones installed where bots run, and the two built into Zetta.
import { useQuery } from "@tanstack/react-query";
import { ACCOUNT_ENGINE_LABELS, isAccountEngine } from "@zetta/core/engine-accounts";
import { HARNESSES } from "@zetta/harness/models";

import { harnessQueries, type Harness } from "../studio/studio-queries";

const BUILT_IN: Record<string, string> = { decision: "Decision model", fixture: "Offline test" };

export const engineName = (harness: string) =>
  isAccountEngine(harness) ? ACCOUNT_ENGINE_LABELS[harness] : (BUILT_IN[harness] ?? harness);

export type EngineChoice = {
  value: string;
  label: string;
  /** Said beside the name, such as that the engine is not installed. */
  note?: string;
  /** Whose mark to draw, when it is not the value's own. */
  mark?: string;
};

const choice = (value: string, note?: string): EngineChoice => ({
  value,
  label: engineName(value),
  ...(note ? { note } : {}),
});

/**
 * The installed engines, then the built-in ones. An engine in `keep` (the one a bot already uses) stays, marked, even when it is not
 * installed: a saved choice is never changed behind someone's back. `offer` is listed when no engine at all is installed, so setting
 * one up has somewhere to start. While the list is unknown only `keep` and the built-in ones show; when it cannot be read, all do.
 */
export function engineChoices(
  harnesses: readonly Pick<Harness, "harness" | "installed">[] | undefined,
  state: "loading" | "failed" | "ready",
  keep: readonly string[],
  offer?: string,
): EngineChoice[] {
  const installed = new Set(harnesses?.filter((h) => h.installed).map((h) => h.harness));
  const programs = HARNESSES.filter((h) => !(h in BUILT_IN));
  const none = state === "ready" && installed.size === 0;
  const listed = programs.flatMap((h) => {
    if (installed.has(h) || state === "failed") return [choice(h)];
    if (!keep.includes(h) && !(none && h === offer)) return [];
    return [choice(h, state === "ready" ? "Not installed" : undefined)];
  });
  return [...listed, choice("decision"), choice("fixture")];
}

export function useEngineChoices(keep: readonly string[], offer?: string) {
  const query = useQuery(harnessQueries.list());
  return engineChoices(
    query.data,
    query.data ? "ready" : query.isError ? "failed" : "loading",
    keep,
    offer,
  );
}
