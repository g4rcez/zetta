import { PROJECT_STATUSES } from "./projects-api";

/** Which projects the list shows: the ones still going (the default), every one, or one status. */
export const PROJECT_SHOW = ["current", "all", ...PROJECT_STATUSES] as const;
export type ProjectShow = (typeof PROJECT_SHOW)[number];

export type ProjectSearch = { query?: string; show?: ProjectShow; label?: string };
export type ProjectFilterState = { query: string; show: ProjectShow; label: string };

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** The address to the filters. Defaults are left out and anything not understood is dropped. */
export function parseProjectSearch(raw: Record<string, unknown>): ProjectSearch {
  const out: ProjectSearch = {};
  const query = text(raw.query, 80);
  if (query) out.query = query;
  const show = PROJECT_SHOW.find((s) => s === raw.show);
  if (show && show !== "current") out.show = show;
  const label = text(raw.label, 32).toLowerCase();
  if (label) out.label = label;
  return out;
}
export const toProjectState = (s: ProjectSearch): ProjectFilterState => ({
  query: s.query ?? "",
  show: s.show ?? "current",
  label: s.label ?? "",
});
export const toProjectSearch = (s: ProjectFilterState): ProjectSearch =>
  parseProjectSearch({ query: s.query, show: s.show, label: s.label });
