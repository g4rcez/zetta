import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
const { MessageList } = await import("./message-list");
type Row = import("./chat-rows").Row;

const ROW = 100;
const VIEW = 400;

const row = (seq: number): Row => ({
  id: `m${seq}`,
  seq,
  role: "user",
  content: `line ${seq}`,
  status: "complete",
  createdAt: "2026-11-03T12:00:00.000Z",
});
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => row(from + i));

/** happy-dom lays nothing out: every row is `ROW` tall, stacked in document order, inside a log `VIEW` tall that scrolls. */
const rect = (top: number, height: number) => ({ top, bottom: top + height, height }) as DOMRect;
const proto = win.HTMLElement.prototype;
const measure = proto.getBoundingClientRect;
const rowsIn = (box: Element) => [...box.querySelectorAll("[data-message-id]")];
/** The element that scrolls (the content inside it has the role of a log too). */
const VIEWPORT = '[data-slot="message-scroller-viewport"]';
const isLog = (el: Element) => el.matches(VIEWPORT);
beforeEach(() => {
  proto.getBoundingClientRect = function (this: HTMLElement) {
    if (isLog(this)) return rect(0, VIEW);
    const log = this.closest(VIEWPORT);
    if (!log || !this.hasAttribute("data-message-id")) return rect(0, 0);
    return rect(rowsIn(log).indexOf(this) * ROW - log.scrollTop, ROW);
  };
  Object.defineProperty(proto, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return isLog(this) ? rowsIn(this).length * ROW : 0;
    },
  });
  Object.defineProperty(proto, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return isLog(this) ? VIEW : 0;
    },
  });
});

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  win.document.body.innerHTML = "";
  proto.getBoundingClientRect = measure;
  delete (proto as unknown as Record<string, unknown>).scrollHeight;
  delete (proto as unknown as Record<string, unknown>).clientHeight;
});
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))));

async function mount(rows: Row[]) {
  const loads: number[] = [];
  const client = new QueryClient();
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as never);
  roots.push(root);
  const render = async (next: Row[], hasMore = true) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <MessageList
            rows={next}
            bots={[]}
            authorOf={() => ({ name: "Ana" })}
            busy={false}
            label="Conversation"
            actions={{ onReact: () => {}, onReply: () => {}, onSaveToMemory: () => {} }}
            older={{ hasMore, loading: false, load: () => loads.push(1) }}
          />
        </QueryClientProvider>,
      ),
    );
    await settle();
  };
  await render(rows);
  const log = host.querySelector(VIEWPORT) as unknown as HTMLElement;
  const scrollTo = (top: number) =>
    act(async () => {
      // The wheel is how a person leaves the bottom: the log stops following it.
      log.dispatchEvent(new win.WheelEvent("wheel", { deltaY: -1, bubbles: true }) as never);
      log.scrollTop = top;
      log.dispatchEvent(new win.Event("scroll") as unknown as Event);
    });
  /** Where a message sits on screen, from the top of the log. */
  const place = (id: string) =>
    log.querySelector(`[data-message-id="${id}"]`)!.getBoundingClientRect().top;
  return { host: host as unknown as HTMLElement, log, loads, render, scrollTo, place };
}

const button = (host: HTMLElement) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Load older messages");

test("opening a chat reads nothing older; scrolling up to the top does, and so does the button", async () => {
  const { host, loads, scrollTo } = await mount(range(21, 50));
  expect(loads).toHaveLength(0);
  await scrollTo(2000);
  await scrollTo(1500);
  expect(loads).toHaveLength(0);
  await scrollTo(100);
  expect(loads).toHaveLength(1);
  // Moving down near the top asks for nothing.
  await scrollTo(300);
  expect(loads).toHaveLength(1);
  await act(async () => button(host)!.click());
  expect(loads).toHaveLength(2);
});

test("with nothing older there is no button", async () => {
  const { host, render } = await mount(range(1, 5));
  await render(range(1, 5), false);
  expect(button(host)).toBeUndefined();
});

test("rows added above, or leaving the top, do not move what is on screen", async () => {
  const { render, scrollTo, place, log } = await mount(range(21, 50));
  await scrollTo(250);
  const before = place("m25");
  // An older page of ten arrives in front.
  await render(range(11, 50));
  expect(place("m25")).toBe(before);
  expect(log.scrollTop).toBe(1250);
  // New messages push the three oldest rows out of what is held.
  await render(range(14, 53));
  expect(place("m25")).toBe(before);
});

test("each day divider sticks to the top of the log and is opaque, so the next day covers the one above it", async () => {
  const days = ["2026-11-03T12:00:00.000Z", "2026-11-04T12:00:00.000Z", "2026-11-05T12:00:00.000Z"];
  const rows = days.flatMap((createdAt, d) =>
    [1, 2].map((n) => ({ ...row(d * 2 + n), createdAt })),
  );
  const { host } = await mount(rows);
  // Read the attributes of every element: a selector on this window can miss.
  const dividers = [...host.querySelectorAll("div")].filter(
    (el) => el.getAttribute("role") === "separator",
  );
  expect(dividers).toHaveLength(3);
  for (const divider of dividers) {
    const classes = divider.className.split(/\s+/);
    expect(classes).toContain("sticky");
    expect(classes).toContain("top-0");
    expect(classes).toContain("bg-background");
    expect(classes).toContain("z-10");
  }
});
