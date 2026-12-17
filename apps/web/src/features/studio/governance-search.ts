/**
 * The date range of the Governance page, kept in the address (`?from=2026-11-01&to=2026-11-30`). Both are whole days (`YYYY-MM-DD`);
 * what is not a real date is dropped. A range that is not given is the last 30 days, so it stays out of the address.
 */
export type GovernanceSearch = { from?: string; to?: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
/** The longest range an export covers, as the server allows it. */
export const GOVERNANCE_MAX_DAYS = 366;
const DEFAULT_DAYS = 30;

const real = (raw: unknown): string | undefined => {
  if (typeof raw !== "string" || !DAY.test(raw)) return undefined;
  const d = new Date(`${raw}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw ? undefined : raw;
};

export function parseGovernanceSearch(raw: Record<string, unknown>): GovernanceSearch {
  const from = real(raw.from);
  const to = real(raw.to);
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The range shown and exported: the days in the address, else the 30 days up to `today` (a `YYYY-MM-DD` in UTC). */
export function governanceRange(search: GovernanceSearch, today: string) {
  const to = search.to ?? today;
  const from =
    search.from ?? dayOf(Date.parse(`${to}T00:00:00.000Z`) - (DEFAULT_DAYS - 1) * DAY_MS);
  return { from, to };
}

/** The export's `from` and `to` as the server reads them: the start of the first day, and the start of the day after the last. */
export function exportBounds(range: { from: string; to: string }) {
  const from = Date.parse(`${range.from}T00:00:00.000Z`);
  const to = Date.parse(`${range.to}T00:00:00.000Z`) + DAY_MS;
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    /** Why the range cannot be exported, or null. */
    problem: (to <= from ? "order" : to - from > GOVERNANCE_MAX_DAYS * DAY_MS ? "long" : null) as
      | "order"
      | "long"
      | null,
  };
}
