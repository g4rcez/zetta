import { Link } from "@tanstack/react-router";
import {
  CheckCircleIcon,
  CircleNotchIcon,
  HandIcon,
  LightbulbIcon,
  MoonIcon,
  WarningOctagonIcon,
  type Icon,
} from "@phosphor-icons/react";
import { cn } from "@zetta/ui/lib/utils";

import { useBotStatus } from "../features/bots/status";
import { DisconnectedMark } from "./disconnected-mark";
import type { BotStatus } from "../features/chat/chat-client";
import { useTranslation } from "@/i18n";

/**
 * Green = online (idle or busy), amber = a person is needed (the only use of amber, see DESIGN.md "The Attention Rule"),
 * red = fatal, grey = offline. Color never carries the meaning alone: every status also has an icon and a label.
 */
export const BOT_STATUS = {
  available: {
    dot: "bg-success",
    text: "text-success",
    Icon: CheckCircleIcon,
    labelKey: "shell:botStatus.available",
  },
  working: {
    dot: "bg-success motion-safe:animate-pulse",
    text: "text-success",
    Icon: CircleNotchIcon,
    labelKey: "shell:botStatus.working",
  },
  planning: {
    dot: "bg-success motion-safe:animate-pulse",
    text: "text-success",
    Icon: LightbulbIcon,
    labelKey: "shell:botStatus.planning",
  },
  pending: {
    dot: "bg-warn",
    text: "text-warn",
    Icon: HandIcon,
    labelKey: "shell:botStatus.pending",
  },
  error: {
    dot: "bg-destructive",
    text: "text-destructive",
    Icon: WarningOctagonIcon,
    labelKey: "shell:botStatus.error",
  },
  offline: {
    dot: "bg-muted-foreground/50",
    text: "text-muted-foreground",
    Icon: MoonIcon,
    labelKey: "shell:botStatus.offline",
  },
} as const satisfies Record<BotStatus, { dot: string; text: string; Icon: Icon; labelKey: string }>;

/** The corner dot for a `BotAvatar` badge. Nothing is drawn until the first status arrives. */
export function BotStatusDot({ botId, className }: { botId: string; className?: string }) {
  const { t } = useTranslation(["shell"]);
  const entry = useBotStatus(botId);
  if (!entry) return null;
  if (entry.signIn) return <DisconnectedMark />;
  const { dot, labelKey } = BOT_STATUS[entry.status];
  const label = t(labelKey);
  return (
    <span
      role="img"
      aria-label={t("botStatus.name", { status: label })}
      title={`${label}: ${entry.reason}`}
      className={cn("size-2.5 rounded-full border-2 border-sidebar", dot, className)}
    />
  );
}

/** Icon + label for places with room (the chat header). The reason is the tooltip. */
export function BotStatusLabel({ botId, className }: { botId: string; className?: string }) {
  const { t } = useTranslation(["shell"]);
  const entry = useBotStatus(botId);
  if (!entry) return null;
  const { text, Icon, labelKey } = BOT_STATUS[entry.status];
  return (
    <span
      title={entry.reason}
      className={cn("label-mono inline-flex shrink-0 items-center gap-1", text, className)}
    >
      <Icon aria-hidden="true" className="size-3.5" weight="bold" />
      {t(labelKey)}
    </span>
  );
}

/**
 * The task the bot is on, as a link to it: its title and how many steps are done. Nothing is drawn for a bot without an open task.
 */
export function BotCurrentTask({ botId, className }: { botId: string; className?: string }) {
  const { t } = useTranslation(["shell"]);
  const task = useBotStatus(botId)?.task;
  if (!task) return null;
  const steps =
    task.stepsTotal > 0
      ? t("botStatus.steps", { done: task.stepsDone, count: task.stepsTotal })
      : undefined;
  return (
    <Link
      to="/tasks/$taskId"
      params={{ taskId: task.id }}
      title={steps ? `${task.title} (${steps})` : task.title}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
        className,
      )}
    >
      <span className="truncate">{task.title}</span>
      {steps && <span className="shrink-0 tabular-nums">{steps}</span>}
    </Link>
  );
}
