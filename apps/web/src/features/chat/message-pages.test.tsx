import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
const { queryClient } = await import("@/lib/query-client");
const { refresh } = await import("@/lib/live-events");
const { useMessages } = await import("./use-messages");
const { useReactions } = await import("./use-reactions");
const { usePollActions } = await import("./use-poll-actions");
const { useEditMessage } = await import("./use-edit-message");
const { usePins } = await import("./use-pins");
const { messagesKey, reloadMessages } = await import("./message-cache");
type Message = import("./chat-client").Message;

/** The server's page size here, so a handful of messages makes several pages. */
const PAGE = 10;

const message = (seq: number): Message => ({
  id: `m${seq}`,
  seq,
  role: "user",
  content: `line ${seq}`,
  status: "complete",
  createdAt: "2026-11-01T10:00:00Z",
});
let rows: Message[] = [];
const say = (...seqs: number[]) => rows.push(...seqs.map(message));
let calls: string[] = [];
let refused = false;
/** While set, a read of an older page waits for it. */
let gate: Promise<void> | undefined;
/** While true, a read of the messages (or a write) waits until the test releases it with `answer`. */
let holdReads = false;
let holdWrites = false;
let waiting: { method: string; release: () => void }[] = [];
let pinned: { messageId: string }[] = [];

/** The server builds the answer when the request arrives; a held one is only given later. */
const fakeFetch = (async (input: URL | Request | string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  const response = await serve(input, init);
  if (method === "GET" ? holdReads : holdWrites)
    await new Promise<void>((release) => waiting.push({ method, release }));
  return response;
}) as typeof fetch;

const serve = async (input: URL | Request | string, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = init?.method ?? "GET";
  calls.push(`${method} ${url.pathname}${url.search}`);
  if (url.pathname === "/api/conversations/c1/messages") {
    const before = url.searchParams.get("cursor");
    // The server reads the rows when the request arrives, then takes its time to answer.
    const all = rows.filter((m) => !before || m.seq < Number(before));
    const items = all.slice(-PAGE).map((m) => ({ ...m }));
    if (before && gate) await gate;
    return Response.json({
      items,
      nextCursor: all.length > PAGE ? String(items[0]!.seq) : null,
    });
  }
  if (url.pathname === "/api/conversations/c1/pins") {
    if (method === "POST") pinned = [JSON.parse(String(init?.body)) as { messageId: string }];
    return Response.json({ items: pinned, nextCursor: null });
  }
  if (refused) return Response.json({ error: { code: "NO", message: "no" } }, { status: 409 });
  const edited = url.pathname.match(/messages\/(m\d+)$/);
  if (edited && method === "PATCH") {
    const { content } = JSON.parse(String(init?.body)) as { content: string };
    rows = rows.map((m) => (m.id === edited[1] ? { ...m, content } : m));
    return Response.json({ message: rows.find((m) => m.id === edited[1]) });
  }
  return Response.json({});
};

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = fakeFetch;
});
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  queryClient.clear();
  win.document.body.innerHTML = "";
  globalThis.fetch = realFetch;
  rows = [];
  calls = [];
  refused = false;
  gate = undefined;
  holdReads = false;
  holdWrites = false;
  waiting = [];
  pinned = [];
});

const settle = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

type Api = {
  history: ReturnType<typeof useMessages>;
  react: ReturnType<typeof useReactions>;
  polls: ReturnType<typeof usePollActions>;
  edit: ReturnType<typeof useEditMessage>;
  pins: ReturnType<typeof usePins>;
  errors: unknown[];
};

