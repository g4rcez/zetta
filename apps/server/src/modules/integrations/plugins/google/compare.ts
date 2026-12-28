import { clip } from "../untrusted";

/** Two periods side by side: shared by the Search Console, Analytics and Google Ads reports. */
export type Numbers = Record<string, number>;
export const ORDERS = ["top", "lost", "gained"] as const;
export type Order = (typeof ORDERS)[number];
/** Rows shown per report: about what fits in one tool result. */
export const SHOWN = 25;
/** Rows read per period. */
export const ROWS_READ = 5000;

export const ORDER_ARG = {
  type: "string",
  enum: [...ORDERS],
  description:
    "top (default): the most now. lost: the biggest fall since the period before. gained: the biggest rise.",
} as const;
export const orderOf = (v: unknown): Order => ORDERS.find((o) => o === v) ?? "top";

export const round = (n: number) => Math.round(n * 10) / 10;

const DAY_MS = 86_400_000;
type Period = { startDate: string; endDate: string };
/** `days` days that end `lag` days ago in `timeZone`, and as many days before them. */
export function periods(
  days: number,
  lag: number,
  timeZone: string,
  now: number,
): [Period, Period] {
  // The Canadian format is YYYY-MM-DD.
  const today = Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone }).format(now));
  const ago = (n: number) => new Date(today - n * DAY_MS).toISOString().slice(0, 10);
  return [
    { startDate: ago(lag + days - 1), endDate: ago(lag) },
    { startDate: ago(lag + 2 * days - 1), endDate: ago(lag + days) },
  ];
}

/** `{ clicks: 5, clicksBefore: 9 }`. A side that is missing had none of `metric`; its rates and positions are left out. */
export function sideBySide(metric: string, now?: Numbers, before?: Numbers) {
  const out: Numbers = {};
  const n = now ?? { [metric]: 0 },
    b = before ?? { [metric]: 0 };
  for (const k of new Set([...Object.keys(n), ...Object.keys(b)])) {
    if (n[k] !== undefined) out[k] = n[k];
    if (b[k] !== undefined) out[`${k}Before`] = b[k];
  }
  return out;
}

/** Joins the rows of two periods by key. The order of `now` decides between equal rows. */
export function compare(
  label: string,
  metric: string,
  now: Map<string, Numbers>,
  before: Map<string, Numbers>,
  order: Order,
): Record<string, string | number>[] {
  const change = (key: string) => (now.get(key)?.[metric] ?? 0) - (before.get(key)?.[metric] ?? 0);
  const keys = {
    top: () => [...now.keys()].sort((a, b) => now.get(b)![metric]! - now.get(a)![metric]!),
    lost: () =>
      [...before.keys()].filter((k) => change(k) < 0).sort((a, b) => change(a) - change(b)),
    gained: () =>
      [...now.keys()].filter((k) => change(k) > 0).sort((a, b) => change(b) - change(a)),
  }[order]();
  return keys.map((key) => ({
    [label]: clip(key, 200),
    ...sideBySide(metric, now.get(key), before.get(key)),
  }));
}
