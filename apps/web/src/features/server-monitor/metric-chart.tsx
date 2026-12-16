import { useState } from "react";

import { useTranslation } from "@/i18n";
import { cn } from "@zetta/ui/lib/utils";
import { barPath } from "../chat/chart-math";
import { useWidth } from "../chat/chart";
import { formatAxis, formatClock, formatValue, lastValue, type Unit } from "./format";
import {
  areaPath,
  domainOf,
  flatTicks,
  indexAt,
  labelEvery,
  linePath,
  runsOf,
  sparkPaths,
  stackAt,
} from "./metric-math";
import type { ServerRange } from "./server-search";

/**
 * The Server page's charts, drawn as plain SVG like the chat's Chart (the same `--viz-1..8` colors and mark sizes) with what a monitor
 * needs on top: a gap where nothing was read (the server was off), values in their unit (bytes, percent, milliseconds), a fixed axis
 * for a percentage, stacked columns, and a time axis.
 */
export type MetricSpec = {
  id: string;
  /** Already translated. */
  label: string;
  values: readonly (number | null)[];
  /** Which `--viz-n` (1 to 8). Default: the position. */
  color?: number;
};

const H = 220;
const FALLBACK_W = 640;
const MAX_BAR = 24;
const GAP = 2;
const color = (spec: MetricSpec, i: number) =>
  `var(--viz-${(((spec.color ?? i + 1) - 1) % 8) + 1})`;

function Swatch({ fill, line }: { fill: string; line: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block shrink-0",
        line ? "h-0.5 w-3 rounded-full" : "size-2.5 rounded-sm",
      )}
      style={{ backgroundColor: fill }}
    />
  );
}

type Props = {
  title: string;
  /** Epoch milliseconds of each reading, oldest first. */
  at: readonly number[];
  series: readonly MetricSpec[];
  kind: "line" | "area" | "bar";
  unit: Unit;
  /** How far back the readings reach: it decides how a moment is written under the chart. Not needed with `formatAt`. */
  range?: ServerRange;
  /** Writes a moment its own way (a day, a week, a month) in place of the clock of `range`. */
  formatAt?: (at: number) => string;
  /** The number beside each name: the last reading (a level, the default) or all of them added up (a count over the period). */
  legend?: "last" | "sum";
  /** Stack the series on top of each other (bars): the parts of a whole. */
  stacked?: boolean;
  /** Fix an end of the axis: a percentage is `min={0} max={100}`. */
  min?: number;
  max?: number;
  note?: string;
};

/** The number a series is summed up as: its last reading, or every reading added up. */
function headline(values: readonly (number | null)[], legend: "last" | "sum"): number | null {
  if (legend === "last") return lastValue(values);
  return values.some((v) => v !== null) ? values.reduce<number>((a, v) => a + (v ?? 0), 0) : null;
}

