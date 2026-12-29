import { intlLocale } from "@/i18n";
import type { ServerRange } from "./server-search";

/** What a number measures, so a chart and a tile show it the same way. */
export type Unit = "number" | "percent" | "bytes" | "bytesPerSecond" | "ms";

const number = (value: number, options: Intl.NumberFormatOptions = {}) =>
  new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 1, ...options }).format(value);

const SIZES = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

/** 1,536 as 1.5 kilobytes: steps of 1024, the unit named by the browser's own language. */
export function formatBytes(value: number, perSecond = false): string {
  let size = Math.abs(value);
  let step = 0;
  while (size >= 1024 && step < SIZES.length - 1) {
    size /= 1024;
    step++;
  }
  const unit = perSecond ? `${SIZES[step]}-per-second` : SIZES[step]!;
  return number(Math.sign(value) * size, {
    style: "unit",
    unit,
    // The short name of a byte is "byte" for any count ("812 byte"); the long one has a plural.
    unitDisplay: step === 0 && !perSecond ? "long" : "short",
    maximumFractionDigits: step === 0 ? 0 : 1,
  });
}

/** 850 as 850 ms and 2,400 as 2.4 s. */
export function formatMs(value: number): string {
  if (value >= 1000)
    return number(value / 1000, { style: "unit", unit: "second", unitDisplay: "short" });
  return number(value, {
    style: "unit",
    unit: "millisecond",
    unitDisplay: "short",
    maximumFractionDigits: value < 10 ? 1 : 0,
  });
}

export function formatValue(unit: Unit, value: number): string {
  switch (unit) {
    case "percent":
      return number(value, { style: "unit", unit: "percent", maximumFractionDigits: 1 });
    case "bytes":
      return formatBytes(value);
    case "bytesPerSecond":
      return formatBytes(value, true);
    case "ms":
      return formatMs(value);
    default:
      return number(value, { maximumFractionDigits: value >= 100 ? 0 : 2 });
  }
}

/** A value on an axis, where room is short: 12K instead of 12,000. */
export function formatAxis(unit: Unit, value: number): string {
  if (unit === "number") return number(value, { notation: "compact", maximumFractionDigits: 1 });
  if (unit === "percent") return number(value, { maximumFractionDigits: 0 }) + "%";
  return formatValue(unit, value);
}

/** A whole count with the language's separators. */
export const formatCount = (value: number) => number(value, { maximumFractionDigits: 0 });

/** 183,600 s as `2d 3h`: the two largest units that are not zero. */
export function formatDuration(totalSeconds: number): string {
  const parts: [number, "day" | "hour" | "minute" | "second"][] = [
    [Math.floor(totalSeconds / 86_400), "day"],
    [Math.floor((totalSeconds % 86_400) / 3600), "hour"],
    [Math.floor((totalSeconds % 3600) / 60), "minute"],
    [Math.floor(totalSeconds % 60), "second"],
  ];
  const shown = parts.filter(([n]) => n > 0).slice(0, 2);
  const used = shown.length ? shown : [parts[3]!];
  return used
    .map(([n, unit]) =>
      number(n, { style: "unit", unit, unitDisplay: "narrow", maximumFractionDigits: 0 }),
    )
    .join(" ");
}

/** The label under a chart for the moment `at`: the time of day for the last day, the day and hour for the week. */
export function formatClock(at: number, range: ServerRange): string {
  const date = new Date(at);
  if (range === "7d")
    return new Intl.DateTimeFormat(intlLocale(), { weekday: "short", hour: "numeric" }).format(
      date,
    );
  return new Intl.DateTimeFormat(intlLocale(), { hour: "2-digit", minute: "2-digit" }).format(date);
}

/** The full date and time of a log entry or a moment in a tooltip. */
export const formatMoment = (at: number | string) =>
  new Intl.DateTimeFormat(intlLocale(), {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(at));

/** The share of `part` in `whole`, 0 to 100; 0 when there is no whole. */
export const share = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

/** The last value that is not a gap. */
export function lastValue(values: readonly (number | null)[]): number | null {
  for (let i = values.length - 1; i >= 0; i--) if (values[i] !== null) return values[i]!;
  return null;
}