async function mount() {
  let api!: Api;
  const errors: unknown[] = [];
  const fail = (e: unknown) => void errors.push(e);
  function Probe() {
    const history = useMessages("c1");
    const react = useReactions("c1", fail);
    const polls = usePollActions("c1", fail);
    const edit = useEditMessage({
      conversationId: "c1",
      submit: async (id, content) => {
        const r = await fetch(`http://api.test/api/conversations/c1/messages/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ content }),
        });
        return ((await r.json()) as { message: Message }).message;
      },
    });
    const pins = usePins("c1", fail);
    api = { history, react, polls, edit, pins, errors };
    return null;
  }
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as never);
  roots.push(root);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    ),
  );
  await settle();
  return { api: () => api, unmount: () => act(async () => root.unmount()) };
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);
const seqs = (api: () => Api) => api().history.messages.map((m) => m.seq);
const byId = (api: () => Api, id: string) => api().history.messages.find((m) => m.id === id)!;
const loadOlder = async (api: () => Api) => {
  await act(async () => void (await api().history.loadOlder()));
  await settle();
};
const reread = async () => {
  await act(async () => queryClient.invalidateQueries({ queryKey: messagesKey("c1") }));
  await settle();
};

test("older pages go in front, and a new message that moves the newest page leaves no hole and no repeat", async () => {
  say(...range(1, 30));
  const { api } = await mount();
  expect(seqs(api)).toEqual(range(21, 30));
  expect(api().history.older.hasMore).toBe(true);
  await loadOlder(api);
  expect(seqs(api)).toEqual(range(11, 30));

  const before = byId(api, "m25");
  say(31, 32, 33);
  await reread();
  // Both pages are read again, each from where the one before it ends: the oldest rows leave, nothing is skipped.
  expect(seqs(api)).toEqual(range(14, 33));
  // A message that moved to another place keeps its object, so its row does not draw again.
  expect(byId(api, "m25")).toBe(before);

  await loadOlder(api);
  expect(seqs(api)).toEqual(range(4, 33));
  await loadOlder(api);
  expect(seqs(api)).toEqual(range(1, 33));
  expect(api().history.older.hasMore).toBe(false);
});

test("a reaction, a vote and an edit reach a message of an older page, and a refusal puts it back", async () => {
  say(...range(1, 25));
  const { api } = await mount();
  await loadOlder(api);
  const old = () => byId(api, "m8");

  await act(async () => void (await api().react(old() as never, "🎉")));
  await settle();
  expect(old().reactions).toEqual([{ emoji: "🎉", count: 1, mine: true }]);
  await act(async () => api().polls.vote(old() as never, ["a"]));
  await settle();
  expect(old().pollVotes?.a).toMatchObject({ count: 1, mine: true });
  await act(async () => void (await api().edit.save(old() as never, "edited line")));
  await settle();
  expect(old().content).toBe("edited line");

  refused = true;
  await act(async () => void (await api().react(old() as never, "👀")));
  await settle();
  expect(old().reactions).toEqual([{ emoji: "🎉", count: 1, mine: true }]);
  await act(async () => api().polls.vote(old() as never, ["b"]));
  await settle();
  expect(old().pollVotes?.b).toBeUndefined();
  expect(api().errors).toHaveLength(2);
  // The rollback took back one message's votes, not the pages.
  expect(seqs(api)).toEqual(range(6, 25));
});

test("a live change that arrives while an older page is being read is not lost", async () => {
  say(...range(1, 25));
  const { api } = await mount();
  let open!: () => void;
  gate = new Promise<void>((resolve) => (open = resolve));
  let reading!: Promise<boolean>;
  await act(async () => {
    reading = api().history.loadOlder();
  });
  say(26);
  await act(async () => refresh(["conversation:c1"]));
  await act(async () => {
    gate = undefined;
    open();
    await reading;
  });
  await settle(80);
  // Every page held was read again once the older one arrived.
  expect(seqs(api).at(-1)).toBe(26);
  expect(seqs(api)).toEqual(range(seqs(api)[0]!, 26));
  expect(seqs(api)).toHaveLength(2 * PAGE);
});

/** Releases the oldest held request of a method. */
const answer = async (method = "GET") => {
  const next = waiting.find((w) => w.method === method);
  if (!next) throw new Error(`no ${method} is waiting`);
  waiting = waiting.filter((w) => w !== next);
  next.release();
  await settle();
};

/** Starts "load older" with its answer held, so the test can act before the page arrives. */
const startOlder = async (api: () => Api) => {
  holdReads = true;
  let reading!: Promise<boolean>;
  await act(async () => {
    reading = api().history.loadOlder();
  });
  await settle();
  holdReads = false;
  return async () => {
    await answer();
    await act(async () => void (await reading));
  };
};

test("what is written while an older page is being read stays when it arrives", async () => {
  say(...range(1, 25));
  const { api } = await mount();
  const arrive = await startOlder(api);

  await act(async () => void (await api().react(byId(api, "m25") as never, "🎉")));
  await act(async () => api().polls.vote(byId(api, "m24") as never, ["a"]));
  await act(async () => void (await api().edit.save(byId(api, "m23") as never, "edited line")));
  await act(async () => api().pins.setPinned("m22", true));
  await settle();
  await arrive();

  expect(seqs(api)).toEqual(range(6, 25));
  // Pins have a query of their own, which an older page does not write to.
  expect([...api().pins.pinnedIds]).toEqual(["m22"]);
  expect(byId(api, "m23").content).toBe("edited line");
  expect(byId(api, "m25").reactions).toEqual([{ emoji: "🎉", count: 1, mine: true }]);
  expect(byId(api, "m24").pollVotes?.a).toMatchObject({ count: 1, mine: true });
});

test("a refusal that arrives while an older page is being read is not undone by it", async () => {
  say(...range(1, 25));
  const { api } = await mount();
  refused = true;
  holdWrites = true;
  await act(async () => {
    void api().react(byId(api, "m25") as never, "👀");
    api().polls.vote(byId(api, "m24") as never, ["b"]);
  });
  // The read starts while both are shown, and they are refused before it ends.
  const arrive = await startOlder(api);
  await answer("POST");
  await answer("PUT");
  expect(api().errors).toHaveLength(2);
  await arrive();

  expect(seqs(api)).toEqual(range(6, 25));
  expect(byId(api, "m25").reactions ?? []).toEqual([]);
  expect(byId(api, "m24").pollVotes?.b).toBeUndefined();
});

/** Three pages held, and a read of all of them under way with its first request not answered yet. */
async function slowRereadOfThreePages() {
  say(...range(1, 30));
  const { api } = await mount();
  await loadOlder(api);
  await loadOlder(api);
  holdReads = true;
  say(31);
  await act(async () => refresh(["conversation:c1"]));
  await settle();
  calls = [];
  return api;
}
const reads = () => calls.filter((c) => c.startsWith("GET /api/conversations/c1/messages"));

test("live events during a slow read of every page let it finish, then read once more", async () => {
  const api = await slowRereadOfThreePages();
  say(32);
  for (let page = 0; page < 3; page++) {
    await act(async () => refresh(["conversation:c1"]));
    await answer();
  }
  expect(seqs(api).at(-1)).toBe(31);
  for (let page = 0; page < 3; page++) await answer();
  expect(seqs(api).at(-1)).toBe(32);
  expect(waiting).toHaveLength(0);
});

test("reloads a screen asks for during a slow read of every page let it finish, then read once more", async () => {
  const api = await slowRereadOfThreePages();
  say(32);
  // Closing a poll reloads the messages, as a settled turn and the follow-up timer do.
  for (let page = 0; page < 3; page++) {
    await act(async () => api().polls.close(byId(api, "m30") as never));
    await settle();
    await answer();
  }
  expect(seqs(api).at(-1)).toBe(31);
  for (let page = 0; page < 3; page++) await answer();
  expect(seqs(api).at(-1)).toBe(32);
  expect(seqs(api)).toEqual(range(seqs(api)[0]!, 32));
  expect(waiting).toHaveLength(0);
});

test("a reload resolves only once what it was asked for is on screen", async () => {
  // A settled turn drops its streamed rows when this resolves, so the saved reply must be there by then.
  const api = await slowRereadOfThreePages();
  say(32);
  let done = false;
  await act(async () => void reloadMessages(queryClient, "c1").then(() => (done = true)));
  for (let page = 0; page < 3; page++) await answer();
  expect(done).toBe(false);
  for (let page = 0; page < 3; page++) await answer();
  expect(done).toBe(true);
  expect(seqs(api).at(-1)).toBe(32);
  expect(reads()).toHaveLength(5);
});

// "Load older" joins the running read and asks for its own page when that one ends, before or after the read that is owed.
for (const first of ["load older", "the reload"] as const)
  test(`a slow read, then ${first} is asked first: the older page arrives and so does the news`, async () => {
    say(...range(1, 45));
    const { api } = await mount();
    await loadOlder(api);
    holdReads = true;
    await act(async () => refresh(["conversation:c1"]));
    say(46);
    let reading!: Promise<boolean>;
    const asks = [
      () => void (reading = api().history.loadOlder()),
      () => void reloadMessages(queryClient, "c1"),
    ];
    if (first === "the reload") asks.reverse();
    for (const ask of asks) await act(async () => ask());
    for (let i = 0; i < 12 && waiting.length; i++) await answer();
    await act(async () => void (await reading));

    expect(waiting).toHaveLength(0);
    expect(seqs(api).at(-1)).toBe(46);
    expect(seqs(api)).toEqual(range(seqs(api)[0]!, 46));
    expect(seqs(api)).toHaveLength(3 * PAGE);
  });

test("a conversation nobody shows goes back to its newest page", async () => {
  say(...range(1, 30));
  const { api, unmount } = await mount();
  await loadOlder(api);
  const key = messagesKey("c1");
  expect(queryClient.getQueryData<{ pages: unknown[] }>(key)!.pages).toHaveLength(2);
  await unmount();
  await settle();
  expect(queryClient.getQueryData<{ pages: unknown[] }>(key)!.pages).toHaveLength(1);
});
