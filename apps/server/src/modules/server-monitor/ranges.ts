/** The ranges the Server page's history charts reach back, and how wide each chart's steps are. Pure, so a route can use it without the database. */
export const RANGES = ["1h", "24h", "7d"] as const;
export type Range = (typeof RANGES)[number];

/** How long each range is, and how wide the bars of its chart are. */
export const RANGE_SPEC: Record<Range, { ms: number; stepMs: number }> = {
  "1h": { ms: 60 * 60_000, stepMs: 60_000 },
  "24h": { ms: 24 * 60 * 60_000, stepMs: 30 * 60_000 },
  "7d": { ms: 7 * 24 * 60 * 60_000, stepMs: 4 * 60 * 60_000 },
};
