import { describe, expect, test } from "bun:test";

import { CHAT_COMMANDS, COMMAND_NAMES } from "@zetta/core/chat-commands";
import { parseCommand, type Action } from "./parse";

const now = new Date("2026-12-04T12:00:00Z");
const opts = { timezone: "America/Sao_Paulo", now };
const run = (text: string, o = opts) => parseCommand(text, o);
const action = (text: string, o = opts): Action => {
  const r = run(text, o);
  if (!r?.ok) throw new Error(`${text}: ${r?.ok === false ? r.problem : "not a command"}`);
  return r.command.action;
};
const problem = (text: string) => {
  const r = run(text);
  return r && !r.ok ? r.problem : undefined;
};
const args = (text: string, o = opts) => {
  const a = action(text, o);
  return a.do === "call" ? (a.call.args as Record<string, unknown>) : undefined;
};

describe("parseCommand", () => {
  test("ordinary text is not a command", () => {
    expect(run("hello /task")).toBeUndefined();
    expect(run("/browse https://example.com")).toBeUndefined();
  });

  test("every example of the registry reads, so a hint never shows a wrong shape", () => {
    expect(CHAT_COMMANDS.length).toBe(COMMAND_NAMES.length);
    for (const c of CHAT_COMMANDS.filter((x) => x.runner === "server"))
      expect({ name: c.name, problem: problem(c.example) }).toEqual({
        name: c.name,
        problem: undefined,
      });
  });

  test("tasks", () => {
    expect(action("/task Review the PR")).toEqual({ do: "task", title: "Review the PR" });
    expect(args("/delegate Draft notes")).toEqual({ action: "add", title: "Draft notes" });
    expect(action("/done Review the PR")).toEqual({ do: "done", title: "Review the PR" });
    expect(action("/tasks")).toEqual({ do: "tasks" });
    expect(problem("/task")).toContain("what the task is");
    expect(problem("/tasks now")).toContain("takes nothing");
  });

  test("a reminder is read on the person's clock", () => {
    // 9am in São Paulo (UTC-3) is 12:00 UTC the next day.
    expect(args("/remind tomorrow 9am Call Ana")).toMatchObject({
      kind: "reminder",
      title: "Call Ana",
      start: "2026-12-05T12:00:00.000Z",
      remindAt: "2026-12-05T12:00:00.000Z",
      timezone: "America/Sao_Paulo",
    });
    expect(args("/remind tomorrow 9am to call Ana", { ...opts, timezone: "UTC" })).toMatchObject({
      title: "call Ana",
      start: "2026-12-05T09:00:00.000Z",
    });
    expect(args("/remind in 2 hours stretch")).toMatchObject({
      title: "stretch",
      start: "2026-12-04T14:00:00.000Z",
    });
  });

  test("a reminder after a daylight-saving change keeps the clock time", () => {
    expect(
      args("/remind March 30 2027 at 9am Pay rent", { timezone: "Europe/Lisbon", now }),
    ).toMatchObject({ start: "2027-03-30T08:00:00.000Z" });
  });

  test("a reminder without a time, a subject or a future is refused", () => {
    expect(problem("/remind Call Ana")).toContain("Start with when");
    expect(problem("/remind tomorrow Call Ana")).toContain("Add a time");
    expect(problem("/remind tomorrow 9am")).toContain("what to remind");
    expect(problem("/remind December 1 2020 9am old")).toContain("passed");
  });

  test("routines", () => {
    expect(args("/routine every day 8am | Summarize my mail | briefly")).toMatchObject({
      action: "create",
      title: "Summarize my mail | briefly",
      prompt: "Summarize my mail | briefly",
      when: "every day 8am",
      timezone: "America/Sao_Paulo",
    });
    expect(problem("/routine every day 8am")).toContain("then |");
    expect(problem("/routine whenever | x")).toBeDefined();
  });

  test("memory: add saves, search and bare words look", () => {
    expect(action("/memory add Deploys are on Fridays")).toEqual({
      do: "remember",
      text: "Deploys are on Fridays",
    });
    expect(action("/memory search deploys")).toEqual({ do: "recall", query: "deploys" });
    expect(action("/memory deploys")).toEqual({ do: "recall", query: "deploys" });
    expect(problem("/memory add")).toContain("what to remember");
  });

  test("polls and goals", () => {
    expect(args("/poll Lunch? | Pizza | Sushi")).toMatchObject({
      action: "create",
      question: "Lunch?",
      options: ["Pizza", "Sushi"],
      mode: "single",
    });
    expect(problem("/poll Lunch? | Pizza")).toContain("options");
    expect(args("/goal Inbox zero | no unread mail")).toEqual({
      goal: "Inbox zero",
      done_when: "no unread mail",
    });
    expect(action("/goal stop")).toEqual({ do: "goal-stop" });
  });

  test("plugin tools", () => {
    expect(args('/tool github.list_issues {"repo":"acme/app"}')).toMatchObject({
      plugin: "github",
      tool: "list_issues",
      args: { repo: "acme/app" },
    });
    expect(args("/tool todo.items.list")).toMatchObject({ tool: "items.list", args: {} });
    expect(problem("/tool github")).toContain("plugin.tool");
    expect(problem("/tool github.list {repo}")).toContain("JSON");
    expect(problem("/tool github.list [1]")).toBeDefined();
  });

  test("a new bot", () => {
    expect(action("/newbot Scout | Researches competitors | weekly")).toEqual({
      do: "new-bot",
      name: "Scout",
      description: "Researches competitors | weekly",
    });
    expect(action("/newbot Release Helper")).toMatchObject({
      name: "Release Helper",
      description: "",
    });
    expect(problem("/newbot")).toContain("the bot's name");
    expect(problem("/newbot user | x")).toContain("cannot be called");
  });

  test("a new room names its bots with @", () => {
    const id = "0198f0a0-0000-7000-8000-000000000001";
    expect(action(`/newroom Launch | [@Dev Ops](bot:${id}), @QA @qa | Ship version 2`)).toEqual({
      do: "new-room",
      title: "Launch",
      members: [id, "qa"],
      goal: "Ship version 2",
    });
    expect(action("/newroom Launch | @Dev")).toMatchObject({ goal: "" });
    expect(problem("/newroom Launch")).toContain("then |");
    expect(problem("/newroom Launch | Dev and Ops")).toContain("with @");
    expect(
      problem("/newroom Launch | [#Core](team:0198f0a0-0000-7000-8000-000000000001)"),
    ).toContain("Only bots");
  });

  test("the bot and the usage travel with the result", () => {
    const r = run("/task @Dev ship");
    expect(r?.ok && r.command.bot).toEqual({ key: "dev" });
    const wrong = run("/poll");
    expect(wrong && !wrong.ok && wrong.usage).toBe("/poll <question> | <a> | <b>");
  });
});
