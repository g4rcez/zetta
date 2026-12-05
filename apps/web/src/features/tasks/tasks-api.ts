import { queryOptions } from "@tanstack/react-query";
import { mentionsExcerpt, TASK_EXCERPT_CHARS } from "@zetta/core/mentions";
import { PAGE_LIMIT_MAX } from "@zetta/core/page";

import { callPage, pageInfiniteOptions, withQuery, type PageParams } from "@/lib/page";
import { call } from "../chat/chat-client";
import type { StepCount } from "./task-steps";

export const TASK_COLUMNS = [
  { status: "backlog", labelKey: "tasks:status.backlog" },
  { status: "in_progress", labelKey: "tasks:status.inProgress" },
  { status: "blocked", labelKey: "tasks:status.blocked" },
  { status: "review", labelKey: "tasks:status.review" },
  { status: "done", labelKey: "tasks:status.done" },
] as const;
export type TaskStatus = (typeof TASK_COLUMNS)[number]["status"];
export const TASK_PRIORITIES = [
  { priority: "none", labelKey: "tasks:priority.none" },
  { priority: "low", labelKey: "tasks:priority.low" },
  { priority: "medium", labelKey: "tasks:priority.medium" },
  { priority: "high", labelKey: "tasks:priority.high" },
  { priority: "urgent", labelKey: "tasks:priority.urgent" },
] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number]["priority"];
/** Whether the server calls the bot back while the task is open: "auto" it does, "paused" it stopped (see `followUpReason`), "off" nobody follows it. */
export type TaskFollowUp = "auto" | "paused" | "off";
export type Task = {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  labels: string[];
  ownerUserId: string;
  /** "person": a bot asked `assigneeUserId` for something, and `botId` is the bot that asked. */
  assignee: "bot" | "person";
  assigneeUserId: string | null;
  assigneeName: string | null;
  /** The assignee's job title, else the title of their company-chart seat; empty when neither is written. */
  assigneeTitle?: string;
  botId: string | null;
  conversationId: string | null;
  /** Set on a step: the task it belongs to. The board lists tasks only; a task's steps have a list of their own. */
  parentTaskId: string | null;
  /** The project the task is filed under, or null. A step has its task's. */
  projectId: string | null;
  /** The bot's note on what is done, where it stopped and what comes next. */
  progress: string;
  followUp: TaskFollowUp;
  followUpReason: string | null;
  nextCheckAt: string | null;
  checks: number;
  createdAt: string;
  updatedAt: string;
};

/**
 * A task as the board's list holds it: the start of the description (`excerpt`) in place of all of it. The type has no `description`
 * on purpose, so the cut text can never be taken for it and saved back.
 */
export type TaskSummary = Omit<Task, "description"> & { excerpt: string };
/** A whole task as the list keeps it, for what a write answers. */
export function toSummary({ description, ...task }: Task): TaskSummary {
  return { ...task, excerpt: mentionsExcerpt(description, TASK_EXCERPT_CHARS) };
}

/** One row of the board's list. */
export type TaskItem = TaskSummary & { subtaskCount: StepCount };
/**
 * The board's numbers. `total` and `open` (not Done) count every task; the rest of the counts only those that pass the filters.
 * `byOwner` is keyed and ordered as the columns of the board grouped by assignee.
 */
export type TaskBoardSummary = {
  total: number;
  matching: number;
  open: number;
  byStatus: Partial<Record<TaskStatus, number>>;
  byOwner: Record<string, number>;
  ownerNames: Record<string, string>;
  labels: string[];
};

export const tasksApi = {
  get: (id: string) => call<{ task: Task }>(`/api/tasks/${id}`).then((r) => r.task),
  summary: (params: PageParams = {}) =>
    call<TaskBoardSummary>(withQuery("/api/tasks/summary", params)),
  /** A task has at most 30 steps, so one page holds them all. */
  steps: (id: string) =>
    callPage<TaskItem>("/api/tasks", { parentTaskId: id, limit: PAGE_LIMIT_MAX }).then(
      (r) => r.items,
    ),
  create: (title: string, status?: TaskStatus, parentTaskId?: string) =>
    call<{ task: Task }>("/api/tasks", "POST", { title, status, parentTaskId }).then((r) => r.task),
  move: (id: string, status: TaskStatus) =>
    call<{ task: Task }>(`/api/tasks/${id}`, "PATCH", { status }).then((r) => r.task),
  update: (
    id: string,
    patch: {
      title?: string;
      description?: string;
      priority?: TaskPriority;
      labels?: string[];
      /** "auto" resumes a paused follow-up; "off" stops it. */
      followUp?: "auto" | "off";
      /** Files the task (and its steps) under this project; null takes it out. */
      projectId?: string | null;
    },
  ) => call<{ task: Task }>(`/api/tasks/${id}`, "PATCH", patch).then((r) => r.task),
  /** The person a task is assigned to says it cannot go on, and what is in the way. Their manager is told. */
  block: (id: string, reason: string) =>
    call<{ task: Task }>(`/api/tasks/${id}`, "PATCH", { status: "blocked", progress: reason }).then(
      (r) => r.task,
    ),
  /** The owner writes to whoever does the task. The answer says where the words went. */
  tell: (id: string, text: string) =>
    call<{ done: string }>(`/api/tasks/${id}/tell`, "POST", { text }),
  remove: (id: string) => call(`/api/tasks/${id}`, "DELETE"),
};

/** Every key starts with `["tasks"]`, which the live channel refetches. */
export const taskKeys = {
  all: ["tasks"] as const,
  lists: ["tasks", "list"] as const,
  summaries: ["tasks", "summary"] as const,
};

export const tasksQueries = {
  /**
   * One column of the board. `filters` are the page's and `group` names the column; `column` is what narrows the list to it
   * (a status or an owner).
   */
  column: (filters: PageParams, group: string, column: PageParams) =>
    pageInfiniteOptions<TaskItem>([...taskKeys.lists, filters, group], "/api/tasks", {
      ...filters,
      ...column,
    }),
  summary: (filters: PageParams = {}) =>
    queryOptions({
      queryKey: [...taskKeys.summaries, filters],
      queryFn: () => tasksApi.summary(filters),
    }),
  steps: (id: string) =>
    queryOptions({ queryKey: ["tasks", "steps", id], queryFn: () => tasksApi.steps(id) }),
  detail: (id: string) =>
    queryOptions({ queryKey: ["tasks", id], queryFn: () => tasksApi.get(id) }),
};
