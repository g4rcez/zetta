// The board's list and summary: the filters the web app once applied in the browser (`features/tasks/task-filters.ts` and its tests),
// the order and paging of each sort, the steps of a task, and who sees what.
import { createDb } from "@zetta/db";
import { eq } from "@zetta/db/query";
import { bot, conversation } from "@zetta/db/schema/chat";
import { user } from "@zetta/db/schema/auth";
import { membership } from "@zetta/db/schema/identity";
import { project } from "@zetta/db/schema/projects";
import { task } from "@zetta/db/schema/tasks";
import { team } from "@zetta/db/schema/teams";
import { uuidv7 } from "@zetta/core/uuid";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createApp } from "../../app";
import { cleanupTestUsers } from "../../test-support/db-cleanup";
import { expectPage } from "../../test-support/expect-page";
import { createIdentityAccess } from "../identity/access";
import { createTeamPeople } from "../teams/people";
import { createTaskStore, type TaskBoardSummary, type TaskListItem } from "./store";

const url = process.env.ZETTA_CHAT_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const run = uuidv7();
// 0 owner, 1 stranger, 2 and 3 people of the owner's team, 4 an owner of many tasks
const ids = ["a", "b", "c", "d", "e"].map((k) => `board-${k}-${run}`);
const [A, B, C, D, E] = ids as [string, string, string, string, string];
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

