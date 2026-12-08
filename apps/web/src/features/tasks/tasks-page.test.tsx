import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { resetAuthSession, setupDom } from "../skills/dom-env";

const win = setupDom();
// The page hides what is not the viewer's: the viewer must be this file's person, not the one an earlier file signed in as.
beforeAll(resetAuthSession);
// The router restores the scroll position on load; the fake window has no `scrollTo`. Bun runs every test file in one process.
const savedScrollTo = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
afterAll(() => {
  if (savedScrollTo) Object.defineProperty(globalThis, "scrollTo", savedScrollTo);
  else delete (globalThis as Record<string, unknown>).scrollTo;
});
Object.assign(globalThis, { scrollTo: () => {} });

const ADA = "00000000-0000-7000-8000-00000000000a";
const BO = "00000000-0000-7000-8000-00000000000b";
const T = (n: number) => `00000000-0000-7000-8000-0000000001${String(n).padStart(2, "0")}`;

const task = (n: number, over: Record<string, unknown>) => ({
  id: T(n),
  title: `Task ${n}`,
  excerpt: "",
  status: "backlog",
  priority: "none",
  labels: [],
  ownerUserId: "me",
  assignee: "bot",
  assigneeUserId: null,
  assigneeName: null,
  botId: null,
  conversationId: null,
  parentTaskId: null,
  progress: "",
  followUp: "off",
  followUpReason: null,
  nextCheckAt: null,
  checks: 0,
  projectId: null,
  subtaskCount: { done: 0, total: 0 },
  createdAt: "2026-11-12T10:00:00.000Z",
  updatedAt: "2026-11-12T10:00:00.000Z",
  ...over,
});
const SAMPLE = [
  task(1, {
    title: "Write the report",
    status: "in_progress",
    botId: ADA,
    progress: "Outline is done\nNext: the figures",
  }),
  task(2, { title: "Deploy the site", status: "backlog", botId: BO }),
  task(3, { title: "Old finished job", status: "done", botId: ADA }),
  task(4, {
    title: "Sign in for me",
    assignee: "person",
    assigneeUserId: "me",
    assigneeName: "Me",
    botId: ADA,
  }),
  task(5, { title: "A task of mine, no bot" }),
];
const BOTS = [ADA, BO].map((id, i) => ({
  id,
  name: ["Ada", "Bo"][i],
  kind: "specialist",
  avatar: null,
  description: "",
  canEdit: true,
}));
const STATUSES = [
  {
    botId: ADA,
    status: "working",
    reason: "Working on “Write the report” · 1 of 3 steps done",
    task: {
      id: T(1),
      title: "Write the report",
      status: "in_progress",
      stepsDone: 1,
      stepsTotal: 3,
    },
    openTasks: 2,
  },
  { botId: BO, status: "available", reason: "Online, 1 open task", task: null, openTasks: 1 },
];

/** What the fake server holds; each test starts from `SAMPLE`. */
let tasks = SAMPLE;
let steps: ReturnType<typeof task>[] = [];
const requests: URL[] = [];

/** The fake server filters as the real one does, with the web's own definition of each filter. */
function matching(params: URLSearchParams) {
  const state = {
    ...DEFAULT_STATE,
    ...parseTaskSearch({
      query: params.get("q") ?? "",
      botIds: params.get("botIds")?.split(","),
      statuses: params.get("statuses")?.split(","),
      stage: params.get("stage"),
      labels: params.getAll("labels"),
    }),
  };
  const owner = params.get("owner");
  return applyFilters(tasks as never, state, Date.now(), "me").filter(
    (t) => !owner || ownerKey(t, BOTS as never) === owner,
  ) as typeof SAMPLE;
}

function summaryOf(params: URLSearchParams) {
  const byStatus: Record<string, number> = {};
  const byOwner: Record<string, number> = {};
  const found = matching(params);
  for (const t of found) {
    const owner = ownerKey(t as never, BOTS as never);
    byStatus[t.status as string] = (byStatus[t.status as string] ?? 0) + 1;
    byOwner[owner] = (byOwner[owner] ?? 0) + 1;
  }
  return {
    total: tasks.length,
    matching: found.length,
    open: tasks.filter((t) => t.status !== "done").length,
    byStatus,
    byOwner,
    ownerNames: { "person:me": "Me" },
    labels: [],
  };
}

function pageOf<T>(all: T[], params: URLSearchParams) {
  const limit = Number(params.get("limit") ?? 50);
  const from = Number(params.get("cursor") ?? 0);
  return {
    items: all.slice(from, from + limit),
    nextCursor: from + limit < all.length ? String(from + limit) : null,
  };
}

globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
  const url = new URL(String(input));
  const path = url.pathname;
  requests.push(url);
  if (init?.method === "PATCH") {
    const id = path.split("/").at(-1)!;
    const change = JSON.parse(String(init.body)) as { status: string };
    tasks = tasks.map((t) => (t.id === id ? { ...t, ...change } : t));
    return Response.json({ task: { ...tasks.find((t) => t.id === id), description: "" } });
  }
  if (path === "/api/projects")
    return Response.json({ items: [], nextCursor: null, unfiled: { total: 0, open: 0 } });
  if (path === "/api/tasks/summary") return Response.json(summaryOf(url.searchParams));
  if (path === "/api/tasks") {
    const parent = url.searchParams.get("parentTaskId");
    return Response.json(
      pageOf(
        parent ? steps.filter((s) => s.parentTaskId === parent) : matching(url.searchParams),
        url.searchParams,
      ),
    );
  }
  if (path.startsWith("/api/tasks/")) {
    const one = tasks.find((t) => t.id === path.split("/").at(-1));
    return Response.json({ task: { ...one, description: "" } });
  }
  const answered = answerBots(url, BOTS, { statuses: STATUSES });
  if (answered) return answered;
  return Response.json(null);
}) as typeof fetch;

const { TasksPage } = await import("./tasks-page");
const { TaskDetail } = await import("./task-page");
const { applyFilters, DEFAULT_STATE, ownerKey, parseTaskSearch } = await import("./task-filters");
const { BotCurrentTask } = await import("@/components/bot-status");
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
  await import("@tanstack/react-router");
type Search = import("./task-filters").TaskSearch;

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  tasks = SAMPLE;
  steps = [];
  requests.length = 0;
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  await new Promise((done) => setTimeout(done, 20));
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))));
const text = () => win.document.body.textContent ?? "";

/** Renders `ui` inside a router and a query cache, then waits for the fake API to answer. */
async function show(ui: () => React.ReactElement) {
  const root = createRootRoute({ notFoundComponent: () => null, component: ui });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const reactRoot = createRoot(host as never);
  roots.push(reactRoot);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    reactRoot.render(
      (
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      ) as never,
    ),
  );
  await settle();
  await settle();
  return host as unknown as HTMLElement;
}

/** The page as the route mounts it: the address is the search, every change to it is recorded. */
const page = (search: Search, changes: Search[] = []) =>
  show(() => <TasksPage search={search} onSearch={(next) => void changes.push(next)} />);

test("the work in progress link lists only the open work of the bots, one lane per bot, with no Done lane", async () => {
  await page({ stage: "open", botIds: ["bots"], groupBy: "assignee" });
  expect(text()).toContain("Write the report");
  expect(text()).toContain("Deploy the site");
  // Done work, a task asked of a person and a task no bot owns are not a bot's work in progress.
  expect(text()).not.toContain("Old finished job");
  expect(text()).not.toContain("Sign in for me");
  expect(text()).not.toContain("A task of mine, no bot");
  const lanes = [...win.document.querySelectorAll("section[aria-label]")].map((s) =>
    s.getAttribute("aria-label"),
  );
  expect(lanes).toEqual(["Ada", "Bo"]);
  const pressed = [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Work in progress",
  );
  expect(pressed?.getAttribute("aria-pressed")).toBe("true");
});

test("a card says what the bot is doing on that very task, and shows the first line of its note", async () => {
  await page({ stage: "open", botIds: ["bots"], groupBy: "assignee" });
  const ada = win.document.querySelector('section[aria-label="Ada"]')!;
  expect(ada.textContent).toContain("Working");
  expect(ada.textContent).toContain("Outline is done");
  expect(ada.textContent).not.toContain("Next: the figures");
  // Bo is idle: nothing claims it is working.
  expect(win.document.querySelector('section[aria-label="Bo"]')!.textContent).not.toContain(
    "Working",
  );
});

test("without a stage the board keeps its Done column; the Work in progress button writes the view to the address", async () => {
  const changes: Search[] = [];
  await page({}, changes);
  expect(text()).toContain("Old finished job");
  expect(
    [...win.document.querySelectorAll("section[aria-label]")].map((s) =>
      s.getAttribute("aria-label"),
    ),
  ).toContain("Done");
  const button = [...win.document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Work in progress",
  )!;
  expect(button.getAttribute("aria-pressed")).toBe("false");
  await act(async () => void button.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));
  expect(changes.at(-1)).toEqual({ stage: "open", botIds: ["bots"], groupBy: "assignee" });
});

test("the bot's current task is a link to the task with its step count, and nothing for a bot without one", async () => {
  await show(() => (
    <>
      <div id="ada">
        <BotCurrentTask botId={ADA} />
      </div>
      <div id="bo">
        <BotCurrentTask botId={BO} />
      </div>
    </>
  ));
  const link = win.document.querySelector("#ada a")!;
  expect(link.getAttribute("href")).toBe(`/tasks/${T(1)}`);
  expect(link.textContent).toContain("Write the report");
  expect(link.textContent).toContain("1/3 steps");
  expect(win.document.querySelector("#bo")!.textContent).toBe("");
});

const column = (name: string) => win.document.querySelector(`section[aria-label="${name}"]`)!;
const cards = (name: string) => column(name).querySelectorAll("li[draggable]").length;
const header = (name: string) => column(name).querySelector("header span")!.textContent;
const button = (scope: Element | typeof win.document.body, label: string) =>
  [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const click = async (target: unknown) => {
  await act(
    async () =>
      void (target as HTMLElement).dispatchEvent(
        new win.MouseEvent("click", { bubbles: true }) as never,
      ),
  );
  await settle();
};
/** More tasks than one page, or two, can hold. */
const many = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    task(0, { id: `00000000-0000-7000-8000-${String(i).padStart(12, "0")}`, title: `Many ${i}` }),
  );

