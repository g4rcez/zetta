import { describe, expect, test } from "bun:test";
import {
  activeCount,
  ANY_BOT,
  applyFilters,
  boardColumns,
  DEFAULT_FILTERS,
  DEFAULT_STATE,
  FOR_ME,
  isWorkInProgress,
  NO_BOT,
  NO_PROJECT,
  ownerKey,
  parseTaskSearch,
  taskParams,
  toTaskSearch,
  WORK_IN_PROGRESS,
  type TaskFilters,
} from "./task-filters";
import type { TaskSummary } from "./tasks-api";

const now = Date.parse("2026-11-01T12:00:00.000Z");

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
  createdAt: "2026-10-01T12:00:00.000Z",
  updatedAt: "2026-10-01T12:00:00.000Z",
  ...over,
});

const tasks: TaskSummary[] = [
  task({
    id: "a",
    title: "Write weekly brief",
    status: "in_progress",
    priority: "high",
    labels: ["docs", "weekly"],
    botId: "writer",
    conversationId: "c1",
    createdAt: "2026-10-30T12:00:00.000Z",
    updatedAt: "2026-11-01T06:00:00.000Z",
  }),
  task({
    id: "b",
    title: "Review pull request",
    excerpt: "Check the login flow",
    status: "review",
    priority: "urgent",
    labels: ["docs"],
    botId: "reviewer",
    createdAt: "2026-10-20T12:00:00.000Z",
    updatedAt: "2026-10-28T12:00:00.000Z",
  }),
  task({
    id: "c",
    title: "Archive old chats",
    status: "done",
    createdAt: "2026-09-01T12:00:00.000Z",
    updatedAt: "2026-09-02T12:00:00.000Z",
  }),
  task({
    id: "d",
    title: "Backup the database",
    status: "blocked",
    botId: "writer",
    createdAt: "2026-10-31T12:00:00.000Z",
    updatedAt: "2026-10-31T18:00:00.000Z",
  }),
];

const ids = (filters: Partial<TaskFilters>) =>
  applyFilters(tasks, { ...DEFAULT_FILTERS, ...filters }, now).map((t) => t.id);

