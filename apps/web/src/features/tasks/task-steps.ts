import { t as translate } from "@/i18n";
import type { TaskSummary } from "./tasks-api";

/**
 * Steps (subtasks) of a task. The server counts them for the board's "3/5" chip (`subtaskCount`), and lists them for the checklist
 * of the task view (`?parentTaskId=`).
 */
export type StepCount = { done: number; total: number };

export type FollowUpView = { label: string; tone: "info" | "warning"; detail: string };
/** How a task's follow-up shows: nothing when nobody follows it, "Following" while the bot is called back, "Paused" with the reason. */
export function followUpView(
  t: Pick<TaskSummary, "followUp" | "followUpReason" | "status">,
): FollowUpView | null {
  if (t.followUp === "paused")
    return {
      label: translate("tasks:followUp.paused"),
      tone: "warning",
      detail: t.followUpReason ?? "",
    };
  if (t.followUp === "auto" && (t.status === "backlog" || t.status === "in_progress"))
    return {
      label: translate("tasks:followUp.following"),
      tone: "info",
      detail: t.followUpReason ?? "",
    };
  return null;
}
