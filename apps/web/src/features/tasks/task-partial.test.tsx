// The side panel paints the board's row while the task loads, and that row holds only the start of the description. Nothing may edit
// it then: the editor keeps the text it was first given, so saving would cut the rest off the task for good.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, test } from "bun:test";
import { answerBots } from "@/test-support/fake-bots";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
Object.assign(globalThis, { scrollTo: () => {} });

const ID = "00000000-0000-7000-8000-000000000009";
const FULL = `${"word ".repeat(80)}THE END`;
const EXCERPT = FULL.slice(0, 300);
const row = {
  id: ID,
  title: "A long task",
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
  projectId: null,
  progress: "",
  followUp: "off" as const,
  followUpReason: null,
  nextCheckAt: null,
  checks: 0,
  createdAt: "2026-11-01T12:00:00.000Z",
  updatedAt: "2026-11-01T12:00:00.000Z",
};

let arrive!: () => void;
const arrived = new Promise<void>((r) => {
  arrive = r;
});
const writes: { method: string; body: string }[] = [];
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  // Only writes to tasks count: a save a previous file left on a timer (a colour preference) can land here, and it is not about the task.
  if (method !== "GET" && url.pathname.startsWith("/api/tasks"))
    writes.push({ method, body: String(init?.body ?? "") });
  if (url.pathname === `/api/tasks/${ID}`) {
    await arrived;
    return Response.json({ task: { ...row, description: FULL } });
  }
  // The steps of the task.
  if (url.pathname === "/api/tasks") return Response.json({ items: [], nextCursor: null });
  const answered = answerBots(url, []);
  if (answered) return answered;
  if (url.pathname === "/api/projects")
    return Response.json({ items: [], nextCursor: null, unfiled: { total: 0, open: 0 } });
  if (url.pathname === "/api/auth/get-session")
    return Response.json({ user: { id: "me", name: "Me" }, session: { id: "s" } });
  return Response.json(null);
}) as typeof fetch;

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 60))));

test("the description can be edited only once the whole task is here", async () => {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { TaskDetail } = await import("./task-page");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree: createRootRoute({
      notFoundComponent: () => null,
      component: () => (
        <QueryClientProvider client={client}>
          <TaskDetail id={ID} variant="peek" initial={{ ...row, excerpt: EXCERPT } as never} />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render((<RouterProvider router={router} />) as never));
  await settle();

  const editor = () => win.document.querySelector('[aria-label="Description"]');
  expect(host.textContent).toContain("word word");
  expect(editor() !== null).toBe(false);

  arrive();
  await settle();
  await settle();
  expect(editor()?.textContent).toContain("THE END");
  await act(async () => {
    editor()!.dispatchEvent(new win.FocusEvent("focusout", { bubbles: true }));
  });
  await settle();
  expect(writes.filter((w) => w.method === "PATCH")).toEqual([]);
  await act(async () => root.unmount());
});
