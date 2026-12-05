import {
  WarningIcon,
  CheckCircleIcon,
  CircleIcon,
  CircleNotchIcon,
  ChatIcon,
  DevicesIcon,
  WrenchIcon,
  type Icon,
} from "@phosphor-icons/react";

import { cn } from "@zetta/ui/lib/utils";
import { BotIdentity } from "@/components/bot-identity";
import { Drawer } from "@/components/drawer";
import { LoadMore } from "@/components/load-more";
import { useTranslation } from "@/i18n";
import { Response } from "../chat/response";
import type { DiscussionTurn, RoomTask, RoomTurn, TurnStep } from "./discussions-api";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatTime, type TimeFormat } from "@/features/preferences/time-format";

const ICON: Record<TurnStep["kind"], Icon> = {
  activity: CircleNotchIcon,
  computer: DevicesIcon,
  tool: WrenchIcon,
  post: ChatIcon,
  report: CheckCircleIcon,
  error: WarningIcon,
};
const TURN_KEY = {
  queued: "discussions:steps.state.queued",
  awaiting_approval: "discussions:steps.state.awaitingApproval",
  running: "discussions:steps.state.running",
  done: "discussions:steps.state.done",
  failed: "discussions:steps.state.failed",
  skipped: "discussions:steps.state.skipped",
  interrupted: "discussions:steps.state.interrupted",
  cancelled: "discussions:steps.state.cancelled",
} as const satisfies Record<DiscussionTurn["status"], string>;
const TASK_STATUS_KEY = {
  backlog: "discussions:steps.taskStatus.backlog",
  in_progress: "discussions:steps.taskStatus.inProgress",
  blocked: "discussions:steps.taskStatus.blocked",
  review: "discussions:steps.taskStatus.review",
  done: "discussions:steps.taskStatus.done",
} as const satisfies Record<RoomTask["status"], string>;
const TASK_CLASS: Record<RoomTask["status"], string> = {
  backlog: "bg-muted text-muted-foreground",
  in_progress: "bg-info/15 text-info",
  blocked: "bg-destructive/15 text-destructive",
  review: "bg-warn/15 text-warn",
  done: "bg-success/15 text-success",
};
const time = (iso: string, f: TimeFormat) =>
  formatTime(iso, f, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const seconds = (a: string, b: string | null) =>
  b ? Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000)) : undefined;

/** The next page of one of the room's lists. */
type Older = { hasMore: boolean; loading: boolean; load: () => void };

/** What one bot did in the room: a timeline per turn (oldest turn first) and the tasks it owns. */
export function StepsDrawer({
  bot,
  role,
  turns,
  tasks,
  olderTurns,
  moreTasks,
  onClose,
}: {
  bot: Parameters<typeof BotIdentity>[0]["bot"];
  role: string;
  turns: RoomTurn[];
  tasks: RoomTask[];
  /** The room's turns and tasks come a page at a time, this bot's among them. */
  olderTurns?: Older;
  moreTasks?: Older;
  onClose: () => void;
}) {
  const { t } = useTranslation(["discussions"]);
  const tf = useTimeFormat();
  return (
    <Drawer
      open
      onClose={onClose}
      title={<BotIdentity bot={bot} size={40} sub={role} />}
      description={role || t("steps.description")}
    >
      <div className="space-y-6">
        <section aria-label={t("steps.tasks")} className="space-y-2">
          <h3 className="text-xs font-semibold uppercase text-muted-foreground">
            {t("steps.tasks")}
          </h3>
          {tasks.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("steps.noTasks")}</p>
          ) : (
            <ul className="space-y-1">
              {tasks.map((task) => (
                <li
                  key={task.id}
                  className="flex items-center justify-between gap-2 rounded border px-2 py-1 text-sm"
                >
                  <span className="truncate">{task.title}</span>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium",
                      TASK_CLASS[task.status],
                    )}
                  >
                    {t(TASK_STATUS_KEY[task.status])}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {moreTasks?.hasMore && (
            <LoadMore hasMore trigger="press" loading={moreTasks.loading} onMore={moreTasks.load} />
          )}
        </section>
        {olderTurns?.hasMore && (
          <LoadMore
            hasMore
            trigger="press"
            label={t("steps.older")}
            loading={olderTurns.loading}
            onMore={olderTurns.load}
          />
        )}
        {turns.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("steps.notWorked")}</p>
        )}
        {[...turns].reverse().map((turn, i) => {
          const took = seconds(turn.createdAt, turn.finishedAt);
          return (
            <section
              key={turn.id}
              aria-label={t("steps.turn", { number: i + 1 })}
              className="space-y-2"
            >
              <h3 className="flex items-center justify-between text-xs font-semibold uppercase text-muted-foreground">
                <span>
                  {t("steps.turnStatus", { number: i + 1, status: t(TURN_KEY[turn.status]) })}
                </span>
                {took !== undefined && (
                  <span className="font-normal normal-case">
                    {t("steps.seconds", { seconds: took })}
                  </span>
                )}
              </h3>
              {turn.steps.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("steps.none")}</p>
              ) : (
                <ol className="relative space-y-3 border-l pl-5">
                  {turn.steps.map((s, j) => {
                    const Icon = ICON[s.kind] ?? CircleIcon;
                    return (
                      <li key={j} className="relative text-sm">
                        <span
                          className={cn(
                            "absolute -left-[1.85rem] grid size-5 place-items-center rounded-full border bg-background",
                            s.kind === "error" && "text-destructive",
                          )}
                        >
                          <Icon className="size-3" aria-hidden="true" />
                        </span>
                        <p className="flex items-baseline justify-between gap-2">
                          <span className="font-medium">{s.label}</span>
                          <time className="shrink-0 text-xs text-muted-foreground" dateTime={s.at}>
                            {time(s.at, tf)}
                          </time>
                        </p>
                        {s.detail &&
                          (s.kind === "post" ? (
                            <Response text={s.detail} className="mt-1 text-muted-foreground" />
                          ) : (
                            <p className="mt-1 break-words text-xs text-muted-foreground">
                              {s.detail}
                            </p>
                          ))}
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          );
        })}
      </div>
    </Drawer>
  );
}
