import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
const { QUOTE_CONTEXT, useQuotedPage } = await import("./use-quoted-page");

const roots: ReturnType<typeof createRoot>[] = [];
const flashed: string[] = [];
const scrollIntoView = win.HTMLElement.prototype.scrollIntoView;
const matchMedia = win.matchMedia;
beforeEach(() => {
  win.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    flashed.push(this.id);
  };
  // Reduced motion: scrolled to at once and not flashed.
  win.matchMedia = ((q: string) => ({ matches: q.includes("reduce") })) as never;
});
afterEach(async () => {
  win.HTMLElement.prototype.scrollIntoView = scrollIntoView;
  win.matchMedia = matchMedia;
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  win.document.body.innerHTML = "";
  flashed.length = 0;
});

const msg = (seq: number) => ({ id: `m${seq}`, seq }) as never;
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

type Api = { show: (id: string) => void; held: () => number[] };

/** A list of 100 messages of which the newest 10 are loaded; each older read adds 10 in front. */
function Probe({
  onApi,
  onError,
  fail,
  leave,
}: {
  onApi: (a: Api) => void;
  onError: (e: unknown) => void;
  fail: boolean;
  /** The person goes to another chat while the first older page is read. */
  leave: boolean;
}) {
  const [from, setFrom] = useState(91);
  const [conversationId, setConversationId] = useState("c1");
  const first = useRef(from);
  first.current = from;
  const messages = range(from, 100).map(msg);
  const show = useQuotedPage({
    conversationId,
    messages,
    read: () => ({
      messages: range(first.current, 100).map(msg),
      hasOlder: first.current > 1,
    }),
    loadOlder: async () => {
      if (fail) throw new Error("offline");
      first.current = Math.max(1, first.current - 10);
      setFrom(first.current);
      // Rendered at once, as a browser would before the read answers.
      if (leave) flushSync(() => setConversationId("c2"));
      return true;
    },
    onError,
  });
  onApi({ show, held: () => range(from, 100) });
  return (
    <ul>
      {range(from, 100).map((seq) => (
        <li key={seq} id={`message-m${seq}`} />
      ))}
    </ul>
  );
}

async function mountProbe({
  fail = false,
  leave = false,
  onError = () => {},
}: { fail?: boolean; leave?: boolean; onError?: (e: unknown) => void } = {}) {
  let api!: Api;
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as never);
  roots.push(root);
  await act(async () =>
    root.render(<Probe onApi={(a) => (api = a)} onError={onError} fail={fail} leave={leave} />),
  );
  return () => api;
}
const press = async (api: () => Api, id: string) => {
  await act(async () => {
    api().show(id);
    await new Promise((done) => setTimeout(done, 10));
  });
};

test("a message on screen is scrolled to without reading anything", async () => {
  const api = await mountProbe();
  await press(api, "m95");
  expect(flashed).toEqual(["message-m95"]);
  expect(api().held()).toEqual(range(91, 100));
});

test("a quote of an older message reads back until it is held with rows above it, with no hole, and flashes it", async () => {
  const api = await mountProbe();
  await press(api, "m50");
  const held = api().held();
  expect(held).toEqual(range(held[0]!, 100));
  expect(held.indexOf(50)).toBeGreaterThanOrEqual(QUOTE_CONTEXT);
  expect(flashed).toEqual(["message-m50"]);
});

test("a quote of a message that is gone reads to the start and stops there", async () => {
  const api = await mountProbe();
  await press(api, "m0");
  expect(api().held()).toEqual(range(1, 100));
  expect(flashed).toEqual([]);
});

test("going to another chat ends the reading back", async () => {
  const api = await mountProbe({ leave: true });
  await press(api, "m1");
  await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
  expect(api().held()).toEqual(range(81, 100));
  expect(flashed).toEqual([]);
});

test("a read that fails is told to the page and the list stays as it was", async () => {
  const errors: unknown[] = [];
  const api = await mountProbe({ fail: true, onError: (e) => errors.push(e) });
  await press(api, "m1");
  expect(errors).toHaveLength(1);
  expect(api().held()).toEqual(range(91, 100));
});
