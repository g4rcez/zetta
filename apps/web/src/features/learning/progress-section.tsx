import { useQuery } from "@tanstack/react-query";

import { intlLocale, t as translate, useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { ChartView, type AxisData } from "../chat/chart";
import type { SectionProps } from "../bot-quality/sections";
import { learningQueries, type BotProgress } from "./learning-api";

/** The Monday of a week, as the chart and the list name it. */
const weekLabel = (start: string) =>
  new Intl.DateTimeFormat(intlLocale(), {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${start}T00:00:00Z`));
const number = (n: number) => n.toLocaleString(intlLocale());

/** Step-ins per 100 replies, one point per week that had judged replies. A quiet week is left out: drawn as 0 it would read as "no step-ins". */
export function progressChart(p: BotProgress): AxisData {
  const weeks = p.weeks.filter((w) => w.per100 !== null);
  return {
    type: "line",
    categories: weeks.map((w) => weekLabel(w.start)),
    series: [
      { name: translate("learning:progress.series"), values: weeks.map((w) => w.per100 ?? 0) },
    ],
  };
}

/** One honest sentence about the last four weeks against the four before; says so when there is too little to compare. */
export function progressSentence(p: BotProgress): string {
  const { recent, earlier } = p;
  if (!recent) return translate("learning:progress.notEnough");
  if (!earlier) return translate("learning:progress.noEarlier", { recent: number(recent.per100) });
  const delta = Math.round((recent.per100 - earlier.per100) * 10) / 10;
  const values = {
    recent: number(recent.per100),
    earlier: number(earlier.per100),
    delta: number(Math.abs(delta)),
  };
  if (Math.abs(delta) < 2) return translate("learning:progress.same", values);
  return delta < 0
    ? translate("learning:progress.better", values)
    : translate("learning:progress.worse", values);
}

const changed = (p: BotProgress) => p.weeks.filter((w) => w.started || w.kept || w.dropped);

/** Is this bot getting better? How often you had to step in, week by week, with the lessons that changed beside it. */
export function ProgressSection({ bot }: SectionProps) {
  const { t } = useTranslation(["learning", "common"]);
  const q = useQuery(learningQueries.progress(bot.id));
  if (q.isPending) return <p className="text-sm text-muted-foreground">{t("common:loading")}</p>;
  if (q.error || !q.data)
    return (
      <p role="alert" className="text-sm text-destructive">
        {errorMessage(q.error)}
      </p>
    );
  const p = q.data;
  const marks = changed(p);
  const has = p.weeks.some((w) => w.replies > 0);
  return (
    <div className="space-y-4">
      <p className="text-sm text-pretty" role="status">
        {progressSentence(p)}
      </p>
      {has ? (
        <ChartView title={t("progress.chart")} chart={progressChart(p)} fill />
      ) : (
        <p className="text-sm text-muted-foreground">{t("progress.nothingToDraw")}</p>
      )}
      {marks.length > 0 && (
        <section aria-label={t("progress.byWeek")} className="space-y-1">
          <h3 className="text-sm font-medium">{t("progress.changed")}</h3>
          <ul className="m-0 list-none space-y-0.5 p-0 text-xs text-muted-foreground">
            {marks.map((w) => (
              <li key={w.start}>
                {t("progress.weekOf", { date: weekLabel(w.start) })}{" "}
                {[
                  w.started && t("progress.started", { count: w.started }),
                  w.kept && t("progress.kept", { count: w.kept }),
                  w.dropped && t("progress.dropped", { count: w.dropped }),
                ]
                  .filter(Boolean)
                  .join(", ")}
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="text-xs text-pretty text-muted-foreground">
        {t("progress.totals", {
          trial: p.lessons.trial,
          kept: p.lessons.kept,
          dropped: p.lessons.dropped,
        })}
        {p.lessons.waiting ? t("progress.waiting", { number: p.lessons.waiting }) : ""}
        {t("progress.note")}
      </p>
    </div>
  );
}
