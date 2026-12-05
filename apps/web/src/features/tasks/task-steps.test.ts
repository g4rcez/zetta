import { describe, expect, test } from "bun:test";
import { followUpView } from "./task-steps";
import type { TaskSummary } from "./tasks-api";

const task = (over: Partial<TaskSummary> & Pick<TaskSummary, "id" | "title">): TaskSummary => ({
  excerpt: "",
  status: "backlog",
  priority: "none",
  labels: [],
  ownerUserId: "owner",
  assignee: "bot",
  assigneeUserId: null,
  assigneeName: null,
  botId: null,
  conversationId: null,
  parentTaskId: null,
  projectId: null,
  progress: "",
  followUp: "off",
  followUpReason: null,
  nextCheckAt: null,
  checks: 0,
  createdAt: "2026-11-01T12:00:00.000Z",
  updatedAt: "2026-11-01T12:00:00.000Z",
  ...over,
});

describe("how a follow-up shows", () => {
  test("nothing when nobody follows the task", () => {
    expect(followUpView(task({ id: "a", title: "a" }))).toBeNull();
  });
  test("following while the task is open, and not once it is done or waits for a person", () => {
    const followed = { followUp: "auto" as const };
    expect(followUpView(task({ id: "a", title: "a", ...followed }))).toMatchObject({
      label: "Following",
      tone: "info",
    });
    expect(followUpView(task({ id: "a", title: "a", ...followed, status: "done" }))).toBeNull();
    expect(followUpView(task({ id: "a", title: "a", ...followed, status: "blocked" }))).toBeNull();
  });
  test("paused shows the reason", () => {
    expect(
      followUpView(
        task({ id: "a", title: "a", followUp: "paused", followUpReason: "stopped by you" }),
      ),
    ).toEqual({ label: "Paused", tone: "warning", detail: "stopped by you" });
  });
});
