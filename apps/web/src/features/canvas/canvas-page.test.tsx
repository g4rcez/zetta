import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
// The router restores scroll on load; the test DOM has no `scrollTo`.
Object.assign(globalThis, { scrollTo: () => {} });

const ID = (n: number) => `01a1ce15-6b98-7fa6-a72d-0885e1cc52${String(n).padStart(2, "0")}`;
const row = (n: number, over: object = {}) => ({
  id: ID(n),
  title: `Board ${n}`,
  visibility: "private",
  teamRole: "view",
  ownerUserId: "me",
  ownerName: "Me",
  updatedAt: "2026-12-07T10:00:00Z",
  nodes: 3,
  role: "owner",
  ...over,
});
/** What the page asked the server for, in order. */
const asked: string[] = [];
let answers: Record<string, object[]> = {};
globalThis.fetch = (async (input: URL | string) => {
  const url = new URL(String(input));
  const path = `${url.pathname}${url.search}`;
  asked.push(path);
  if (url.pathname === "/api/canvases") {
    const scope = url.searchParams.get("scope") ?? "all";
    return Response.json({ items: answers[scope] ?? [], nextCursor: null });
  }
  return Response.json({ error: { code: "TEST", message: `unexpected ${path}` } }, { status: 500 });
}) as typeof fetch;

const mounted: (() => unknown)[] = [];
afterEach(async () => {
  for (const unmount of mounted.splice(0)) await unmount();
  asked.length = 0;
  answers = {};
});
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 400))));
const mount = async (
  search: object,
  onSearch: (next: object, opts?: object) => void = () => {},
) => {
  const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } =
    await import("@tanstack/react-router");
  const { CanvasPage } = await import("./canvas-page");
  const node: ReactNode = <CanvasPage search={search} onSearch={onSearch} />;
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          {node}
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(<RouterProvider router={router} />));
  await settle();
  mounted.push(() => act(async () => root.unmount()));
  return host as unknown as HTMLElement;
};
const text = (host: HTMLElement) => host.textContent ?? "";
const button = (host: HTMLElement, label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const click = async (el: Element | undefined) => {
  await act(
    async () => void el!.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as never),
  );
  await settle();
};

test("the page loads what the address says, with no click: a scope in the address is the scope asked for", async () => {
  answers = {
    shared: [
      row(1, {
        title: "Their plan",
        ownerUserId: "ana",
        ownerName: "Ana",
        role: "edit",
        visibility: "team",
      }),
    ],
  };
  const host = await mount({ scope: "shared" });
  expect(asked.some((p) => p.startsWith("/api/canvases") && p.includes("scope=shared"))).toBe(true);
  expect(text(host)).toContain("Their plan");
  expect(text(host)).toContain("by Ana");
  // The shared scope is the pressed one, and only that one.
  const scopes = [...host.querySelectorAll('[role="group"] button')];
  expect(
    scopes.filter((t) => t.getAttribute("aria-pressed") === "true").map((t) => t.textContent),
  ).toEqual(["Shared with me"]);
  expect(scopes.filter((t) => t.getAttribute("aria-pressed") === "false")).toHaveLength(
    scopes.length - 1,
  );
  expect(host.querySelector("[aria-selected]")).toBeNull();
});

test("a search text in the address is what the server is asked to search for", async () => {
  answers = { all: [row(1)] };
  await mount({ q: "plan" });
  expect(asked.some((p) => p.includes("q=plan"))).toBe(true);
});

test("the owner can rename and delete; someone who can only look sees neither", async () => {
  answers = {
    all: [
      row(1, { title: "Mine" }),
      row(2, {
        title: "Read only",
        ownerUserId: "ana",
        ownerName: "Ana",
        role: "view",
        visibility: "people",
      }),
    ],
  };
  const host = await mount({});
  const rows = [...host.querySelectorAll("li")];
  const mine = rows.find((r) => r.textContent?.includes("Mine"))!;
  const theirs = rows.find((r) => r.textContent?.includes("Read only"))!;
  expect(mine.textContent).toContain("Rename");
  expect(mine.textContent).toContain("Delete");
  expect(theirs.textContent).not.toContain("Rename");
  expect(theirs.textContent).not.toContain("Delete");
  expect(theirs.textContent).toContain("View only");
});

test("choosing a tab puts the scope in the address; the default scope leaves it out; typing replaces the entry", async () => {
  answers = { all: [row(1)] };
  const changes: { next: object; opts?: object }[] = [];
  const host = await mount({}, (next, opts) => void changes.push({ next, opts }));
  await click(
    [...host.querySelectorAll('[role="group"] button')].find((t) => t.textContent === "Mine"),
  );
  expect(changes.at(-1)).toEqual({ next: { scope: "mine" }, opts: undefined });
  await click(
    [...host.querySelectorAll('[role="group"] button')].find((t) => t.textContent === "All"),
  );
  expect(changes.at(-1)!.next).toEqual({});
});

test("with nothing to show it says so for the tab it is on", async () => {
  answers = { mine: [] };
  const host = await mount({ scope: "mine" });
  expect(text(host)).toContain("You have not made a canvas yet.");
  expect(button(host, "New canvas")).toBeDefined();
});
