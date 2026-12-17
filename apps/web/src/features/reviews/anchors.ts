/**
 * The geometry of a review's notes, kept apart from the page so it can be tested: where a click or a drag lands on the picture, what a
 * pin looks like, when a pin shows over a video, and what a key does on the player. Positions are shares of the picture's width and
 * height (0 to 1), so they hold at any size.
 */
export type NoteAnchor =
  | { kind: "none" }
  | { kind: "time"; timeMs: number }
  | { kind: "point"; x: number; y: number; timeMs?: number }
  | { kind: "region"; x: number; y: number; w: number; h: number; timeMs?: number };

export type Rect = { left: number; top: number; width: number; height: number };
export type Spot = { x: number; y: number };

export const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** Where a pointer is on the picture, as shares of it. A pointer outside the picture lands on its edge. */
export function spotIn(rect: Rect, clientX: number, clientY: number): Spot {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: clamp01((clientX - rect.left) / rect.width),
    y: clamp01((clientY - rect.top) / rect.height),
  };
}

/** A drag shorter than this (in shares of the picture) is a click: a spot, not an area. */
export const DRAG_MIN = 0.015;

/** A click is a spot; a drag is the area between its two ends. `timeMs` is the moment of a video, when there is one. */
export function anchorFromDrag(from: Spot, to: Spot, timeMs?: number): NoteAnchor {
  const at = timeMs === undefined ? {} : { timeMs: Math.max(0, Math.round(timeMs)) };
  const w = Math.abs(to.x - from.x);
  const h = Math.abs(to.y - from.y);
  if (w < DRAG_MIN && h < DRAG_MIN) return { kind: "point", x: from.x, y: from.y, ...at };
  return {
    kind: "region",
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    w: Math.max(w, DRAG_MIN),
    h: Math.max(h, DRAG_MIN),
    ...at,
  };
}

/** The place of a pin or an area over the picture, as percentages for `left`, `top`, `width` and `height`. */
export function pinStyle(
  a: NoteAnchor,
): { left: string; top: string; width?: string; height?: string } | null {
  const pct = (n: number) => `${Math.round(n * 10_000) / 100}%`;
  if (a.kind === "point") return { left: pct(a.x), top: pct(a.y) };
  if (a.kind === "region")
    return { left: pct(a.x), top: pct(a.y), width: pct(a.w), height: pct(a.h) };
  return null;
}

/** How long a pin stays on a video, either side of its moment. */
export const PIN_WINDOW_MS = 1500;

/** Whether a note's pin shows now. On a picture every pin shows; on a video a pin with a moment shows near it. */
export function pinVisible(a: NoteAnchor, currentMs: number | null): boolean {
  if (a.kind === "none" || a.kind === "time") return false;
  if (a.timeMs === undefined || currentMs === null) return true;
  return Math.abs(currentMs - a.timeMs) <= PIN_WINDOW_MS;
}

/** The moment a note was pinned to, if it has one. */
export const momentOf = (a: NoteAnchor): number | null =>
  a.kind === "none" ? null : (a.timeMs ?? null);

/** `0:02.1` for 2,100 ms, the way the player and the notes read. */
export function clockOf(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 100));
  return `${Math.floor(total / 600)}:${String(Math.floor(total / 10) % 60).padStart(2, "0")}.${total % 10}`;
}

/** One frame at 30 frames a second. The player does not say its frame rate, so a frame step is this. */
export const FRAME_MS = 1000 / 30;

export type StageKey = { type: "toggle" } | { type: "seek"; byMs: number } | { type: "mute" };

type KeyEvent = {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
};

/** What a key does on a video stage: Space plays or pauses, J and L go a second back or on, the arrows a frame (a second with Shift), M mutes. */
export function stageKey(e: KeyEvent): StageKey | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  switch (e.key) {
    case " ":
      return { type: "toggle" };
    case "j":
    case "J":
      return { type: "seek", byMs: -1000 };
    case "l":
    case "L":
      return { type: "seek", byMs: 1000 };
    case "ArrowLeft":
      return { type: "seek", byMs: e.shiftKey ? -1000 : -FRAME_MS };
    case "ArrowRight":
      return { type: "seek", byMs: e.shiftKey ? 1000 : FRAME_MS };
    case "m":
    case "M":
      return { type: "mute" };
    default:
      return null;
  }
}
