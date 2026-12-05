import { afterEach, expect, test } from "bun:test";

import { setupDom } from "../skills/dom-env";

const win = setupDom();
const { showMessage } = await import("./message-row");

const scrollIntoView = win.HTMLElement.prototype.scrollIntoView;
afterEach(() => {
  win.HTMLElement.prototype.scrollIntoView = scrollIntoView;
  win.document.body.innerHTML = "";
});

const rect = (top: number, height: number) => ({ top, bottom: top + height, height }) as DOMRect;
const frames = (n: number) => new Promise((done) => setTimeout(done, n * 20));

/** A log 600px tall with one row at `top`. `landings` is where the row is after each `scrollIntoView`. */
function log(top: number, landings: number[]) {
  const box = win.document.createElement("div");
  box.dataset.slot = "message-scroller-viewport";
  const row = win.document.createElement("div");
  row.id = "message-m1";
  box.append(row);
  win.document.body.append(box);
  let at = top;
  const asked: (ScrollBehavior | undefined)[] = [];
  box.getBoundingClientRect = () => rect(0, 600);
  row.getBoundingClientRect = () => rect(at, 40);
  Object.defineProperties(box, {
    scrollTop: { value: 5000 },
    clientHeight: { value: 600 },
    scrollHeight: { value: 20000 },
  });
  win.HTMLElement.prototype.scrollIntoView = function (how) {
    asked.push((how as ScrollIntoViewOptions).behavior);
    at = landings[asked.length - 1] ?? at;
  };
  return { asked, box };
}

test("a far message whose rows above had guessed heights is brought back until it is in the middle", async () => {
  const { asked } = log(-60_000, [-900, 90, 280]);
  showMessage("m1");
  await frames(8);
  expect(asked).toEqual(["auto", "auto", "auto"]);
});

test("a message close to the screen is scrolled to smoothly, once", async () => {
  const { asked } = log(-200, [280]);
  showMessage("m1");
  await frames(8);
  expect(asked).toEqual(["smooth"]);
});

test("the person scrolling ends the correcting", async () => {
  const { asked, box } = log(-60_000, [-900, 90, 280]);
  showMessage("m1");
  box.dispatchEvent(new win.Event("wheel"));
  await frames(8);
  expect(asked).toEqual(["auto"]);
});

test("a jump tells the list to stop following the newest message, as a wheel going up", () => {
  const { box } = log(-60_000, [280]);
  const told: number[] = [];
  box.addEventListener("wheel", (e) => told.push((e as unknown as WheelEvent).deltaY));
  showMessage("m1");
  // A wheel that does not go up puts a list at its end back in follow mode (`PinnedViewport` in message-list.tsx).
  expect(told).toEqual([-1]);
});
