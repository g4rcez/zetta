import { ActionHint } from "@/components/action-hint";
import { Link } from "@tanstack/react-router";
import { TrashIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "@/lib/notify";
import { Button, Checkbox, Input } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { Markdown } from "../chat/markdown";
import { relativeTime } from "../shared/relative-time";
import { Badge } from "../shared/ui";
import { FollowUpChip } from "./task-badges";
import { followUpView } from "./task-steps";
import {
  taskKeys,
  tasksApi,
  tasksQueries,
  type Task,
  type TaskItem,
  type TaskStatus,
} from "./tasks-api";

/**
 * The steps of a task as a checklist. A bot writes its plan here (zetta:task with subtasks) and ticks the steps as it works; a person can
 * tick, add and remove steps too. A write changes the cache of the steps, so a tick shows at once and a failed write puts it back.
 */
export function TaskSteps({ task, steps }: { task: Pick<Task, "id">; steps: TaskItem[] }) {
  const { t } = useTranslation(["tasks"]);
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const key = tasksQueries.steps(task.id).queryKey;
  const settle = () => void qc.invalidateQueries({ queryKey: taskKeys.all });
  const fail = (e: unknown) => toast.error(errorMessage(e));
  const setStatus = (id: string, status: TaskStatus) => {
    const before = qc.getQueryData(key);
    qc.setQueryData(key, (all) => all?.map((row) => (row.id === id ? { ...row, status } : row)));
    tasksApi
      .move(id, status)
      .catch((e) => {
        qc.setQueryData(key, before);
        fail(e);
      })
      .finally(settle);
  };
  const add = () => {
    const value = title.trim();
    if (!value) return;
    setTitle("");
    tasksApi
      .create(value, undefined, task.id)
      .catch((e) => {
        setTitle(value);
        fail(e);
      })
      .finally(settle);
  };
  const remove = (id: string) => {
    const before = qc.getQueryData(key);
    qc.setQueryData(key, (all) => all?.filter((row) => row.id !== id));
    tasksApi
      .remove(id)
      .catch((e) => {
        qc.setQueryData(key, before);
        fail(e);
      })
      .finally(settle);
  };
  const done = steps.filter((s) => s.status === "done").length;
  return (
    <section aria-label={t("steps.title")} className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium">{t("steps.title")}</h2>
        {steps.length > 0 && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("steps.done", { done, total: steps.length })}
          </span>
        )}
      </div>
      {steps.length === 0 && <p className="text-sm text-muted-foreground">{t("steps.empty")}</p>}
      <ul className="flex flex-col divide-y rounded-lg border">
        {steps.map((s) => (
          <li key={s.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
            <Checkbox
              checked={s.status === "done"}
              onChange={(e) => setStatus(s.id, e.target.checked ? "done" : "backlog")}
              container="min-w-0 flex-1"
            >
              <span className={s.status === "done" ? "text-muted-foreground line-through" : ""}>
                {s.title}
              </span>
            </Checkbox>
            <ActionHint label={t("steps.remove", { title: s.title })}>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("steps.remove", { title: s.title })}

                onClick={() => remove(s.id)}
              >
                <TrashIcon aria-hidden className="size-4" />
              </Button>
            </ActionHint>
          </li>
        ))}
      </ul>
      <Input
        hiddenLabel
        title={t("steps.newStep")}
        size="small"
        placeholder={t("steps.placeholder")}
        maxLength={200}
        container="w-full"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          add();
        }}
      />
    </section>
  );
}

/**
 * Whether the server calls the bot back about this task, and the bot's own note on where it stopped. "Following": the bot is called back
 * while the task is open. "Paused": the server stopped (no progress, failures, the check cap, or Stop) and says why; Resume starts again.
 */
export function TaskFollowUp({
  task,
  now = Date.now(),
  onFollowUp,
}: {
  task: Pick<
    Task,
    | "status"
    | "botId"
    | "conversationId"
    | "followUp"
    | "followUpReason"
    | "nextCheckAt"
    | "progress"
  >;
  now?: number;
  onFollowUp: (to: "auto" | "off") => void;
}) {
  const { t } = useTranslation(["tasks"]);
  const view = followUpView(task);
  const open = task.status === "backlog" || task.status === "in_progress";
  // Only a task a bot took on can be followed: the server needs its bot and chat to call back.
  const followable = open && !!task.botId && !!task.conversationId;
  if (!view && !task.progress && !followable) return null;
  return (
    <section aria-label={t("followUp.title")} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium">{t("followUp.title")}</h2>
        <FollowUpChip task={task} />
      </div>
      {task.followUp === "auto" && view && (
        <p className="text-sm text-muted-foreground">
          {t("followUp.calledBack")}
          {task.nextCheckAt
            ? ` ${t("followUp.nextCheck", { when: relativeTime(task.nextCheckAt, now) })}`
            : ""}
          {task.followUpReason ? ` ${task.followUpReason}.` : ""}
        </p>
      )}
      {task.followUp === "paused" && (
        <p className="text-sm text-muted-foreground">
          {task.followUpReason
            ? t("followUp.noLongerCalledBecause", { reason: task.followUpReason })
            : t("followUp.noLongerCalled")}
        </p>
      )}
      {task.followUp === "off" && followable && (
        <p className="text-sm text-muted-foreground">{t("followUp.nobody")}</p>
      )}
      {open && task.followUp === "auto" && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          onClick={() => onFollowUp("off")}
        >
          {t("followUp.stop")}
        </Button>
      )}
      {open && task.followUp === "paused" && (
        <Button type="button" size="sm" className="self-start" onClick={() => onFollowUp("auto")}>
          {t("followUp.resume")}
        </Button>
      )}
      {task.followUp === "off" && followable && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          onClick={() => onFollowUp("auto")}
        >
          {t("followUp.start")}
        </Button>
      )}
      {task.progress && (
        <div className="flex flex-col gap-1 rounded-lg border bg-muted/30 p-3">
          <Badge>{t("followUp.progressNote")}</Badge>
          <div className="text-sm">
            <Markdown source={task.progress} />
          </div>
        </div>
      )}
    </section>
  );
}

/** A step names the task it belongs to; the link goes back to it. */
export function StepOf({ parentId }: { parentId: string }) {
  const { t } = useTranslation(["tasks"]);
  return (
    <p className="text-sm text-muted-foreground">
      <Trans
        t={t}
        i18nKey="steps.stepOf"
        components={{
          task: <Link to="/tasks/$taskId" params={{ taskId: parentId }} className="underline" />,
        }}
      />
    </p>
  );
}
