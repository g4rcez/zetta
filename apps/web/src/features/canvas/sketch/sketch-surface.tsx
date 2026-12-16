import type { DrawingScene } from "@g4rcez/components/drawing-editor-scene";
import {
  useEffect,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import {
  ERASER_WIDTH,
  PEN_WIDTH,
  canResize,
  dragRect,
  erasable,
  hasRoom,
  hitHandle,
  hitLayer,
  layerById,
  layerRect,
  moveLayer,
  pushPoint,
  resizeLayer,
  shapeLayer,
  toPage,
  withErase,
  withLayer,
  withStroke,
  zoomAt,
  type Handle,
  type Point,
  type SketchStyle,
  type SketchTool,
  type View,
} from "./sketch-model";
import { drawFrame, measureLine, type SketchImages } from "./sketch-render";

/** A text that is about to be written or changed: the editor for it opens at `at`. */
export type TextRequest = { id?: string; at: Point; text: string };

type Gesture =
  | { kind: "pan"; from: Point; view: View }
  | { kind: "draw"; base: DrawingScene; pts: Point[]; pen: boolean }
  | { kind: "erase"; base: DrawingScene; pts: Point[]; removed: Set<string> }
  | { kind: "shape"; base: DrawingScene; from: Point; shape: "rectangle" | "ellipse"; id?: string }
  | { kind: "move"; base: DrawingScene; id: string; from: Point }
  | { kind: "resize"; base: DrawingScene; id: string; handle: Handle }
  | { kind: "text"; at: Point; id?: string };

export type SketchSurfaceProps = {
  /** The accessible name of the drawing area. */
  label: string;
  scene: DrawingScene;
  images: SketchImages;
  tool: SketchTool;
  style: SketchStyle;
  selected: string | undefined;
  view: View;
  size: { width: number; height: number };
  disabled: boolean;
  /** `text`: a text box is open. A press on the page then only closes it (the box commits when it loses focus) and starts nothing. */
  editing: "none" | "text";
  onView: (view: View) => void;
  /** A finished gesture. `selected`: an id selects that layer, `null` clears the selection, `undefined` keeps it. */
  onCommit: (scene: DrawingScene, selected?: string | null) => void;
  onSelect: (id: string | undefined) => void;
  onTool: (tool: SketchTool) => void;
  onEditText: (request: TextRequest) => void;
  /** A stroke or a layer was refused because the sketch is at the library's limits. */
  onLimit: () => void;
};

const CURSOR: Record<SketchTool, string> = {
  select: "default",
  hand: "grab",
  pencil: "crosshair",
  eraser: "crosshair",
  rectangle: "crosshair",
  ellipse: "crosshair",
  text: "text",
};

const HANDLE_REACH = 12;
const HIT_REACH = 6;
/** A shape smaller than this (in page pixels) is a click, not a drag, and draws nothing. */
const MIN_SHAPE = 4;

/** Whether a key press belongs to a text field, not to the editor's shortcuts. */
export function isTyping(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "SELECT");
}

/**
 * The drawing area: one canvas that shows the page, takes the pointer for the active tool and the wheel for pan and zoom. While a
 * gesture runs the result is a `preview` scene drawn on the next frame; it reaches the history only when the pointer is released.
 */