describe("applyFilters", () => {
  test("default filters keep every task in the server order", () => {
    expect(ids({})).toEqual(["a", "b", "c", "d"]);
  });

  test("search matches title or description, ignoring case and outer spaces", () => {
    expect(ids({ query: "  PULL " })).toEqual(["b"]);
    expect(ids({ query: "login" })).toEqual(["b"]);
  });

  test("bot filter takes bot ids and the no-bot choice together", () => {
    expect(ids({ botIds: ["writer"] })).toEqual(["a", "d"]);
    expect(ids({ botIds: [NO_BOT] })).toEqual(["c"]);
    expect(ids({ botIds: ["reviewer", NO_BOT] })).toEqual(["b", "c"]);
  });

  test("the any-bot choice keeps every task a bot owns, and nothing for nobody or for a person", () => {
    expect(ids({ botIds: [ANY_BOT] })).toEqual(["a", "b", "d"]);
    const withPerson = [
      ...tasks,
      task({
        id: "p",
        title: "Sign in",
        botId: "writer",
        assignee: "person",
        assigneeUserId: "u1",
      }),
    ];
    expect(
      applyFilters(withPerson, { ...DEFAULT_FILTERS, botIds: [ANY_BOT] }, now, "u1").map(
        (t) => t.id,
      ),
    ).toEqual(["a", "b", "d"]);
  });

  test("the stage keeps what is not done yet, or only what is", () => {
    expect(ids({ stage: "open" })).toEqual(["a", "b", "d"]);
    expect(ids({ stage: "done" })).toEqual(["c"]);
    expect(ids({ stage: "open", botIds: ["writer"] })).toEqual(["a", "d"]);
    // Together with a status the two must both hold.
    expect(ids({ stage: "open", statuses: ["done"] })).toEqual([]);
  });

  test("status filter keeps only the chosen columns", () => {
    expect(ids({ statuses: ["done", "blocked"] })).toEqual(["c", "d"]);
  });

  test("thread filter separates tasks with and without a conversation", () => {
    expect(ids({ thread: "with" })).toEqual(["a"]);
    expect(ids({ thread: "without" })).toEqual(["b", "c", "d"]);
  });

  test("updated window counts back from now", () => {
    expect(ids({ updated: "day" })).toEqual(["a", "d"]);
    expect(ids({ updated: "week" })).toEqual(["a", "b", "d"]);
    expect(ids({ updated: "month" })).toEqual(["a", "b", "d"]);
  });

  test("created window counts back from now", () => {
    expect(ids({ created: "day" })).toEqual(["d"]);
    expect(ids({ created: "month" })).toEqual(["a", "b", "d"]);
  });

  test("priority filter keeps the chosen priorities", () => {
    expect(ids({ priorities: ["urgent"] })).toEqual(["b"]);
    expect(ids({ priorities: ["high", "none"] })).toEqual(["a", "c", "d"]);
  });

  test("label filter keeps a task that has any chosen label", () => {
    expect(ids({ labels: ["docs"] })).toEqual(["a", "b"]);
    expect(ids({ labels: ["weekly", "missing"] })).toEqual(["a"]);
  });

  test("filters combine with AND", () => {
    expect(ids({ botIds: ["writer"], updated: "day", thread: "without" })).toEqual(["d"]);
  });

  test("sort orders by the chosen field without changing the filtered set", () => {
    expect(ids({ sort: "updated" })).toEqual(["a", "d", "b", "c"]);
    expect(ids({ sort: "created" })).toEqual(["d", "a", "b", "c"]);
    expect(ids({ sort: "title" })).toEqual(["c", "d", "b", "a"]);
  });

  test("sorting does not change the input array", () => {
    applyFilters(tasks, { ...DEFAULT_FILTERS, sort: "title" }, now);
    expect(tasks.map((t) => t.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("tasks a bot asked of a person", () => {
  const asked: TaskSummary[] = [
    task({
      id: "p1",
      title: "Sign in to the CRM",
      botId: "writer",
      assignee: "person",
      assigneeUserId: "ana",
      assigneeName: "Ana",
    }),
    task({
      id: "p2",
      title: "Approve the budget",
      botId: "reviewer",
      assignee: "person",
      assigneeUserId: "leo",
      assigneeName: "Leo",
    }),
    task({
      id: "p3",
      title: "Send the export",
      botId: null,
      assignee: "person",
      assigneeUserId: "ana",
      assigneeName: "Ana",
    }),
    task({ id: "b1", title: "Tidy the memory", botId: "writer" }),
    task({ id: "b2", title: "Loose task" }),
  ];
  const forViewer = (botIds: string[], viewer: string) =>
    applyFilters(asked, { ...DEFAULT_FILTERS, botIds }, now, viewer).map((t) => t.id);

  test("the For me choice keeps only the tasks assigned to the viewer", () => {
    expect(forViewer([FOR_ME], "ana")).toEqual(["p1", "p3"]);
    expect(forViewer([FOR_ME], "leo")).toEqual(["p2"]);
    expect(forViewer([FOR_ME], "nobody")).toEqual([]);
  });

  test("For me combines with bot choices like the no-bot choice does", () => {
    expect(forViewer([FOR_ME, "writer"], "leo")).toEqual(["p1", "p2", "b1"]);
    expect(forViewer([FOR_ME, NO_BOT], "ana")).toEqual(["p1", "p3", "b2"]);
  });

  test("For me survives the address of the page", () => {
    expect(parseTaskSearch({ botIds: ["me", "writer"] })).toEqual({ botIds: ["me", "writer"] });
  });

  test("a bot choice also finds the person tasks that bot asked for", () => {
    expect(forViewer(["reviewer"], "ana")).toEqual(["p2"]);
  });

  test("grouping by assignee gives each person a column before the bots, and the bot tasks stay with their bot", () => {
    const groups = boardColumns("assignee", [{ id: "writer", name: "Writer" }], [], "any", {
      byStatus: {},
      byOwner: { writer: 1, "person:ana": 2, [NO_BOT]: 1, "person:leo": 1 },
      ownerNames: { "person:ana": "Ana" },
    });
    expect(groups.map((g) => [g.key, g.label, g.count])).toEqual([
      ["person:ana", "Ana", 2],
      ["person:leo", "A person", 1],
      ["writer", "Writer", 1],
      [NO_BOT, "Unassigned", 1],
    ]);
  });

  test("a task's column by assignee is its person, its bot, or unassigned for a bot the list does not show", () => {
    const bots = [{ id: "writer", name: "Writer" }];
    expect(asked.map((t) => ownerKey(t, bots))).toEqual([
      "person:ana",
      "person:leo",
      "person:ana",
      "writer",
      NO_BOT,
    ]);
    expect(ownerKey(task({ id: "z", title: "Orphan", botId: "gone" }), bots)).toBe(NO_BOT);
  });
});

describe("activeCount", () => {
  test("is zero for the defaults, and sort alone does not count as a filter", () => {
    expect(activeCount(DEFAULT_FILTERS)).toBe(0);
    expect(activeCount({ ...DEFAULT_FILTERS, sort: "title" })).toBe(0);
  });

  test("counts each filter once, however many values it holds", () => {
    expect(
      activeCount({
        ...DEFAULT_FILTERS,
        query: "x",
        botIds: ["a", "b"],
        statuses: ["done"],
        thread: "with",
        updated: "day",
        created: "week",
      }),
    ).toBe(6);
  });

  test("priority and label filters count once each", () => {
    expect(
      activeCount({ ...DEFAULT_FILTERS, priorities: ["low", "high"], labels: ["x", "y"] }),
    ).toBe(2);
  });

  test("a stage counts as one filter", () => {
    expect(activeCount({ ...DEFAULT_FILTERS, stage: "open" })).toBe(1);
  });

  test("a query of only spaces is not a filter", () => {
    expect(activeCount({ ...DEFAULT_FILTERS, query: "   " })).toBe(0);
  });
});

describe("boardColumns", () => {
  const bots = [
    { id: "writer", name: "Writer" },
    { id: "reviewer", name: "Reviewer" },
    { id: "idle", name: "Idle" },
  ];
  const summary = {
    byStatus: { in_progress: 1, done: 3 },
    byOwner: { reviewer: 1, [NO_BOT]: 1, writer: 2 },
    ownerNames: {},
  };

  test("by status gives every column in board order with its count, empty ones too", () => {
    const columns = boardColumns("status", bots, [], "any", summary);
    expect(columns.map((g) => [g.key, g.count])).toEqual([
      ["backlog", 0],
      ["in_progress", 1],
      ["blocked", 0],
      ["review", 0],
      ["done", 3],
    ]);
    // Before the counts arrive the columns are already there.
    expect(boardColumns("status", bots, [], "any", undefined).map((g) => g.count)).toEqual([
      0, 0, 0, 0, 0,
    ]);
  });

  test("the stage takes its columns off the board: no Done column while open, only Done when done", () => {
    expect(boardColumns("status", bots, [], "open", summary).map((g) => g.key)).toEqual([
      "backlog",
      "in_progress",
      "blocked",
      "review",
    ]);
    expect(boardColumns("status", bots, [], "done", summary).map((g) => g.key)).toEqual(["done"]);
  });

  test("by status keeps only the chosen columns", () => {
    expect(
      boardColumns("status", bots, ["done", "review"], "any", summary).map((g) => g.label),
    ).toEqual(["Review", "Done"]);
  });

  test("by assignee gives one column per bot with tasks, in the bots' order, then the unassigned ones", () => {
    const columns = boardColumns("assignee", bots, [], "any", summary);
    expect(columns.map((g) => [g.key, g.label, g.count])).toEqual([
      ["writer", "Writer", 2],
      ["reviewer", "Reviewer", 1],
      [NO_BOT, "Unassigned", 1],
    ]);
    expect(boardColumns("assignee", bots, [], "any", undefined)).toEqual([]);
  });
});

describe("taskParams", () => {
  test("asks nothing for the defaults", () => {
    expect(Object.values(taskParams(DEFAULT_FILTERS)).filter((v) => v !== undefined)).toEqual([]);
  });

  test("joins lists with commas, repeats labels and trims the search", () => {
    expect(
      taskParams({
        ...DEFAULT_FILTERS,
        query: "  login ",
        botIds: [ANY_BOT, FOR_ME],
        statuses: ["done", "review"],
        priorities: ["high"],
        labels: ["a,b", "docs"],
        stage: "open",
        sort: "title",
        project: NO_PROJECT,
      }),
    ).toMatchObject({
      q: "login",
      botIds: "bots,me",
      statuses: "done,review",
      priorities: "high",
      labels: ["a,b", "docs"],
      stage: "open",
      sort: "title",
      project: "none",
    });
  });
});

describe("parseTaskSearch", () => {
  test("an empty URL gives no search params", () => {
    expect(parseTaskSearch({})).toEqual({});
  });

  test("the work in progress link round-trips and an unknown stage falls back to any", () => {
    const url = parseTaskSearch({ stage: "open", botIds: ANY_BOT, groupBy: "assignee" });
    expect(url).toEqual(toTaskSearch({ ...DEFAULT_STATE, ...WORK_IN_PROGRESS }));
    expect(url).toEqual({ stage: "open", botIds: [ANY_BOT], groupBy: "assignee" });
    expect(isWorkInProgress({ ...DEFAULT_STATE, ...url })).toBe(true);
    expect(parseTaskSearch({ stage: "later" })).toEqual({});
    expect(parseTaskSearch({ stage: "any" })).toEqual({});
  });

  test("the view only counts as work in progress when nothing else is in the way", () => {
    const wip = { ...DEFAULT_STATE, ...WORK_IN_PROGRESS };
    expect(isWorkInProgress(wip)).toBe(true);
    expect(isWorkInProgress({ ...wip, botIds: [ANY_BOT, "writer"] })).toBe(false);
    expect(isWorkInProgress({ ...wip, stage: "any" })).toBe(false);
    expect(isWorkInProgress({ ...wip, groupBy: "status" })).toBe(false);
  });

  test("keeps valid values", () => {
    expect(
      parseTaskSearch({
        query: "login",
        botIds: ["writer", NO_BOT],
        statuses: ["done"],
        priorities: ["high"],
        labels: ["docs"],
        thread: "with",
        updated: "week",
        created: "day",
        sort: "title",
        view: "list",
        groupBy: "assignee",
        task: "01a19a14-2391-799f-a480-708470871bef",
      }),
    ).toEqual({
      query: "login",
      botIds: ["writer", NO_BOT],
      statuses: ["done"],
      priorities: ["high"],
      labels: ["docs"],
      thread: "with",
      updated: "week",
      created: "day",
      sort: "title",
      view: "list",
      groupBy: "assignee",
      task: "01a19a14-2391-799f-a480-708470871bef",
    });
  });

  test("drops unknown enum values, unknown list items and a task that is not a uuid", () => {
    expect(
      parseTaskSearch({
        statuses: ["done", "weird"],
        priorities: ["critical"],
        thread: "maybe",
        updated: "year",
        sort: "random",
        view: "grid",
        groupBy: "label",
        task: "not-a-uuid",
      }),
    ).toEqual({ statuses: ["done"] });
  });

  test("turns a single string, a number and a list of numbers into text values", () => {
    expect(parseTaskSearch({ query: 123, labels: "docs", botIds: [7] })).toEqual({
      query: "123",
      labels: ["docs"],
      botIds: ["7"],
    });
  });

  test("a value equal to its default does not stay in the URL", () => {
    expect(
      parseTaskSearch({
        view: "board",
        groupBy: "status",
        thread: "any",
        sort: "default",
        query: "",
        labels: [],
      }),
    ).toEqual({});
  });
});

describe("toTaskSearch", () => {
  test("leaves out everything that is still the default", () => {
    expect(toTaskSearch(DEFAULT_STATE)).toEqual({});
    expect(toTaskSearch({ ...DEFAULT_STATE, view: "list", labels: ["docs"] })).toEqual({
      view: "list",
      labels: ["docs"],
    });
  });
});

describe("the project filter", () => {
  const P = "00000000-0000-7000-8000-00000000000a";
  const tasks = [
    task({ id: "in", title: "In", projectId: P }),
    task({ id: "other", title: "Other", projectId: "00000000-0000-7000-8000-00000000000b" }),
    task({ id: "loose", title: "Loose" }),
  ];
  const ids = (project: string) =>
    applyFilters(tasks, { ...DEFAULT_FILTERS, project }, Date.now()).map((t) => t.id);
  test("keeps one project, or the tasks in no project", () => {
    expect(ids("")).toEqual(["in", "other", "loose"]);
    expect(ids(P)).toEqual(["in"]);
    expect(ids(NO_PROJECT)).toEqual(["loose"]);
  });
  test("lives in the address and counts as a filter", () => {
    expect(parseTaskSearch({ project: "none" })).toEqual({ project: "none" });
    expect(parseTaskSearch({ project: P })).toEqual({ project: P });
    expect(parseTaskSearch({ project: "weird" })).toEqual({});
    expect(activeCount({ ...DEFAULT_FILTERS, project: NO_PROJECT })).toBe(1);
  });
});
