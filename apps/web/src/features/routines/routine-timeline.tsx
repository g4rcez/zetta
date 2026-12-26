import { Alert } from "@g4rcez/components/alert";
import { ActionHint } from "@/components/action-hint";
import { Button } from "@/components/ui";
import { Link } from "@tanstack/react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { t, useTranslation } from "@/i18n";
import { pollEvery } from "@/lib/query-policy";
import { Badge } from "../shared/ui";
import { useNow } from "../updates/use-now";
import { call } from "../chat/chat-client";
import { layoutTimeline, type TimelineRun } from "./timeline-layout";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatTime, type TimeFormat } from "@/features/preferences/time-format";

const HOUR = 3600_000;
const CLOCK_MS = 5000;
const NO_RUNS: TimelineRun[] = [];
const WINDOWS = [3, 12, 24] as const;
const BAR: Record<TimelineRun["status"], string> = {
  running: "bg-primary animate-pulse",
  succeeded: "bg-success",
  failed: "bg-destructive",
  blocked: "bg-warn",
  skipped: "bg-muted-foreground/50",
  interrupted: "bg-warn",
};
const STATUS_KEY = {
  running: "routines:timeline.status.running",
  succeeded: "routines:timeline.status.succeeded",
  failed: "routines:timeline.status.failed",
  skipped: "routines:timeline.status.skipped",
  blocked: "routines:timeline.status.blocked",
  interrupted: "routines:timeline.status.interrupted",
} as const satisfies Record<TimelineRun["status"], string>;
const time = (iso: string, f: TimeFormat) => formatTime(iso, f);
const elapsed = (from: string, now: number) => {
  const s = Math.max(0, Math.round((now - new Date(from).getTime()) / 1000));
  return s < 60
    ? t("routines:duration.seconds", { seconds: s })
    : t("routines:duration.minutesSeconds", { minutes: Math.floor(s / 60), seconds: s % 60 });
};

function ChatLink({ run }: { run: TimelineRun }) {
  const { t } = useTranslation(["routines"]);
  return run.conversationId ? (
    <Link
      className="text-xs underline"
      to="/chat/{-$chatId}"
      params={{ chatId: run.conversationId }}
    >
      {t("timeline.openChat")}
    </Link>
  ) : (
    <span className="text-xs text-muted-foreground">{t("timeline.noChat")}</span>
  );
}

/** Live timeline of routine runs: running ones pulse up to now and link to their chat. Refreshes every few seconds. */
export function RoutineTimeline({
  hours,
  onHours,
}: {
  /** The window in hours, from the address. */
  hours: (typeof WINDOWS)[number];
  onHours: (h: (typeof WINDOWS)[number]) => void;
}) {
  const { t } = useTranslation(["routines"]);
  const tf = useTimeFormat();
  const setHours = onHours;
  // The window ends "now" when the request runs, so the key holds the window size only; `at` is that moment.
  const query = useQuery({
    queryKey: ["routines", "timeline", { hours }],
    queryFn: async () => {
      const at = Date.now();
      const r = await call<{ runs: TimelineRun[] }>("/api/routines/timeline", "POST", {
        from: new Date(at - hours * HOUR).toISOString(),
        to: new Date(at).toISOString(),
      });
      return { runs: r.runs, at };
    },
    // The server says when a run starts or ends: with the live channel open the poll is only a safety net.
    refetchInterval: () => pollEvery(CLOCK_MS, CLOCK_MS, false),
    placeholderData: keepPreviousData,
  });
  const runs = query.data?.runs ?? NO_RUNS;
  // The window and the running bars move on by themselves between two answers.
  const now = Math.max(useNow(CLOCK_MS), query.data?.at ?? 0);
  const error = query.error ? t("timeline.loadError") : undefined;
  const to = now,
    from = now - hours * HOUR;
  const lanes = useMemo(() => layoutTimeline(runs, from, to, now), [runs, from, to, now]);
  const running = runs.filter((r) => r.status === "running");
  // Fewer labels on longer windows, and the first and last pinned to the edges so none spills out of the track.
  const step = hours <= 3 ? 1 : hours <= 12 ? 2 : 4;
  const ticks = Array.from({ length: Math.floor(hours / step) + 1 }, (_, i) => ({
    at: from + i * step * HOUR,
    pct: ((i * step) / hours) * 100,
  }));
  return (
    <section aria-label={t("timeline.label")} className="space-y-4 rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold tracking-tight">{t("timeline.title")}</h3>
        <div role="group" aria-label={t("timeline.window")} className="flex gap-1">
          {WINDOWS.map((w) => (
            <Button
              key={w}
              type="button"
              size="xs"
              variant={hours === w ? "default" : "outline"}
              aria-pressed={hours === w}
              onClick={() => setHours(w)}
            >
              {t("timeline.last", { hours: w })}
            </Button>
          ))}
        </div>
      </div>
      {error && <Alert theme="danger">{error}</Alert>}
      <div aria-live="polite">
        <h4 className="mb-1 text-sm font-medium">
          {t("timeline.runningNow")}{" "}
          <span className="tabular-nums text-muted-foreground">{running.length}</span>
        </h4>
        {running.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("timeline.noneRunning")}</p>
        )}
        <ul className="space-y-1 text-sm">
          {running.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2">
              <Badge tone="success">{t("timeline.running")}</Badge>
              <span className="min-w-0 break-words font-medium">{r.title}</span>
              <span className="text-xs tabular-nums text-muted-foreground">
                {t("timeline.since", { time: time(r.startedAt, tf) })} · {elapsed(r.startedAt, now)}
              </span>
              <ChatLink run={r} />
            </li>
          ))}
        </ul>
      </div>
      {lanes.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("timeline.noRuns", { hours })}</p>
      ) : (
        <div className="space-y-1">
          <div
            className="relative ml-0 h-4 whitespace-nowrap text-xs tabular-nums text-muted-foreground sm:ml-48"
            aria-hidden
          >
            {ticks.map((tick, i) => (
              <span
                key={tick.at}
                className={`absolute ${i === 0 ? "" : i === ticks.length - 1 && tick.pct >= 99 ? "-translate-x-full" : "-translate-x-1/2"}`}
                style={{ left: `${tick.pct}%` }}
              >
                {formatTime(tick.at, tf)}
              </span>
            ))}
          </div>
          {lanes.map((lane) => (
            <div
              key={lane.routineId}
              className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-0"
            >
              <p className="truncate text-xs sm:w-48 sm:pr-2" title={lane.title}>
                {lane.title}
              </p>
              <div className="relative h-6 flex-1 rounded bg-muted/40">
                {lane.bars.map(({ run, left, width }) => {
                  const label = t("timeline.bar", {
                    title: run.title,
                    status: t(STATUS_KEY[run.status]),
                    time: time(run.startedAt, tf),
                  });
                  const cls = `absolute top-1 h-4 rounded-sm ${BAR[run.status]}`;
                  const style = {
                    left: `${Math.min(left, 99.2)}%`,
                    width: `${Math.min(width, 100 - left)}%`,
                  };
                  return run.conversationId ? (
                    <ActionHint label={t("timeline.barOpen", { label })}>
                      <Link
                        key={run.id}
                        to="/chat/{-$chatId}"
                        params={{ chatId: run.conversationId }}
                        className={cls}
                        style={style}
                        aria-label={t("timeline.barOpen", { label })}
                      />
                    </ActionHint>
                  ) : (
                    <span
                      key={run.id}
                      className={cls}
                      style={style}
                      title={label}
                      role="img"
                      aria-label={label}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