export function SketchSurface(props: SketchSurfaceProps) {
  const { scene, view, size, tool } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const scratch = useMemo(() => document.createElement("canvas"), []);
  const gesture = useRef<Gesture | undefined>(undefined);
  const preview = useRef<DrawingScene | undefined>(undefined);
  const pointers = useRef(new Map<number, Point>());
  const pinch = useRef<{ distance: number; centre: Point } | undefined>(undefined);
  const space = useRef(false);
  const frame = useRef(0);
  const live = useRef(props);
  useEffect(() => {
    live.current = props;
  });
  const ratio = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;

  function draw() {
    frame.current = 0;
    const el = canvas.current;
    if (!el) return;
    const p = live.current;
    drawFrame(el, scratch, {
      scene: preview.current ?? p.scene,
      images: p.images,
      view: p.view,
      selected: p.selected,
      ratio,
    });
  }
  function schedule() {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  }
  // A new scene (a commit, an undo) replaces whatever the last gesture was previewing.
  useEffect(() => {
    preview.current = undefined;
    schedule();
  }, [scene]);
  useEffect(schedule, [props.images, view, props.selected, size.width, size.height]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // The wheel must be a native, non-passive listener: React's is passive and cannot stop the page from scrolling.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = live.current;
      const r = el.getBoundingClientRect();
      // A pinch sends small deltas, a mouse wheel notch sends about 100: the step is capped so a notch zooms by 1.5x, not 2.7x.
      if (e.ctrlKey || e.metaKey) {
        const step = Math.max(-40, Math.min(40, e.deltaY));
        p.onView(
          zoomAt(
            p.view,
            p.view.zoom * Math.exp(-step * 0.01),
            e.clientX - r.left,
            e.clientY - r.top,
          ),
        );
      } else p.onView({ ...p.view, x: p.view.x - e.deltaX, y: p.view.y - e.deltaY });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  // Space held pans with any tool.
  useEffect(() => {
    const key = (down: boolean) => (e: KeyboardEvent) => {
      if (e.key !== " " || isTyping(e.target)) return;
      space.current = down;
      e.preventDefault();
    };
    const onDown = key(true);
    const onUp = key(false);
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
    };
  }, []);

  const screenOf = (e: { clientX: number; clientY: number }): Point => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const pageOf = (e: PointerEventLike, pen = false): Point => {
    const s = screenOf(e);
    const p = toPage(live.current.view, s.x, s.y);
    return pen ? { ...p, pressure: e.pressure || 0.5 } : p;
  };

  function clear() {
    gesture.current = undefined;
    preview.current = undefined;
    schedule();
  }
  /** Ends a gesture with a new scene. The preview stays on screen until the scene prop arrives, so there is no blank frame. */
  function finish(base: DrawingScene, next: DrawingScene, selected?: string | null) {
    gesture.current = undefined;
    if (next === base) {
      preview.current = undefined;
      schedule();
      return;
    }
    live.current.onCommit(next, selected);
  }
  function show(next: DrawingScene) {
    preview.current = next;
    schedule();
  }

  function inkOf(p: SketchSurfaceProps, pen: boolean) {
    return { color: p.style.stroke, size: PEN_WIDTH[p.style.size], erase: false, pen };
  }

  function down(e: ReactPointerEvent<HTMLCanvasElement>) {
    const p = live.current;
    if (p.disabled || p.editing === "text") return;
    const s = screenOf(e);
    pointers.current.set(e.pointerId, s);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (pointers.current.size === 2) {
      clear();
      const [a, b] = [...pointers.current.values()] as [Point, Point];
      pinch.current = {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        centre: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      };
      return;
    }
    if (pointers.current.size > 2) return;
    if (e.button === 1 || space.current || p.tool === "hand") {
      gesture.current = { kind: "pan", from: s, view: p.view };
      return;
    }
    if (e.button !== 0) return;
    const pen = e.pointerType === "pen";
    const at = pageOf(e, pen);
    switch (p.tool) {
      case "pencil": {
        if (!hasRoom(p.scene, { strokes: 1, points: 1 })) return p.onLimit();
        const g: Gesture = { kind: "draw", base: p.scene, pts: [at], pen };
        gesture.current = g;
        show(withStroke(p.scene, g.pts, inkOf(p, pen), p.style.opacity));
        return;
      }
      case "eraser": {
        const removed = new Set(erasable(p.scene, at, ERASER_WIDTH[p.style.size]));
        gesture.current = { kind: "erase", base: p.scene, pts: [at], removed };
        show(withErase(p.scene, [at], ERASER_WIDTH[p.style.size], removed));
        return;
      }
      case "rectangle":
      case "ellipse":
        gesture.current = { kind: "shape", base: p.scene, from: at, shape: p.tool };
        return;
      case "text":
        gesture.current = { kind: "text", at, id: hitLayerOf(p, at, "text") };
        return;
      case "select": {
        const picked = layerById(p.scene, p.selected);
        const rect = picked && layerRect(p.scene, picked);
        if (picked && rect && canResize(picked)) {
          const handle = hitHandle(rect, at, HANDLE_REACH / p.view.zoom);
          if (handle) {
            gesture.current = { kind: "resize", base: p.scene, id: picked.id, handle };
            return;
          }
        }
        const hit = hitLayer(p.scene, at, HIT_REACH / p.view.zoom);
        p.onSelect(hit?.id);
        if (hit) gesture.current = { kind: "move", base: p.scene, id: hit.id, from: at };
        return;
      }
    }
  }

  function move(e: ReactPointerEvent<HTMLCanvasElement>) {
    const p = live.current;
    const s = screenOf(e);
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, s);
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [Point, Point];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const centre = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const zoomed = zoomAt(
        p.view,
        (p.view.zoom * distance) / (pinch.current.distance || 1),
        centre.x,
        centre.y,
      );
      p.onView({
        ...zoomed,
        x: zoomed.x + centre.x - pinch.current.centre.x,
        y: zoomed.y + centre.y - pinch.current.centre.y,
      });
      pinch.current = { distance, centre };
      return;
    }
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "pan") {
      p.onView({ ...g.view, x: g.view.x + s.x - g.from.x, y: g.view.y + s.y - g.from.y });
      return;
    }
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
    const samples = events.length ? events : [e.nativeEvent];
    const gap = Math.max(0.6, 1.2 / p.view.zoom);
    if (g.kind === "draw") {
      let added = false;
      for (const sample of samples) added = pushPoint(g.pts, pageOf(sample, g.pen), gap) || added;
      if (added) show(withStroke(g.base, g.pts, inkOf(p, g.pen), p.style.opacity));
      return;
    }
    if (g.kind === "erase") {
      const width = ERASER_WIDTH[p.style.size];
      let added = false;
      for (const sample of samples) {
        const at = pageOf(sample);
        if (!pushPoint(g.pts, at, gap)) continue;
        added = true;
        for (const id of erasable(g.base, at, width)) g.removed.add(id);
      }
      if (added) show(withErase(g.base, g.pts, width, g.removed));
      return;
    }
    const at = pageOf(e);
    if (g.kind === "shape") {
      const rect = dragRect(g.from, at, e.shiftKey);
      if (rect.w < MIN_SHAPE && rect.h < MIN_SHAPE) return show(g.base);
      if (!hasRoom(g.base, { layers: 1 })) return;
      const layer = shapeLayer(g.shape, rect, p.style);
      g.id ??= layer.id;
      show(withLayer(g.base, { ...layer, id: g.id }));
    } else if (g.kind === "move") {
      show(moveLayer(g.base, g.id, at.x - g.from.x, at.y - g.from.y));
    } else if (g.kind === "resize") {
      show(resizeLayer(g.base, g.id, g.handle, at, e.shiftKey, measureLine));
    }
  }

  function up(e: ReactPointerEvent<HTMLCanvasElement>) {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = undefined;
    const g = gesture.current;
    const p = live.current;
    if (!g) return;
    if (g.kind === "pan") {
      gesture.current = undefined;
      return;
    }
    if (g.kind === "text") {
      gesture.current = undefined;
      const text = g.id ? layerById(p.scene, g.id) : undefined;
      p.onEditText(
        text?.kind === "text"
          ? { id: text.id, at: { x: text.x, y: text.y }, text: text.text }
          : { at: g.at, text: "" },
      );
      return;
    }
    const next = preview.current ?? g.base;
    if (g.kind === "shape") {
      // A shape that was only clicked has nothing to keep; a finished one is selected and the pointer goes back to the arrow.
      if (next === g.base || !g.id) return clear();
      p.onTool("select");
      return finish(g.base, next, g.id);
    }
    finish(g.base, next);
  }

  function cancel(e: ReactPointerEvent<HTMLCanvasElement>) {
    pointers.current.delete(e.pointerId);
    pinch.current = undefined;
    clear();
  }

  function doubleClick(e: ReactMouseEvent<HTMLCanvasElement>) {
    const p = live.current;
    if (p.disabled || p.tool !== "select") return;
    const at = pageOf(e);
    const hit = hitLayer(p.scene, at, HIT_REACH / p.view.zoom);
    if (hit?.kind === "text")
      p.onEditText({ id: hit.id, at: { x: hit.x, y: hit.y }, text: hit.text });
  }

  return (
    <canvas
      ref={canvas}
      aria-label={props.label}
      width={Math.max(1, Math.round(size.width * ratio))}
      height={Math.max(1, Math.round(size.height * ratio))}
      style={{ width: size.width, height: size.height, cursor: CURSOR[tool], touchAction: "none" }}
      className="absolute inset-0 select-none"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
      onDoubleClick={doubleClick}
    />
  );
}

type PointerEventLike = { clientX: number; clientY: number; pressure?: number };

/** The id of a layer of this kind under the point, for the text tool to edit it instead of starting a new one. */
function hitLayerOf(p: SketchSurfaceProps, at: Point, kind: "text"): string | undefined {
  const hit = hitLayer(p.scene, at, HIT_REACH / p.view.zoom);
  return hit?.kind === kind ? hit.id : undefined;
}