test("each column asks for its own page and loads more; the counts are of every task", async () => {
  tasks = [...many(130), SAMPLE[2]!];
  await page({});
  expect(cards("Backlog")).toBe(50);
  expect(header("Backlog")).toBe("130");
  expect(cards("Done")).toBe(1);
  expect(text()).toContain("131 of 131 tasks");
  await click(button(column("Backlog"), "Load more"));
  expect(cards("Backlog")).toBe(100);
  await click(button(column("Backlog"), "Load more"));
  expect(cards("Backlog")).toBe(130);
  expect(button(column("Backlog"), "Load more")).toBeUndefined();
  expect(button(column("Done"), "Load more")).toBeUndefined();
});

test("the filters of the address go to the server, and the list view shows the same pages", async () => {
  await page({ view: "list", stage: "open", query: "report" });
  const lists = requests.filter((u) => u.pathname === "/api/tasks");
  expect(lists.length).toBe(4);
  expect(lists.every((u) => u.searchParams.get("q") === "report")).toBe(true);
  expect(lists.every((u) => u.searchParams.get("stage") === "open")).toBe(true);
  expect(column("In progress").textContent).toContain("Write the report");
  expect(text()).toContain("1 of 5 tasks");
});

test("a card dropped on a column moves at once, and both columns and their counts follow", async () => {
  await page({});
  expect([header("Backlog"), header("In progress")]).toEqual(["3", "1"]);
  const drop = new win.Event("drop", { bubbles: true }) as unknown as Event;
  Object.defineProperty(drop, "dataTransfer", { value: { getData: () => T(2) } });
  const server = globalThis.fetch;
  // The server does not answer yet: what shows is the write into the cache.
  let answer!: () => void;
  const held = new Promise<void>((done) => (answer = done));
  globalThis.fetch = (async (input: URL | string, init?: RequestInit) => {
    await held;
    return server(input, init);
  }) as typeof fetch;
  await act(async () => void column("In progress").dispatchEvent(drop as never));
  await settle();
  expect(column("In progress").textContent).toContain("Deploy the site");
  expect(column("Backlog").textContent).not.toContain("Deploy the site");
  expect([header("Backlog"), header("In progress")]).toEqual(["2", "2"]);
  answer();
  await settle();
  await settle();
  globalThis.fetch = server;
  expect(tasks.find((t) => t.id === T(2))!.status).toBe("in_progress");
  expect(column("In progress").textContent).toContain("Deploy the site");
  expect([header("Backlog"), header("In progress")]).toEqual(["2", "2"]);
});

test("a status with no task is not drawn, and comes back as a place to drop while a card is dragged", async () => {
  await page({});
  const lanes = () =>
    [...win.document.querySelectorAll("section[aria-label]")].map((s) =>
      s.getAttribute("aria-label"),
    );
  expect(lanes()).toEqual(["Backlog", "In progress", "Done"]);
  const board = column("Backlog").parentElement!;
  const fire = (type: string) =>
    act(async () => void board.dispatchEvent(new win.Event(type, { bubbles: true }) as never));
  await fire("dragstart");
  // They come after the others, so nothing already on the board moves under the pointer.
  expect(lanes()).toEqual(["Backlog", "In progress", "Done", "Blocked", "Review"]);
  await fire("dragend");
  expect(lanes()).toEqual(["Backlog", "In progress", "Done"]);
});

test("the side panel counts through the loaded tasks and says how many there are in all", async () => {
  tasks = many(60);
  // The panel is a pane on a wide screen.
  const wide = Object.getOwnPropertyDescriptor(win, "matchMedia");
  Object.assign(win, {
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
  });
  try {
    await page({ task: tasks[1]!.id as string });
    await settle();
    expect(text()).toContain("2 of 60");
  } finally {
    if (wide) Object.defineProperty(win, "matchMedia", wide);
  }
});

test("a card shows how many steps are done, and the task view lists them", async () => {
  tasks = [task(1, { title: "Plan it", subtaskCount: { done: 1, total: 2 } })];
  steps = [
    task(20, { title: "First step", status: "done", parentTaskId: T(1) }),
    task(21, { title: "Second step", parentTaskId: T(1) }),
  ];
  await page({});
  expect(column("Backlog").textContent).toContain("1/2 steps");
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  win.document.body.innerHTML = "";
  await show(() => <TaskDetail id={T(1)} variant="page" />);
  await settle();
  expect(text()).toContain("First step");
  expect(text()).toContain("Second step");
  expect(text()).toContain("1/2 done");
  const asked = requests.find((u) => u.searchParams.has("parentTaskId"))!;
  expect([asked.searchParams.get("parentTaskId"), asked.searchParams.get("limit")]).toEqual([
    T(1),
    "100",
  ]);
});