function Legend({
  series,
  kind,
  unit,
  legend,
}: {
  series: readonly MetricSpec[];
  kind: Props["kind"];
  unit: Unit;
  legend: "last" | "sum";
}) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-muted-foreground">
      {series.map((s, i) => {
        const now = headline(s.values, legend);
        return (
          <li key={s.id} className="flex items-center gap-1.5">
            <Swatch fill={color(s, i)} line={kind === "line" || kind === "area"} />
            {s.label}
            {now !== null && (
              <span className="tabular-nums text-foreground">{formatValue(unit, now)}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Tooltip({
  index,
  left,
  at,
  series,
  unit,
  clock,
}: {
  index: number;
  left: number;
  at: readonly number[];
  series: readonly MetricSpec[];
  unit: Unit;
  clock: (at: number) => string;
}) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute top-0 z-10 min-w-32 -translate-x-1/2 rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md"
      style={{ left: `${left}%` }}
    >
      <div className="mb-1 font-medium">{clock(at[index]!)}</div>
      {series.map((s, i) => {
        const v = s.values[index];
        return (
          <div key={s.id} className="flex items-center gap-1.5">
            <Swatch fill={color(s, i)} line={false} />
            <span className="text-muted-foreground">{s.label}</span>
            <span className="ml-auto pl-3 tabular-nums">
              {v == null ? "–" : formatValue(unit, v)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function MetricChart({
  title,
  at,
  series,
  kind,
  unit,
  range = "1h",
  formatAt,
  legend = "last",
  stacked = false,
  min,
  max,
  note,
}: Props) {
  const { t } = useTranslation(["server"]);
  const [hover, setHover] = useState<number | null>(null);
  const clock = formatAt ?? ((moment: number) => formatClock(moment, range));
  const [box, W] = useWidth(true, FALLBACK_W);
  const stack = stacked && kind === "bar";
  const anyReading = series.some((s) => s.values.some((v) => v !== null));
  // A count that is zero all through says so, instead of drawing an empty frame.
  const hasData = series.some((s) => s.values.some((v) => v !== null && (kind !== "bar" || v > 0)));
  const ticks = domainOf(
    series.map((s) => s.values),
    { stacked: stack, grows: kind !== "line", min, max, flat: flatTicks(unit) },
  );
  const [lo, hi] = [ticks[0]!, ticks[ticks.length - 1]!];
  const left = 56;
  const right = 12;
  const top = 12;
  const bottom = 28;
  const pw = W - left - right;
  const ph = H - top - bottom;
  const band = pw / Math.max(1, at.length);
  const x = (i: number) => left + band * i + band / 2;
  const y = (v: number) => top + ph - ((v - lo) / (hi - lo || 1)) * ph;
  const base = y(Math.min(Math.max(0, lo), hi));
  const every = labelEvery(at.length, pw);
  const barW = Math.max(
    1,
    Math.min(
      MAX_BAR,
      stack ? band * 0.8 : (band * 0.8 - (series.length - 1) * GAP) / series.length,
    ),
  );
  const groupW = stack ? barW : series.length * barW + (series.length - 1) * GAP;
  const summary = series
    .map((s) => {
      const now = headline(s.values, legend);
      return now === null ? null : `${s.label} ${formatValue(unit, now)}`;
    })
    .filter(Boolean)
    .join(", ");
  const tipLeft = hover === null ? 0 : Math.min(85, Math.max(15, (x(hover) / W) * 100));

  return (
    <figure className="m-0 flex w-full min-w-0 flex-col gap-2">
      <figcaption className="text-sm font-medium">{title}</figcaption>
      {!hasData ? (
        <p className="text-sm text-muted-foreground">
          {anyReading ? t("chart.noActivity") : t("chart.noData")}
        </p>
      ) : (
        <>
          <Legend series={series} kind={kind} unit={unit} legend={legend} />
          <div ref={box} className="relative">
            <svg
              role="img"
              aria-label={t(legend === "sum" ? "chart.labelSum" : "chart.label", {
                title,
                summary,
              })}
              viewBox={`0 0 ${W} ${H}`}
              className="h-auto w-full overflow-visible"
              onPointerLeave={() => setHover(null)}
              onPointerMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setHover(
                  indexAt(((e.clientX - rect.left) / rect.width) * W, left, band, at.length),
                );
              }}
            >
              {ticks.map((tick) => (
                <g key={tick}>
                  <line
                    x1={left}
                    x2={W - right}
                    y1={y(tick)}
                    y2={y(tick)}
                    strokeWidth={1}
                    className={
                      tick === 0 && kind !== "line" ? "stroke-muted-foreground/50" : "stroke-border"
                    }
                  />
                  <text
                    x={left - 8}
                    y={y(tick)}
                    textAnchor="end"
                    dominantBaseline="middle"
                    fontSize={11}
                    className="fill-muted-foreground"
                  >
                    {formatAxis(unit, tick)}
                  </text>
                </g>
              ))}
              {at.map((moment, i) =>
                i % every === 0 ? (
                  <text
                    key={moment}
                    x={x(i)}
                    y={H - bottom + 16}
                    textAnchor="middle"
                    fontSize={11}
                    className="fill-muted-foreground"
                  >
                    {clock(moment)}
                  </text>
                ) : null,
              )}
              {hover !== null && (
                <rect
                  x={left + band * hover}
                  y={top}
                  width={band}
                  height={ph}
                  className="fill-muted/60"
                />
              )}
              {kind === "bar" &&
                at.map((_, i) => {
                  if (stack) {
                    const parts = stackAt(
                      series.map((s) => s.values),
                      i,
                    );
                    const topPart = parts.reduce((found, p, j) => (p.to > p.from ? j : found), -1);
                    return parts.map((p, j) =>
                      p.to > p.from ? (
                        <path
                          key={`${i}-${j}`}
                          d={barPath(
                            x(i) - groupW / 2,
                            y(p.from),
                            y(p.to),
                            barW,
                            j === topPart ? 3 : 0,
                          )}
                          style={{ fill: color(series[j]!, j) }}
                        />
                      ) : null,
                    );
                  }
                  return series.map((s, j) => {
                    const v = s.values[i];
                    return v == null ? null : (
                      <path
                        key={`${i}-${j}`}
                        d={barPath(x(i) - groupW / 2 + j * (barW + GAP), base, y(v), barW)}
                        style={{ fill: color(s, j) }}
                      />
                    );
                  });
                })}
              {kind !== "bar" &&
                series.map((s, j) =>
                  runsOf(s.values).map((run) => (
                    <g key={`${j}-${run.from}`}>
                      {kind === "area" && (
                        <path
                          d={areaPath(run, x, y, s.values, base)}
                          style={{ fill: color(s, j) }}
                          opacity={0.1}
                        />
                      )}
                      <path
                        d={linePath(run, x, y, s.values)}
                        fill="none"
                        strokeWidth={2}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        style={{ stroke: color(s, j) }}
                      />
                    </g>
                  )),
                )}
              {kind !== "bar" &&
                hover !== null &&
                series.map((s, j) => {
                  const v = s.values[hover];
                  return v == null ? null : (
                    <circle
                      key={s.id}
                      cx={x(hover)}
                      cy={y(v)}
                      r={4}
                      strokeWidth={2}
                      className="stroke-card"
                      style={{ fill: color(s, j) }}
                    />
                  );
                })}
            </svg>
            {hover !== null && (
              <Tooltip
                index={hover}
                left={tipLeft}
                at={at}
                series={series}
                unit={unit}
                clock={clock}
              />
            )}
          </div>
          {note ? <p className="m-0 text-xs text-muted-foreground">{note}</p> : null}
        </>
      )}
    </figure>
  );
}

/** A small line of the last readings for a tile: decorative, since the tile shows the number. */
export function Sparkline({
  values,
  colorIndex = 1,
}: {
  values: readonly (number | null)[];
  colorIndex?: number;
}) {
  const paths = sparkPaths(values, 96, 28);
  if (paths.length === 0) return <span aria-hidden="true" className="block h-7" />;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 96 28"
      className="block h-7 w-full overflow-visible"
      preserveAspectRatio="none"
    >
      {paths.map((d) => (
        <path
          key={d}
          d={d}
          fill="none"
          strokeWidth={1.5}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
          style={{ stroke: `var(--viz-${colorIndex})` }}
        />
      ))}
    </svg>
  );
}
