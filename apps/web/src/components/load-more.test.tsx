import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";

import { setupDom } from "../features/skills/dom-env";

const win = setupDom();
const { LoadMore } = await import("./load-more");

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  win.document.body.innerHTML = "";
});

// A browser that anchors the scroll to the end of the list keeps that end in view when a page is added above it: the new rows are
// skipped over, and the end never leaves the screen to ask again. happy-dom lays nothing out, so the style is what is checked.
test("the end of a list is never what the browser anchors the scroll to", async () => {
  const host = win.document.createElement("ul");
  win.document.body.append(host);
  const root = createRoot(host as never);
  roots.push(root);
  await act(async () =>
    root.render(<LoadMore as="li" hasMore loading={false} onMore={() => {}} />),
  );
  expect(host.firstElementChild!.className).toContain("[overflow-anchor:none]");
});

// An observer reports once when it starts watching. This one always finds the element in view, as an end that never leaves the screen.
function alwaysInView() {
  const state = { reports: 0 };
  class InView {
    constructor(private report: (seen: { isIntersecting: boolean }[]) => void) {}
    observe() {
      state.reports += 1;
      this.report([{ isIntersecting: true }]);
    }
    disconnect() {}
  }
  Object.assign(globalThis, { IntersectionObserver: InView });
  return state;
}

test("an end still in view after a page arrives asks for the next one, a few times and no more", async () => {
  const before = globalThis.IntersectionObserver;
  alwaysInView();
  let asked = 0;
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as never);
  roots.push(root);
  const draw = (loading: boolean) =>
    act(async () =>
      root.render(<LoadMore hasMore loading={loading} onMore={() => void (asked += 1)} />),
    );
  await draw(false);
  expect(asked).toBe(1);
  // A page is read and arrives (or fails): the same end is still on screen.
  for (let page = 0; page < 10; page++) {
    await draw(true);
    await draw(false);
  }
  // Bounded, so a server that keeps failing is not asked for ever. The button still works.
  expect(asked).toBe(5);
  Object.assign(globalThis, { IntersectionObserver: before });
});
