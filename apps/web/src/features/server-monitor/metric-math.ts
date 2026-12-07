/** Geometry for the Server page's charts: pure functions, so the SVG stays thin and the numbers are testable. */
import { niceTicks } from "../chat/chart-math";
import type { Unit } from "./format";

export type Values = readonly (number | null)[];

const total = (series: readonly Values[], i: number) =>
  series.reduce((sum, values) => sum + (values[i] ?? 0), 0);

/**
 * The range an axis covers. Bars and areas grow from zero. `max` and `min` fix an end (a percentage is always 0 to 100); the rest is the
 * data, rounded outward to round numbers. Without any value the axis is 0 to 1.
 */
export function domainOf(
  series: readonly Values[],
  options: {
    stacked?: boolean;
    grows: boolean;
    min?: number | undefined;
    max?: number | undefined;
    /** The axis when every reading is zero (see `flatTicks`). */
    flat?: number[] | undefined;
  },
): number[] {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  const length = Math.max(0, ...series.map((s) => s.length));
  for (let i = 0; i < length; i++) {
    if (options.stacked) {
      if (series.every((s) => s[i] == null)) continue;
      const sum = total(series, i);
      lo = Math.min(lo, sum);
      hi = Math.max(hi, sum);
    } else
      for (const s of series) {
        const v = s[i];
        if (v == null) continue;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
  }
  if (!Number.isFinite(lo))
    return options.max !== undefined ? [options.min ?? 0, options.max] : [0, 1];
  if (lo === 0 && hi === 0 && options.flat && options.max === undefined) return options.flat;
  if (options.grows) lo = Math.min(0, lo);
  // A fixed end is the axis's end whatever the data does (a percentage is always 0 to 100).
  return niceTicks(options.min ?? lo, options.max ?? hi);
}

/** The axis of a chart whose every reading is zero: a span that reads well in its unit ("1 byte" is not an axis). */
export const flatTicks = (unit: Unit): number[] =>
  unit === "bytes" || unit === "bytesPerSecond" ? [0, 1024] : unit === "ms" ? [0, 10] : [0, 1];

/** A run of consecutive readings; a gap (null) ends it. */
export type Run = { from: number; to: number };

export function runsOf(values: Values): Run[] {
  const runs: Run[] = [];
  let from = -1;
  for (let i = 0; i <= values.length; i++) {
    const has = i < values.length && values[i] != null;
    if (has && from < 0) from = i;
    if (!has && from >= 0) {
      runs.push({ from, to: i - 1 });
      from = -1;
    }
  }
  return runs;
}

/** The path of a line over one run. A single reading is a dot: a zero-length stroke, which a round cap draws. */
export function linePath(
  run: Run,
  x: (i: number) => number,
  y: (v: number) => number,
  values: Values,
) {
  const pts: string[] = [];
  for (let i = run.from; i <= run.to; i++)
    pts.push(`${x(i).toFixed(2)},${y(values[i]!).toFixed(2)}`);
  return run.from === run.to ? `M${pts[0]}h0.01` : `M${pts.join("L")}`;
}

/** The wash under a line over one run, down to `base`. */
export function areaPath(
  run: Run,
  x: (i: number) => number,
  y: (v: number) => number,
  values: Values,
  base: number,
) {
  return `${linePath({ from: run.from, to: run.to }, x, y, values)}L${x(run.to).toFixed(2)},${base.toFixed(2)}L${x(run.from).toFixed(2)},${base.toFixed(2)}Z`;
}

/** The category under the pointer, or null outside the plot. */
export function indexAt(px: number, left: number, band: number, count: number): number | null {
  if (count === 0 || band <= 0) return null;
  const i = Math.floor((px - left) / band);
  return i < 0 || i >= count ? null : i;
}

/** Which categories get a label: about one every `minGap` pixels. */
export function labelEvery(count: number, width: number, minGap = 72): number {
  return Math.max(1, Math.ceil(count / Math.max(1, Math.floor(width / minGap))));
}

/** The bottoms and tops of the stacked segments of one category, from zero up, in series order. */
export function stackAt(series: readonly Values[], i: number): { from: number; to: number }[] {
  let acc = 0;
  return series.map((s) => {
    const v = s[i] ?? 0;
    const seg = { from: acc, to: acc + v };
    acc += v;
    return seg;
  });
}

/** The readings with each gap of at most `maxGap` moments in the middle filled by a straight line: a sparkline is a shape, not a record. */
export function bridge(values: Values, maxGap = 2): (number | null)[] {
  const out = [...values];
  let i = 0;
  while (i < out.length) {
    if (out[i] !== null) {
      i++;
      continue;
    }
    let end = i;
    while (end < out.length && out[end] === null) end++;
    const before = i > 0 ? out[i - 1] : null;
    const after = end < out.length ? out[end] : null;
    if (before != null && after != null && end - i <= maxGap)
      for (let k = i; k < end; k++)
        out[k] = before + ((after - before) * (k - i + 1)) / (end - i + 1);
    i = end;
  }
  return out;
}

/** The points of a sparkline in a box `w` by `h`, a gap leaving the line. Empty when there is nothing to draw. */
export function sparkPaths(readings: Values, w: number, h: number, pad = 2): string[] {
  const values = bridge(readings);
  const have = values.filter((v): v is number => v !== null);
  if (have.length < 2) return [];
  const lo = Math.min(...have);
  const hi = Math.max(...have);
  const x = (i: number) => pad + (i / Math.max(1, values.length - 1)) * (w - pad * 2);
  const y = (v: number) => (hi === lo ? h / 2 : h - pad - ((v - lo) / (hi - lo)) * (h - pad * 2));
  return runsOf(values).map((run) => linePath(run, x, y, values));
}
