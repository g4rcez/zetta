import { t } from "@/i18n";

import type { RoutineCounts } from "../routines/routines-api";
import { relativeTime } from "../shared/relative-time";

/**
 * The one-sentence state of the page: what is running, what needs a person, and what comes next. The counts come from the server,
 * over every routine, so a long list does not shrink them to one page.
 */
export function summarize(counts: RoutineCounts, now: number, locale?: string) {
  const { total, running, needsAttention, next } = counts;
  const parts: string[] = [];
  if (running) parts.push(t("studio:routine.runningNow", { count: running }));
  if (needsAttention) parts.push(t("studio:routine.attention", { count: needsAttention }));
  if (next)
    parts.push(
      t("studio:routine.next", {
        title: next.title,
        when: relativeTime(next.nextRunAt, now, locale),
      }),
    );
  return parts.length ? parts.join(" · ") : total ? t("studio:routine.idle") : "";
}
