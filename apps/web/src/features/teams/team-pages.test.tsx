import { afterEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();

const team = (id: string, name: string) => ({
  id,
  name,
  goal: "",
  context: "",
  canvas: { x: 0, y: 0, w: 360, h: 280 },
  version: 1,
  members: [],
});
const ALPHA = team("t-alpha", "Alpha");
const BETA = team("t-beta", "Beta");
/** On the second page of the list: a screen that must show it reads it by id. */
const ZULU = team("t-zulu", "Zulu");

const requests: string[] = [];
globalThis.fetch = (async (input: URL | Request | string) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  requests.push(`${url.pathname}${url.search}`);
  if (url.pathname === "/api/teams")
    return url.searchParams.get("cursor")
      ? Response.json({ items: [ZULU], nextCursor: null })
      : Response.json({ items: [ALPHA, BETA], nextCursor: "next" });
  if (url.pathname === `/api/teams/${ZULU.id}`) return Response.json({ team: ZULU });
  return Response.json({ error: { code: "TEST", message: url.pathname } }, { status: 404 });
}) as typeof fetch;

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
});
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 80))));

type Seen = { names: string[]; unread: string[]; long: boolean; more: () => void };

async function mount(keep: string[]) {
  requests.length = 0;
  const { useTeamPages } = await import("./use-teams");
  let seen: Seen = { names: [], unread: [], long: false, more: () => {} };
  function Probe() {
    const list = useTeamPages({}, keep);
    seen = {
      names: (list.teams ?? []).map((t) => t.name),
      unread: list.unread,
      long: list.long,
      more: list.more,
    };
    return null;
  }
  const host = win.document.createElement("div");
  win.document.body.replaceChildren(host);
  await act(async () => {
    root = createRoot(host as unknown as Element);
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Probe />
      </QueryClientProvider>,
    );
  });
  const at = () => seen;
  // Before the list answers, every kept team still has to be sent by a form.
  expect(at().unread).toEqual(keep);
  await settle();
  return at;
}

test("a kept team past the first page is read by id, and moves into place when its page loads", async () => {
  const at = await mount([ZULU.id]);
  expect(requests).toEqual(["/api/teams", `/api/teams/${ZULU.id}`]);
  expect(at().names).toEqual(["Alpha", "Beta", "Zulu"]);
  expect(at().unread).toEqual([]);
  expect(at().long).toBe(true);
  await act(async () => at().more());
  await settle();
  expect(requests).toContain("/api/teams?cursor=next");
  expect(at().names).toEqual(["Alpha", "Beta", "Zulu"]);
});

test("a kept team that cannot be read is not shown, and is not sent either", async () => {
  const at = await mount(["t-gone"]);
  expect(at().names).toEqual(["Alpha", "Beta"]);
  expect(at().unread).toEqual([]);
});
