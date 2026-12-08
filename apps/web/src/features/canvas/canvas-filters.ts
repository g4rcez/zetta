/** The filters of the canvas list, as the address carries them (apps/web/CLAUDE.md, "Filters live in the URL"). Pure, so it is tested without a page. */
export const CANVAS_SCOPES = ["all", "mine", "shared"] as const;
export type CanvasScope = (typeof CANVAS_SCOPES)[number];

export type CanvasSearch = { scope?: Exclude<CanvasScope, "all">; q?: string };
export const DEFAULT_SCOPE: CanvasScope = "all";
const MAX_QUERY = 200;

const isScope = (value: unknown): value is CanvasScope =>
  (CANVAS_SCOPES as readonly unknown[]).includes(value);

/** What the address says, with the defaults left out and what is not understood dropped. */
export function parseCanvasSearch(raw: Record<string, unknown>): CanvasSearch {
  const out: CanvasSearch = {};
  const scope = raw.scope;
  // The default is left out of the address (compared by value, so the type narrows with it).
  if (isScope(scope) && scope !== "all") out.scope = scope;
  const q = typeof raw.q === "string" ? raw.q.trim().slice(0, MAX_QUERY) : "";
  if (q) out.q = q;
  return out;
}

/** The filters the list loads with: every one has a value. */
export const canvasFilters = (search: CanvasSearch): { scope: CanvasScope; q: string } => ({
  scope: search.scope ?? DEFAULT_SCOPE,
  q: search.q ?? "",
});

/** The address for a change: `next` over what is there, the defaults dropped again. */
export const withCanvasSearch = (search: CanvasSearch, next: Partial<CanvasSearch>): CanvasSearch =>
  parseCanvasSearch({ ...search, ...next });
