import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Calendar } from "@g4rcez/components/calendar";

import { intlLocale, t, useTranslation } from "@/i18n";
import { call } from "../chat/chat-client";
import { dayKey, groupByDay, monthRange, type CalendarItem } from "./calendar-days";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatTime } from "@/features/preferences/time-format";

const NO_ITEMS: CalendarItem[] = [];
const STATUS_KEY = {
  succeeded: "routines:calendar.ran",
  failed: "routines:calendar.failed",
  blocked: "routines:calendar.blocked",
  skipped: "routines:calendar.skipped",
  interrupted: "routines:calendar.interrupted",
  running: "routines:calendar.running",
} as const;
/** A run's status in words; one this page does not know is shown as it is. */
const statusText = (status: string | undefined) =>
  status && Object.hasOwn(STATUS_KEY, status)
    ? t(STATUS_KEY[status as keyof typeof STATUS_KEY])
    : status;

/** Month view of routine occurrences (upcoming and past) built with the shared @g4rcez/components Calendar. */
export function RoutineCalendar() {
  const { t } = useTranslation(["routines"]);
  const tf = useTimeFormat();
  const [month, setMonth] = useState(() => new Date());
  const [selected, setSelected] = useState<Date | undefined>(new Date());
  const { from, to } = monthRange(month);
  const query = useQuery({
    queryKey: ["routines", "calendar", { from: from.toISOString(), to: to.toISOString() }],
    queryFn: () =>
      call<{ items: CalendarItem[] }>("/api/routines/calendar", "POST", {
        from: from.toISOString(),
        to: to.toISOString(),
      }).then((r) => r.items),
    placeholderData: keepPreviousData,
  });
  const items = query.data ?? NO_ITEMS;
  const error = query.error ? t("calendar.loadError") : undefined;
  const byDay = useMemo(() => groupByDay(items), [items]);
  const todays = selected ? (byDay.get(dayKey(selected)) ?? []) : [];
  return (
    <section aria-label={t("calendar.label")} className="space-y-4 rounded-xl border bg-card p-5">
      <h3 className="text-base font-semibold tracking-tight">{t("calendar.title")}</h3>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-[auto_1fr]">
        <Calendar
          date={selected ?? month}
          onChange={(d: Date | undefined) => {
            if (d) {
              setSelected(d);
              if (d.getMonth() !== month.getMonth() || d.getFullYear() !== month.getFullYear())
                setMonth(d);
            }
          }}
          onChangeMonth={(d: Date) => setMonth(d)}
          onChangeYear={(d: Date) => setMonth(d)}
          RenderOnDay={({ date }: { date: Date }) => {
            const n = byDay.get(dayKey(date))?.length ?? 0;
            return n ? (
              <span
                aria-label={t("calendar.events", { count: n })}
                className="block text-xs leading-none"
              >
                ● {n}
              </span>
            ) : null;
          }}
        />
        <div aria-live="polite">
          <h4 className="mb-2 text-sm font-medium">
            {selected
              ? selected.toLocaleDateString(intlLocale(), {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })
              : t("calendar.pickDay")}
          </h4>
          {todays.length === 0 && (
            <p className="text-sm text-muted-foreground">{t("calendar.nothing")}</p>
          )}
          <ul className="space-y-1 text-sm">
            {todays.map((i, k) => (
              <li key={`${i.routineId}-${i.at}-${k}`} className="flex gap-2">
                <time dateTime={i.at} className="tabular-nums text-muted-foreground">
                  {formatTime(i.at, tf)}
                </time>
                <span>{i.title}</span>
                <span className="text-muted-foreground">
                  {i.kind === "scheduled" ? t("calendar.scheduled") : statusText(i.status)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
