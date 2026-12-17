import { describe, expect, test } from "bun:test";
import {
  DRAG_MIN,
  FRAME_MS,
  anchorFromDrag,
  clockOf,
  momentOf,
  pinStyle,
  pinVisible,
  spotIn,
  stageKey,
} from "./anchors";

const rect = { left: 100, top: 50, width: 400, height: 200 };
const key = (k: string, extra: Partial<Parameters<typeof stageKey>[0]> = {}) =>
  stageKey({ key: k, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...extra });

describe("spotIn", () => {
  test("is a share of the picture, whatever its size", () => {
    expect(spotIn(rect, 300, 150)).toEqual({ x: 0.5, y: 0.5 });
    expect(spotIn(rect, 100, 50)).toEqual({ x: 0, y: 0 });
    expect(spotIn(rect, 500, 250)).toEqual({ x: 1, y: 1 });
    expect(spotIn({ ...rect, width: 800, height: 400 }, 500, 250)).toEqual({ x: 0.5, y: 0.5 });
  });
  test("a pointer outside the picture lands on its edge", () => {
    expect(spotIn(rect, 0, 9999)).toEqual({ x: 0, y: 1 });
    expect(spotIn(rect, 9999, -10)).toEqual({ x: 1, y: 0 });
  });
  test("a picture with no size has no spot", () => {
    expect(spotIn({ left: 0, top: 0, width: 0, height: 0 }, 5, 5)).toEqual({ x: 0, y: 0 });
  });
});

describe("anchorFromDrag", () => {
  test("a click is a spot, with the moment of a video", () => {
    expect(anchorFromDrag({ x: 0.3, y: 0.4 }, { x: 0.3, y: 0.4 }, 2100.4)).toEqual({
      kind: "point",
      x: 0.3,
      y: 0.4,
      timeMs: 2100,
    });
    expect(anchorFromDrag({ x: 0.3, y: 0.4 }, { x: 0.3 + DRAG_MIN / 2, y: 0.4 })).toEqual({
      kind: "point",
      x: 0.3,
      y: 0.4,
    });
  });
  test("a drag is the area between its ends, whichever way it goes", () => {
    const a = anchorFromDrag({ x: 0.6, y: 0.7 }, { x: 0.2, y: 0.1 });
    expect(a.kind).toBe("region");
    if (a.kind !== "region") return;
    expect(a.x).toBeCloseTo(0.2);
    expect(a.y).toBeCloseTo(0.1);
    expect(a.w).toBeCloseTo(0.4);
    expect(a.h).toBeCloseTo(0.6);
  });
  test("an area never leaves the picture when its ends are inside it", () => {
    const a = anchorFromDrag({ x: 0.9, y: 0.9 }, { x: 1, y: 1 });
    expect(a.kind).toBe("region");
    if (a.kind !== "region") return;
    expect(a.x + a.w).toBeLessThanOrEqual(1.0000001);
  });
});

describe("pins", () => {
  test("their place is in percentages", () => {
    expect(pinStyle({ kind: "point", x: 0.25, y: 0.75 })).toEqual({ left: "25%", top: "75%" });
    expect(pinStyle({ kind: "region", x: 0.1, y: 0.2, w: 0.5, h: 0.25 })).toEqual({
      left: "10%",
      top: "20%",
      width: "50%",
      height: "25%",
    });
    expect(pinStyle({ kind: "time", timeMs: 5 })).toBeNull();
    expect(pinStyle({ kind: "none" })).toBeNull();
  });
  test("a pin on a video shows near its moment; on a picture it always shows", () => {
    const pin = { kind: "point", x: 0.5, y: 0.5, timeMs: 5000 } as const;
    expect(pinVisible(pin, 5000)).toBe(true);
    expect(pinVisible(pin, 6400)).toBe(true);
    expect(pinVisible(pin, 6600)).toBe(false);
    expect(pinVisible(pin, 3400)).toBe(false);
    expect(pinVisible({ kind: "point", x: 0.5, y: 0.5 }, null)).toBe(true);
    expect(pinVisible({ kind: "point", x: 0.5, y: 0.5 }, 9000)).toBe(true);
    expect(pinVisible({ kind: "time", timeMs: 5000 }, 5000)).toBe(false);
  });
  test("the moment of a note", () => {
    expect(momentOf({ kind: "time", timeMs: 900 })).toBe(900);
    expect(momentOf({ kind: "point", x: 0, y: 0 })).toBeNull();
    expect(momentOf({ kind: "none" })).toBeNull();
  });
});

describe("clockOf", () => {
  test("reads like the player", () => {
    expect(clockOf(0)).toBe("0:00.0");
    expect(clockOf(2100)).toBe("0:02.1");
    expect(clockOf(61_900)).toBe("1:01.9");
    expect(clockOf(-3)).toBe("0:00.0");
  });
});

describe("stageKey", () => {
  test("play, a second, a frame, mute", () => {
    expect(key(" ")).toEqual({ type: "toggle" });
    expect(key("j")).toEqual({ type: "seek", byMs: -1000 });
    expect(key("L")).toEqual({ type: "seek", byMs: 1000 });
    expect(key("ArrowLeft")).toEqual({ type: "seek", byMs: -FRAME_MS });
    expect(key("ArrowRight")).toEqual({ type: "seek", byMs: FRAME_MS });
    expect(key("ArrowRight", { shiftKey: true })).toEqual({ type: "seek", byMs: 1000 });
    expect(key("m")).toEqual({ type: "mute" });
  });
  test("a shortcut with a modifier belongs to the browser, and other keys do nothing", () => {
    expect(key("l", { metaKey: true })).toBeNull();
    expect(key("ArrowLeft", { ctrlKey: true })).toBeNull();
    expect(key("a")).toBeNull();
    expect(key("Enter")).toBeNull();
  });
});
