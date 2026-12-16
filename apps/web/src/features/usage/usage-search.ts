/**
 * The Usage page keeps its view in the URL: how far back it reaches, what a bar is, how the table is grouped and whose usage it is.
 * Defaults are left out, so the plain address is the default view (my usage, 30 days, by bot). Pure, so the route and the tests share it.
 */
export const USAGE_PERIODS = ["7d", "30d", "90d", "12m"] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];
export const USAGE_BARS = ["day", "week", "month"] as const;
export type UsageBars = (typeof USAGE_BARS)[number];
export const USAGE_GROUPS = ["bot", "model", "person"] as const;
export type UsageGroup = (typeof USAGE_GROUPS)[number];
export const USAGE_SCOPES = ["mine", "all"] as const;
export type UsageScope = (typeof USAGE_SCOPES)[number];

export type UsageSearch = {
  /** Absent: the last 30 days. */
  period?: Exclude<UsagePeriod, "30d">;
  /** What one bar adds up. Absent: it follows the period (days, weeks for 90 days, months for 12 months). */
  bars?: UsageBars;
  /** How the table is grouped. Absent: by bot. `person` only with everyone's usage. */
  group?: Exclude<UsageGroup, "bot">;
  /** An admin looking at everyone's usage. Absent: only their own. */
  scope?: "all";
};

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  list.some((item) => item === value);

/** The bars a period shows when the address does not say. The server follows the same rule. */
export const defaultBars = (period: UsagePeriod): UsageBars =>
  period === "12m" ? "month" : period === "90d" ? "week" : "day";

/** `validateSearch` for the route: anything that is not understood is dropped. */
export function parseUsageSearch(raw: Record<string, unknown>): UsageSearch {
  const period = isOneOf(USAGE_PERIODS, raw.period) ? raw.period : "30d";
  const scope = raw.scope === "all" ? "all" : "mine";
  const bars = isOneOf(USAGE_BARS, raw.bars) ? raw.bars : undefined;
  return {
    ...(period !== "30d" ? { period } : {}),
    ...(bars && bars !== defaultBars(period) ? { bars } : {}),
    ...(raw.group === "model" || (raw.group === "person" && scope === "all")
      ? { group: raw.group }
      : {}),
    ...(scope === "all" ? { scope } : {}),
  };
}

/** The search after a change: empty values leave the address, so it stays short. */
export function withUsageSearch(
  current: UsageSearch,
  patch: Partial<Record<keyof UsageSearch, string | undefined>>,
) {
  return parseUsageSearch({ ...current, ...patch });
}

export const periodOf = (s: UsageSearch): UsagePeriod => s.period ?? "30d";
export const barsOf = (s: UsageSearch): UsageBars => s.bars ?? defaultBars(periodOf(s));
export const groupOf = (s: UsageSearch): UsageGroup => s.group ?? "bot";
export const scopeOf = (s: UsageSearch): UsageScope => s.scope ?? "mine";

/** What is shown to this person: everyone's usage, and the grouping by person, are an admin's. */
export function viewOf(search: UsageSearch, admin: boolean) {
  const scope: UsageScope = admin ? scopeOf(search) : "mine";
  const asked = groupOf(search);
  const group: UsageGroup = asked === "person" && scope !== "all" ? "bot" : asked;
  return { period: periodOf(search), bars: barsOf(search), group, scope };
}
export type UsageView = ReturnType<typeof viewOf>;