suite("the task board's list and summary", () => {
  const db = createDb({ DATABASE_URL: url ?? "postgresql://unused@localhost/unused" } as never);
  const store = createTaskStore(db);
  const access = createIdentityAccess(
    {
      api: {
        async getSession({ headers }) {
          const id = headers.get("x-test-user");
          return id ? { user: { id } } : null;
        },
      },
    },
    async () => ({ isAdmin: false }),
  );
  const app = createApp({
    auth: { handler: () => new Response("n/a"), api: { getSession: async () => null } } as never,
    tasks: { access, tasks: store },
    webOrigin: "http://web.test",
    desktopOrigins: [],
    drain: () => {},
  });
  const get = (as: string, path: string) =>
    app.handle(
      new Request(`http://localhost${path}`, {
        headers: { "x-test-user": as, origin: "http://web.test" },
      }),
    );
  const body = async <T>(as: string, path: string) => {
    const res = await get(as, path);
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };
  /** Short names for the ids of the seeded rows. */
  const names = new Map<string, string>();
  let writer = "";
  let reviewer = "";
  let retired = "";
  let thread = "";
  let launch = "";
  const found = async (as: string, query = "") =>
    (await body<{ items: TaskListItem[] }>(as, `/api/tasks?limit=100&${query}`)).items.map(
      (t) => names.get(t.id) ?? t.title,
    );
  const summary = (as: string, query = "") =>
    body<TaskBoardSummary>(as, `/api/tasks/summary?${query}`);

  async function seed(
    key: string,
    title: string,
    ago: { created: number; updated: number },
    over: Partial<typeof task.$inferInsert> = {},
  ) {
    const [row] = await db
      .insert(task)
      .values({
        ownerUserId: A,
        title,
        createdAt: new Date(Date.now() - ago.created),
        updatedAt: new Date(Date.now() - ago.updated),
        ...over,
      })
      .returning();
    names.set(row!.id, key);
    return row!.id;
  }
  const idOf = (key: string) => [...names].find(([, name]) => name === key)![0];

  beforeAll(async () => {
    const now = new Date();
    await db.insert(user).values(
      ids.map((id) => ({
        id,
        name: id === C ? "Ana" : id === D ? "Leo" : id,
        email: `${id}@example.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await db
      .insert(membership)
      .values(
        ids.map((userId) => ({ userId, status: "active" as const, joinedAt: now, updatedAt: now })),
      );
    const [crew] = await db
      .insert(team)
      .values({ ownerUserId: A, name: `Board ${run}` })
      .returning();
    const teamId = crew!.id;
    const people = createTeamPeople(db);
    await people.add(teamId, C);
    await people.add(teamId, D);
    const bots = await db
      .insert(bot)
      .values(
        ["writer", "reviewer", "retired"].map((name) => ({
          ownerUserId: A,
          name,
          slug: `${name}-${run}`,
          kind: "specialist" as const,
          visibility: "private" as const,
          archived: name === "retired",
        })),
      )
      .returning();
    [writer, reviewer, retired] = bots.map((b) => b.id) as [string, string, string];
    const [chat] = await db
      .insert(conversation)
      .values({ ownerUserId: A, botId: writer })
      .returning();
    thread = chat!.id;
    const [made] = await db
      .insert(project)
      .values({ ownerUserId: A, name: `Launch ${run}` })
      .returning();
    launch = made!.id;

    // The rows of the web filter tests.
    await seed(
      "a",
      "Write weekly brief",
      { created: 2 * DAY, updated: 6 * HOUR },
      {
        status: "in_progress",
        priority: "high",
        labels: ["docs", "weekly"],
        botId: writer,
        conversationId: thread,
        projectId: launch,
      },
    );
    await seed(
      "b",
      "Review pull request",
      { created: 12 * DAY, updated: 4 * DAY },
      {
        description: "Check the login flow",
        status: "review",
        priority: "urgent",
        labels: ["docs"],
        botId: reviewer,
      },
    );
    await seed(
      "c",
      "Archive old chats",
      { created: 61 * DAY, updated: 60 * DAY },
      {
        description: `${"x".repeat(300)} far away; 100% of_it École`,
        status: "done",
        labels: ["a,b"],
      },
    );
    await seed(
      "d",
      "Backup the database",
      { created: 23 * HOUR, updated: 18 * HOUR },
      { status: "blocked", botId: writer },
    );
    // Steps of `a`: two done, one open, made in one moment so that the id orders them.
    const together = { created: DAY, updated: DAY };
    for (const [key, status] of [
      ["s1", "done"],
      ["s2", "done"],
      ["s3", "backlog"],
    ] as const)
      await seed(key, `Step ${key}`, together, { status, parentTaskId: idOf("a"), botId: writer });
    // Asked of people (and one the owner asked of themselves), and one task of an archived bot.
    const asked = (key: string, title: string, to: string, botId: string | null, hours: number) =>
      seed(
        key,
        title,
        { created: 90 * DAY, updated: 90 * DAY + hours * HOUR },
        { assignee: "person", assigneeUserId: to, teamId: to === A ? null : teamId, botId },
      );
    await asked("p1", "Sign in to the CRM", C, writer, 1);
    await asked("p2", "Approve the budget", D, reviewer, 2);
    await asked("p3", "Send the export", C, null, 3);
    await asked("p4", "My own errand", A, null, 4);
    await seed(
      "r",
      "Left by a retired bot",
      { created: 100 * DAY, updated: 100 * DAY },
      { botId: retired },
    );
  });
  afterAll(async () => {
    await cleanupTestUsers(db, ids);
  });

  const MAIN = ["a", "d", "b", "c"];
  const REST = ["p1", "p2", "p3", "p4", "r"];
  const ALL = [...MAIN, ...REST];

  test("without parameters: the tasks and no steps, newest change first, excerpts and step counts", async () => {
    expect(await found(A)).toEqual(ALL);
    const { items } = await body<{ items: (TaskListItem & { description?: string })[] }>(
      A,
      "/api/tasks",
    );
    expect(items.every((t) => !("description" in t))).toBe(true);
    expect(items.find((t) => t.id === idOf("b"))!.excerpt).toBe("Check the login flow");
    expect(items.find((t) => t.id === idOf("c"))!.excerpt).toBe("x".repeat(300));
    expect(items.find((t) => t.id === idOf("a"))!.subtaskCount).toEqual({ done: 2, total: 3 });
    expect(items.find((t) => t.id === idOf("b"))!.subtaskCount).toEqual({ done: 0, total: 0 });
    expect(items.find((t) => t.id === idOf("p1"))!.assigneeName).toBe("Ana");
  });

  test("q matches the title or the start of the description, ignoring case and outer spaces", async () => {
    const q = (text: string) => found(A, new URLSearchParams({ q: text }).toString());
    expect(await q("  PULL ")).toEqual(["b"]);
    expect(await q("login")).toEqual(["b"]);
    expect(await q("   ")).toEqual(ALL);
    expect(await q("nothing like this")).toEqual([]);
    // As in the browser, only what the list carries of a description is searched.
    expect(await q("far away")).toEqual([]);
    // `%` and `_` are plain characters.
    expect(await q("%")).toEqual([]);
    expect(await q("_")).toEqual([]);
    await seed("u", "Visit the ÉCOLE: 100% of_it", { created: 200 * DAY, updated: 200 * DAY }, {});
    expect(await q("école")).toEqual(["u"]);
    expect(await q("100% of_")).toEqual(["u"]);
    await db.delete(task).where(eq(task.id, idOf("u")));
    names.delete(idOf("u"));
  });

  test("the bot choices: ids, no bot, any bot, and what was asked of the viewer", async () => {
    const bots = (...chosen: string[]) => found(A, `botIds=${chosen.join(",")}`);
    expect(await bots(writer)).toEqual(["a", "d", "p1"]);
    expect(await bots("none")).toEqual(["c", "p3", "p4"]);
    expect(await bots(reviewer, "none")).toEqual(["b", "c", "p2", "p3", "p4"]);
    // Any bot's own work: not what a bot asked of a person, and not what no bot owns.
    expect(await bots("bots")).toEqual(["a", "d", "b", "r"]);
    expect(await bots("me")).toEqual(["p4"]);
    expect(await bots("me", writer)).toEqual(["a", "d", "p1", "p4"]);
    expect(await bots("not-a-bot")).toEqual([]);
    expect(await found(C, "botIds=me")).toEqual(["p1", "p3"]);
    expect(await found(D, "botIds=me")).toEqual(["p2"]);
    expect(await found(C, `botIds=${reviewer}`)).toEqual([]);
  });

  test("statuses, stage and priorities", async () => {
    expect(await found(A, "statuses=done,blocked")).toEqual(["d", "c"]);
    expect(await found(A, "stage=open")).toEqual(["a", "d", "b", ...REST]);
    expect(await found(A, "stage=done")).toEqual(["c"]);
    expect(await found(A, `stage=open&botIds=${writer}`)).toEqual(["a", "d", "p1"]);
    expect(await found(A, "stage=open&statuses=done")).toEqual([]);
    expect(await found(A, "priorities=urgent")).toEqual(["b"]);
    expect(await found(A, "priorities=high,none")).toEqual(["a", "d", "c", ...REST]);
  });

  test("labels (any of, a comma included), thread and project", async () => {
    expect(await found(A, "labels=docs")).toEqual(["a", "b"]);
    expect(await found(A, "labels=weekly&labels=missing")).toEqual(["a"]);
    expect(await found(A, `labels=${encodeURIComponent("a,b")}`)).toEqual(["c"]);
    expect(await found(A, "labels=a")).toEqual([]);
    expect(await found(A, "thread=with")).toEqual(["a"]);
    expect(await found(A, "thread=without")).toEqual(["d", "b", "c", ...REST]);
    expect(await found(A, `project=${launch}`)).toEqual(["a"]);
    expect(await found(A, "project=none")).toEqual(["d", "b", "c", ...REST]);
    expect(await found(A, `project=${uuidv7()}`)).toEqual([]);
  });

  test("the updated and created windows count back from now, and filters combine", async () => {
    expect(await found(A, "updated=day")).toEqual(["a", "d"]);
    expect(await found(A, "updated=week")).toEqual(["a", "d", "b"]);
    expect(await found(A, "updated=month")).toEqual(["a", "d", "b"]);
    expect(await found(A, "created=day")).toEqual(["d"]);
    expect(await found(A, "created=week")).toEqual(["a", "d"]);
    expect(await found(A, "created=month")).toEqual(["a", "d", "b"]);
    expect(await found(A, `botIds=${writer}&updated=day&thread=without`)).toEqual(["d"]);
  });

  test("a column of the board grouped by assignee", async () => {
    const column = (owner: string, more = "") => found(A, `owner=${owner}${more}`);
    expect(await column(`person:${C}`)).toEqual(["p1", "p3"]);
    expect(await column(writer)).toEqual(["a", "d"]);
    // No bot, or a bot the viewer's list no longer shows.
    expect(await column("none")).toEqual(["c", "r"]);
    // The column narrows the filters; it does not replace the bot choice.
    expect(await column(writer, "&botIds=bots&stage=open")).toEqual(["a", "d"]);
    expect(await column(`person:${C}`, "&botIds=bots")).toEqual([]);
  });

  test("the sorts, each paged without a loss, and a cursor of one sort is refused by another", async () => {
    const order = async (query: string) => {
      const rows = await expectPage<TaskListItem>((path) => get(A, path), `/api/tasks?${query}`);
      return rows.map((t) => names.get(t.id));
    };
    const four = "statuses=done,blocked,review,in_progress";
    expect(await order(`${four}&sort=default`)).toEqual(MAIN);
    expect(await order(`${four}&sort=updated`)).toEqual(MAIN);
    expect(await order(`${four}&sort=created`)).toEqual(["d", "a", "b", "c"]);
    expect(await order(`${four}&sort=title`)).toEqual(["c", "d", "b", "a"]);
    expect(await order("")).toEqual(ALL);
    for (const [from, to] of [
      ["updated", "created"],
      ["created", "title"],
      ["title", "updated"],
    ]) {
      const first = await body<{ nextCursor: string }>(A, `/api/tasks?limit=1&sort=${from}`);
      const res = await get(A, `/api/tasks?limit=1&sort=${to}&cursor=${first.nextCursor}`);
      expect(res.status).toBe(400);
    }
  });

  test("a bad parameter is 400", async () => {
    for (const query of [
      "statuses=later",
      "priorities=huge",
      "stage=closed",
      "thread=maybe",
      "project=mine",
      "updated=year",
      "sort=random",
      "owner=person:",
      "parentTaskId=1",
      "q=%00",
    ]) {
      expect((await get(A, `/api/tasks?${query}`)).status).toBe(400);
      expect((await get(A, `/api/tasks/summary?${query}`)).status).toBe(400);
    }
  });

  test("the steps of a task, in creation order, paged, for those who may see them", async () => {
    const path = `/api/tasks?parentTaskId=${idOf("a")}`;
    const steps = await expectPage<TaskListItem>((p) => get(A, p), path);
    expect(steps.map((t) => names.get(t.id))).toEqual(["s1", "s2", "s3"]);
    expect(steps.every((t) => !("description" in t))).toBe(true);
    expect(await found(B, `parentTaskId=${idOf("a")}`)).toEqual([]);
    expect(await found(C, `parentTaskId=${idOf("a")}`)).toEqual([]);
  });

  test("a person assigned a task sees it, and nobody else's", async () => {
    expect(await found(C)).toEqual(["p1", "p3"]);
    expect(await found(D)).toEqual(["p2"]);
    expect(await found(B)).toEqual([]);
    expect(await summary(C)).toMatchObject({
      total: 2,
      matching: 2,
      open: 2,
      byStatus: { backlog: 2 },
      byOwner: { [`person:${C}`]: 2 },
      ownerNames: { [`person:${C}`]: "Ana" },
      labels: [],
    });
    expect(await summary(B)).toEqual({
      total: 0,
      matching: 0,
      open: 0,
      byStatus: {},
      byOwner: {},
      ownerNames: {},
      labels: [],
    });
  });

  test("the summary counts every task, and by column only those that pass the filters", async () => {
    const whole = await summary(A);
    expect(whole).toMatchObject({
      total: 9,
      matching: 9,
      open: 8,
      byStatus: { in_progress: 1, blocked: 1, review: 1, done: 1, backlog: 5 },
      labels: ["a,b", "docs", "weekly"],
    });
    // Keyed as the board groups, in the order each column's first task comes.
    expect(Object.entries(whole.byOwner)).toEqual([
      [writer, 2],
      [reviewer, 1],
      ["none", 2],
      [`person:${C}`, 2],
      [`person:${D}`, 1],
      [`person:${A}`, 1],
    ]);
    expect(whole.ownerNames).toEqual({
      [`person:${C}`]: "Ana",
      [`person:${D}`]: "Leo",
      [`person:${A}`]: A,
    });
    const filtered = await summary(A, "labels=docs&sort=title");
    expect(filtered).toMatchObject({
      total: 9,
      matching: 2,
      open: 8,
      byStatus: { in_progress: 1, review: 1 },
      byOwner: { [writer]: 1, [reviewer]: 1 },
      labels: ["a,b", "docs", "weekly"],
    });
    expect(Object.keys(filtered.byOwner)).toEqual([reviewer, writer]);
    expect((await summary(A, "sort=created&labels=docs")).matching).toBe(2);
  });

  test("more than 100 tasks: pages of at most 100, titles in a person's order, ties kept apart", async () => {
    const at = new Date(Date.now() - DAY);
    const titles = ["banana", "Apple", "éclair", "cherry"];
    await db.insert(task).values(
      Array.from({ length: 120 }, (_, i) => ({
        ownerUserId: E,
        // Equal titles and times: only the id tells the rows apart.
        title: titles[i % 4]!,
        createdAt: at,
        updatedAt: at,
      })),
    );
    for (const sort of ["updated", "created", "title"]) {
      const first = await body<{ items: TaskListItem[]; nextCursor: string }>(
        E,
        `/api/tasks?limit=100&sort=${sort}`,
      );
      const rest = await body<{ items: TaskListItem[]; nextCursor: string | null }>(
        E,
        `/api/tasks?limit=100&sort=${sort}&cursor=${first.nextCursor}`,
      );
      expect(first.items.length).toBe(100);
      expect(rest.items.length).toBe(20);
      expect(rest.nextCursor).toBeNull();
      const all = [...first.items, ...rest.items];
      expect(new Set(all.map((t) => t.id)).size).toBe(120);
      if (sort === "title")
        expect([...new Set(all.map((t) => t.title))]).toEqual([
          "Apple",
          "banana",
          "cherry",
          "éclair",
        ]);
    }
    expect((await body<{ items: unknown[] }>(E, "/api/tasks")).items.length).toBe(50);
    expect(await summary(E)).toMatchObject({ total: 120, matching: 120, open: 120 });
  });
});
