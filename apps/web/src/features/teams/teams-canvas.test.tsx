import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
// What the canvas library reads from the window; happy-dom lays nothing out.
Object.assign(globalThis, {
  DOMMatrixReadOnly: class {
    m22 = 1;
  },
  scrollTo: () => {},
});

const BOTS = ["a", "b"].map((id) => ({
  id,
  name: id.toUpperCase(),
  onboarded: true,
  kind: "specialist",
}));
/** A team the server holds with members and no lead: it refuses any save that does not name exactly one. */
const original = () => ({
  id: "t1",
  name: "Alpha",
  goal: "",
  context: "",
  version: 1,
  canvas: { x: 0, y: 0, w: 360, h: 280 },
  members: BOTS.map((b, i) => ({
    botId: b.id,
    name: b.name,
    kind: "member",
    roleId: null,
    role: "",
    canvas: { x: 10, y: 40 + i * 60 },
  })),
});
let team = original();
const saves: { members: { kind: string }[] }[] = [];
let refuseAll = false;
globalThis.fetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  if (url.pathname === "/api/teams")
    return Response.json({
      // Two refused teams must not take turns: each reload reads both again.
      items: refuseAll ? [team, { ...team, id: "t2", name: "Beta" }] : [team],
      nextCursor: null,
    });
  if (url.pathname === "/api/bots") return Response.json({ items: BOTS, nextCursor: null });
  if (/^\/api\/teams\/t[12]$/.test(url.pathname) && method !== "GET") {
    const body = JSON.parse(String(init?.body)) as typeof team;
    saves.push(body);
    if (refuseAll || body.members.filter((m) => m.kind === "chief").length !== 1)
      return Response.json(
        { error: { code: "INVALID", message: "Pick exactly one chief for the team." } },
        { status: 400 },
      );
    team = { ...team, ...body, id: "t1", version: team.version + 1 };
    return Response.json({ team });
  }
  return Response.json({ items: [], nextCursor: null });
}) as typeof fetch;

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  saves.length = 0;
  team = original();
});
/** In short steps: React runs the canvas's effects, and so starts its save delay again, only when an `act` ends. */
const wait = async (ms: number) => {
  for (let at = 0; at < ms; at += 100)
    await act(async () => void (await new Promise((r) => setTimeout(r, 100))));
};

async function mount() {
  const { TeamsCanvas } = await import("./teams-canvas");
  const { SidebarDataProvider } = await import("../chat/sidebar-data");
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <SidebarDataProvider>
          <TeamsCanvas />
        </SidebarDataProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  await act(async () => {
    root = createRoot(host as unknown as Element);
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
  });
}

test("a team with members and no lead is saved with one, once", async () => {
  await mount();
  await wait(2600);
  expect(saves).toHaveLength(1);
  expect(saves[0]!.members.map((m) => m.kind)).toEqual(["chief", "member"]);
});

test("a save the server refuses is not sent again and again", async () => {
  refuseAll = true;
  await mount();
  await wait(3800);
  // Once for each team.
  expect(saves.length).toBe(2);
});
