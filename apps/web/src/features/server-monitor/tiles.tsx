import type { ReactNode } from "react";

import { cn } from "@zetta/ui/lib/utils";
import { Sparkline } from "./metric-chart";
import { widthOf } from "./derive";

export type Tone = "normal" | "alert";

export function Tile({
  label,
  value,
  note,
  values,
  tone = "normal",
  colorIndex = 1,
}: {
  label: string;
  value: string;
  note?: ReactNode;
  values?: readonly (number | null)[];
  tone?: Tone;
  colorIndex?: number;
}) {
  return (
    <div className="min-w-0 space-y-1 rounded-xl border bg-card p-4">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="m-0 space-y-1">
        <div
          className={cn(
            "truncate text-2xl font-semibold tabular-nums",
            tone === "alert" && "text-destructive",
          )}
        >
          {value}
        </div>
        {note ? <div className="truncate text-xs text-muted-foreground">{note}</div> : null}
        {values ? <Sparkline values={values} colorIndex={colorIndex} /> : null}
      </dd>
    </div>
  );
}

export function TileGrid({ children }: { children: ReactNode }) {
  return <dl className="m-0 grid grid-cols-1 lg:grid-cols-3 gap-4 mb-4">{children}</dl>;
}

/** A box for one chart or table of the page. */
export function Card({
  title,
  aside,
  children,
}: {
  title?: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
      {title ? (
        <header className="flex items-baseline justify-between gap-3">
          <h3 className="text-sm font-medium">{title}</h3>
          {aside ? <span className="text-xs text-muted-foreground">{aside}</span> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export type BarRow = {
  id: string;
  tone?: Tone;
  value: number;
  display: string;
  label: ReactNode;
  colorIndex?: number;
};

export function BarList({ rows, max }: { rows: readonly BarRow[]; max?: number }) {
  const top = max ?? Math.max(0, ...rows.map((r) => r.value));
  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
      {rows.map((row) => (
        <li
          key={row.id}
          className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-sm"
        >
          <span className="min-w-0 truncate">{row.label}</span>
          <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-muted">
            <span
              className="block h-full rounded-full"
              style={{
                width: `${widthOf(row.value, top)}%`,
                backgroundColor:
                  row.tone === "alert" ? "var(--destructive)" : `var(--viz-${row.colorIndex ?? 1})`,
              }}
            />
          </span>
          <span className="text-xs tabular-nums text-muted-foreground">{row.display}</span>
        </li>
      ))}
    </ul>
  );
}
