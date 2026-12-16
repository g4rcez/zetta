import {
  createDrawingScene,
  DRAWING_LIMITS,
  drawingLocalPoint,
  drawingReorder,
  drawingWorldPoint,
  parseDrawingScene,
  transformDrawingLayers,
  type DrawingLayer,
  type DrawingPoint,
  type DrawingScene,
  type DrawingStroke,
} from "@g4rcez/components/drawing-editor-scene";
import { uuidv7 } from "@zetta/core/uuid";

/**
 * The sketch editor's model: pure functions over the library's `DrawingScene`, so a sketch saved by the library's own editor still opens
 * and the PNG export (the library's) is the same picture. Nothing here touches the DOM or a canvas.
 *
 * Ink (pencil and eraser) goes into paint layers that cover the whole page; a rectangle, an ellipse, a text and an image are layers of
 * their own. A layer that has a parent, a mask, effects or a blend (made by the library's editor) is kept as it is but not drawn or
 * edited here.
 */

export type Point = DrawingPoint;
export type Rect = { x: number; y: number; w: number; h: number };
type Layer<K extends DrawingLayer["kind"]> = Extract<DrawingLayer, { kind: K }>;
export type PaintLayer = Layer<"paint">;
export type ShapeLayer = Layer<"shape">;
export type TextLayer = Layer<"text">;
export type ImageLayer = Layer<"image">;

export const SKETCH_TOOLS = [
  "select",
  "hand",
  "pencil",
  "eraser",
  "rectangle",
  "ellipse",
  "text",
] as const;
export type SketchTool = (typeof SKETCH_TOOLS)[number];

export const SKETCH_SIZES = ["small", "medium", "large"] as const;
export type SketchSize = (typeof SKETCH_SIZES)[number];

/** One "size" setting drives the pencil, the outline of a shape, the eraser and the font. */
export const PEN_WIDTH: Record<SketchSize, number> = { small: 2, medium: 5, large: 10 };
export const SHAPE_STROKE: Record<SketchSize, number> = { small: 2, medium: 4, large: 8 };
export const ERASER_WIDTH: Record<SketchSize, number> = { small: 16, medium: 36, large: 72 };
export const FONT_SIZE: Record<SketchSize, number> = { small: 22, medium: 34, large: 52 };

export const STROKE_COLORS = ["#1e1e1e", "#e03131", "#2f9e44", "#1971c2", "#f08c00", "#9c36b5"];
export const FILL_COLORS = ["transparent", "#ffc9c9", "#b2f2bb", "#a5d8ff", "#ffec99", "#eebefa"];

export type SketchStyle = { stroke: string; fill: string; size: SketchSize; opacity: number };
export const DEFAULT_STYLE: SketchStyle = {
  stroke: "#1e1e1e",
  fill: "transparent",
  size: "medium",
  opacity: 1,
};

export const PAGE_WIDTH = 1000;
export const PAGE_HEIGHT = 700;
const LINE_HEIGHT = 1.2;

const round = (n: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** A scene saved earlier, or a blank white page when there is none (or what is saved cannot be read any more). */
export function sceneFrom(saved: unknown): DrawingScene {
  if (saved) {
    try {
      return parseDrawingScene(saved);
    } catch {
      /* a scene that does not parse starts over */
    }
  }
  return { ...createDrawingScene(PAGE_WIDTH, PAGE_HEIGHT), background: "#ffffff" };
}

/** True when the editor can draw and edit the layer; any other layer is kept untouched. */
export function isPlain(layer: DrawingLayer): boolean {
  return (
    (layer.kind === "paint" ||
      layer.kind === "image" ||
      layer.kind === "text" ||
      layer.kind === "shape") &&
    !layer.parent &&
    !layer.mask &&
    !layer.softMask &&
    !layer.effects &&
    !layer.blend
  );
}
const editable = (layer: DrawingLayer) => isPlain(layer) && layer.visible && !layer.locked;

export const isTransparent = (color: string) =>
  color === "transparent" || (color.length === 9 && color.endsWith("00"));

// ---- Limits -----------------------------------------------------------------------------------------------------------------

type Need = { layers?: number; strokes?: number; points?: number; assets?: number };
/** Whether the library's limits (layers, strokes, points, assets) leave room for more; a scene past them cannot be saved. */
export function hasRoom(scene: DrawingScene, need: Need): boolean {
  let strokes = 0;
  let points = 0;
  for (const layer of scene.layers) {
    if (layer.kind !== "paint") continue;
    strokes += layer.strokes.length;
    for (const s of layer.strokes) points += s.points.length;
  }
  return (
    scene.layers.length + (need.layers ?? 0) <= DRAWING_LIMITS.layers &&
    strokes + (need.strokes ?? 0) <= DRAWING_LIMITS.strokes &&
    points + (need.points ?? 0) <= DRAWING_LIMITS.points &&
    Object.keys(scene.assets).length + (need.assets ?? 0) <= DRAWING_LIMITS.assets
  );
}

export const sceneBytes = (scene: DrawingScene) =>
  new TextEncoder().encode(JSON.stringify(scene)).length;

/** Drops the pictures no layer uses any more, so a deleted image does not stay in what is saved. */
export function pruneAssets(scene: DrawingScene): DrawingScene {
  const used = new Set(scene.layers.flatMap((l) => (l.kind === "image" ? [l.asset] : [])));
  const keys = Object.keys(scene.assets);
  if (keys.every((k) => used.has(k))) return scene;
  return {
    ...scene,
    assets: Object.fromEntries(keys.filter((k) => used.has(k)).map((k) => [k, scene.assets[k]!])),
  };
}

// ---- Geometry ---------------------------------------------------------------------------------------------------------------

export const boundsOf = (points: Point[]): Rect => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};
const grow = (r: Rect, by: number): Rect => ({
  x: r.x - by,
  y: r.y - by,
  w: r.w + by * 2,
  h: r.h + by * 2,
});
const overlaps = (a: Rect, b: Rect) =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

/** The box of a layer in its own unit square (0..1). Ink covers only where it was drawn; `undefined` is a paint layer with no ink. */
function unitBox(scene: DrawingScene, layer: DrawingLayer): Rect | undefined {
  if (layer.kind !== "paint") return { x: 0, y: 0, w: 1, h: 1 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of layer.strokes) {
    if (s.erase) continue;
    const padX = s.size / 2 / scene.width;
    const padY = s.size / 2 / scene.height;
    for (const p of s.points) {
      x0 = Math.min(x0, p.x - padX);
      x1 = Math.max(x1, p.x + padX);
      y0 = Math.min(y0, p.y - padY);
      y1 = Math.max(y1, p.y + padY);
    }
  }
  return x0 === Infinity ? undefined : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The four corners of what a layer shows, in the page's coordinates, clockwise from the top left. */
export function layerQuad(scene: DrawingScene, layer: DrawingLayer): Point[] | undefined {
  const box = unitBox(scene, layer);
  if (!box) return undefined;
  return [
    { x: box.x, y: box.y },
    { x: box.x + box.w, y: box.y },
    { x: box.x + box.w, y: box.y + box.h },
    { x: box.x, y: box.y + box.h },
  ].map((p) => drawingWorldPoint(p, layer));
}
export function layerRect(scene: DrawingScene, layer: DrawingLayer): Rect | undefined {
  const quad = layerQuad(scene, layer);
  return quad ? boundsOf(quad) : undefined;
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / length, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function strokeHit(scene: DrawingScene, layer: PaintLayer, p: Point, tolerance: number): boolean {
  const ratio = layer.width / scene.width;
  for (const s of layer.strokes) {
    if (s.erase) continue;
    const reach = (s.size * ratio) / 2 + tolerance;
    let previous: Point | undefined;
    for (const raw of s.points) {
      const w = drawingWorldPoint(raw, layer);
      if (distanceToSegment(p, previous ?? w, w) <= reach) return true;
      previous = w;
    }
  }
  return false;
}

/** The top layer under a point of the page. A shape with no fill is only hit on its outline, as in other drawing tools. */
export function hitLayer(
  scene: DrawingScene,
  p: Point,
  tolerance: number,
): DrawingLayer | undefined {
  for (let i = scene.layers.length - 1; i >= 0; i--) {
    const layer = scene.layers[i]!;
    if (!editable(layer)) continue;
    if (layer.kind === "paint") {
      if (strokeHit(scene, layer, p, tolerance)) return layer;
      continue;
    }
    const l = drawingLocalPoint(p, layer);
    const px = l.x * layer.width;
    const py = l.y * layer.height;
    const inside =
      px >= -tolerance &&
      py >= -tolerance &&
      px <= layer.width + tolerance &&
      py <= layer.height + tolerance;
    if (!inside) continue;
    if (layer.kind !== "shape" || !isTransparent(layer.fill)) return layer;
    const reach = tolerance + layer.strokeWidth / 2;
    if (layer.shape === "rectangle") {
      const edge = Math.min(px, layer.width - px, py, layer.height - py);
      if (Math.abs(edge) <= reach) return layer;
    } else {
      const r = Math.hypot((l.x - 0.5) / 0.5, (l.y - 0.5) / 0.5);
      if (Math.abs(1 - r) * (Math.min(layer.width, layer.height) / 2) <= reach) return layer;
    }
  }
  return undefined;
}

// ---- Making layers ----------------------------------------------------------------------------------------------------------

const base = (name: string, opacity: number) => ({
  id: uuidv7(),
  name,
  visible: true,
  locked: false,
  opacity,
  rotation: 0,
});

function paintLayer(scene: DrawingScene, opacity: number): PaintLayer {
  return {
    ...base("ink", opacity),
    kind: "paint",
    x: 0,
    y: 0,
    width: scene.width,
    height: scene.height,
    strokes: [],
  };
}

export function shapeLayer(shape: ShapeLayer["shape"], rect: Rect, style: SketchStyle): ShapeLayer {
  return {
    ...base(shape, style.opacity),
    kind: "shape",
    shape,
    x: round(rect.x, 1),
    y: round(rect.y, 1),
    width: Math.max(1, round(rect.w, 1)),
    height: Math.max(1, round(rect.h, 1)),
    fill: style.fill,
    stroke: style.stroke,
    strokeWidth: SHAPE_STROKE[style.size],
  };
}

export type MeasureLine = (line: string, fontSize: number) => number;
export function textSize(text: string, fontSize: number, measure: MeasureLine) {
  const lines = text.split("\n");
  return {
    width: Math.max(4, Math.ceil(Math.max(...lines.map((l) => measure(l, fontSize))))),
    height: Math.ceil(lines.length * fontSize * LINE_HEIGHT),
  };
}

export function textLayer(
  at: Point,
  text: string,
  style: SketchStyle,
  measure: MeasureLine,
): TextLayer {
  const fontSize = FONT_SIZE[style.size];
  return {
    ...base("text", style.opacity),
    kind: "text",
    text,
    color: style.stroke,
    fontSize,
    x: round(at.x, 1),
    y: round(at.y, 1),
    ...textSize(text, fontSize, measure),
  };
}

export function imageLayer(asset: string, at: Rect, opacity: number): ImageLayer {
  return {
    ...base("image", opacity),
    kind: "image",
    asset,
    x: round(at.x, 1),
    y: round(at.y, 1),
    width: Math.max(1, round(at.w, 1)),
    height: Math.max(1, round(at.h, 1)),
  };
}

export function withLayer(
  scene: DrawingScene,
  layer: DrawingLayer,
  assets?: Record<string, string>,
): DrawingScene {
  return {
    ...scene,
    assets: assets ? { ...scene.assets, ...assets } : scene.assets,
    layers: [...scene.layers, layer],
  };
}

// ---- Ink --------------------------------------------------------------------------------------------------------------------

export type Ink = { color: string; size: number; erase: boolean; pen: boolean };

/** A pencil stroke continues the top layer when that is a paint layer drawn the same way; anything else starts a new one. */
export function inkTarget(scene: DrawingScene, opacity: number): PaintLayer | undefined {
  const top = scene.layers.at(-1);
  return top && top.kind === "paint" && editable(top) && top.opacity === opacity ? top : undefined;
}

function toLocal(p: Point, layer: DrawingLayer): Point {
  const l = drawingLocalPoint(p, layer);
  return {
    x: round(l.x, 5),
    y: round(l.y, 5),
    ...(p.pressure === undefined ? {} : { pressure: round(p.pressure, 2) }),
  };
}

/** The line keeps the width it was drawn with when the layer was scaled afterwards. */
function strokeIn(
  scene: DrawingScene,
  layer: PaintLayer,
  points: Point[],
  ink: Ink,
): DrawingStroke {
  return {
    points: points.map((p) => toLocal(p, layer)),
    color: ink.color,
    size: round(clamp((ink.size * scene.width) / layer.width, 0.5, 256), 2),
    erase: ink.erase,
    ...(ink.pen ? { dynamics: true } : {}),
  };
}

/** `scene` with a pencil stroke added; the same scene when the limits leave no room. */
export function withStroke(
  scene: DrawingScene,
  points: Point[],
  ink: Ink,
  opacity: number,
): DrawingScene {
  if (!points.length || !hasRoom(scene, { strokes: 1, points: points.length })) return scene;
  const target = inkTarget(scene, opacity);
  if (!target && !hasRoom(scene, { layers: 1, strokes: 1, points: points.length })) return scene;
  const layer = target ?? paintLayer(scene, opacity);
  const next: PaintLayer = {
    ...layer,
    strokes: [...layer.strokes, strokeIn(scene, layer, points, ink)],
  };
  return {
    ...scene,
    layers: target
      ? scene.layers.map((l) => (l.id === next.id ? next : l))
      : [...scene.layers, next],
  };
}

/**
 * The eraser: it wipes the ink it passes over (a stroke that erases, in every paint layer it reaches) and removes a whole shape, text or
 * image it touches. `removed` holds the ids of the layers the path has touched so far.
 */
export function withErase(
  scene: DrawingScene,
  points: Point[],
  size: number,
  removed: ReadonlySet<string>,
): DrawingScene {
  const path = grow(boundsOf(points), size / 2);
  const ink: Ink = { color: "#000000", size, erase: true, pen: false };
  let budget = scene;
  const layers = scene.layers.flatMap((layer): DrawingLayer[] => {
    if (removed.has(layer.id)) return [];
    if (layer.kind !== "paint" || !editable(layer)) return [layer];
    const rect = layerRect(scene, layer);
    if (!rect || !overlaps(rect, path) || !hasRoom(budget, { strokes: 1, points: points.length }))
      return [layer];
    const next = { ...layer, strokes: [...layer.strokes, strokeIn(scene, layer, points, ink)] };
    budget = { ...budget, layers: budget.layers.map((l) => (l.id === next.id ? next : l)) };
    return [next];
  });
  return { ...scene, layers };
}

/** The layers (not ink) a round eraser of this size touches at a point. */
export function erasable(scene: DrawingScene, p: Point, size: number): string[] {
  const out: string[] = [];
  for (const layer of scene.layers) {
    if (layer.kind === "paint" || !editable(layer)) continue;
    if (hitLayer({ ...scene, layers: [layer] }, p, size / 2)) out.push(layer.id);
  }
  return out;
}

/** Adds a point to a stroke being drawn unless it is closer than `gap` to the last one: fewer points, the same line. */
export function pushPoint(points: Point[], p: Point, gap: number): boolean {
  const last = points.at(-1);
  if (last && Math.hypot(p.x - last.x, p.y - last.y) < gap) return false;
  points.push(p);
  return true;
}

// ---- Editing ----------------------------------------------------------------------------------------------------------------

export const layerById = (scene: DrawingScene, id: string | undefined) =>
  id ? scene.layers.find((l) => l.id === id) : undefined;

export function updateLayer(scene: DrawingScene, id: string, next: DrawingLayer): DrawingScene {
  return { ...scene, layers: scene.layers.map((l) => (l.id === id ? next : l)) };
}

export function removeLayers(scene: DrawingScene, ids: readonly string[]): DrawingScene {
  const gone = new Set(ids);
  return pruneAssets({ ...scene, layers: scene.layers.filter((l) => !gone.has(l.id)) });
}

export function duplicateLayer(
  scene: DrawingScene,
  id: string,
): { scene: DrawingScene; id: string } | undefined {
  const layer = layerById(scene, id);
  if (!layer || !editable(layer) || !hasRoom(scene, { layers: 1 })) return undefined;
  const copy = { ...layer, id: uuidv7(), x: layer.x + 20, y: layer.y + 20 } as DrawingLayer;
  return { scene: withLayer(scene, copy), id: copy.id };
}

export function reorderLayer(scene: DrawingScene, id: string, direction: -1 | 1): DrawingScene {
  return drawingReorder(scene, [id], direction);
}

export function moveLayer(scene: DrawingScene, id: string, dx: number, dy: number): DrawingScene {
  try {
    return transformDrawingLayers(scene, [id], { kind: "move", dx, dy });
  } catch {
    return scene;
  }
}

/** Applies one changed style setting to a layer: its colour, fill, size or opacity, whichever the layer has. */
export function restyleLayer(
  scene: DrawingScene,
  id: string,
  style: SketchStyle,
  changed: keyof SketchStyle,
  measure: MeasureLine,
): DrawingScene {
  const layer = layerById(scene, id);
  if (!layer || !editable(layer)) return scene;
  if (changed === "opacity") return updateLayer(scene, id, { ...layer, opacity: style.opacity });
  if (layer.kind === "shape") {
    const patch =
      changed === "stroke"
        ? { stroke: style.stroke }
        : changed === "fill"
          ? { fill: style.fill }
          : { strokeWidth: SHAPE_STROKE[style.size] };
    return updateLayer(scene, id, { ...layer, ...patch });
  }
  if (layer.kind === "text") {
    if (changed === "stroke") return updateLayer(scene, id, { ...layer, color: style.stroke });
    if (changed === "size") {
      const fontSize = FONT_SIZE[style.size];
      return updateLayer(scene, id, {
        ...layer,
        fontSize,
        ...textSize(layer.text, fontSize, measure),
      });
    }
    return scene;
  }
  if (layer.kind === "paint" && changed === "stroke")
    return updateLayer(scene, id, {
      ...layer,
      strokes: layer.strokes.map((s) => (s.erase ? s : { ...s, color: style.stroke })),
    });
  return scene;
}

/** What a selected layer says about itself, to show its style in the panel. */
export function styleOf(layer: DrawingLayer, from: SketchStyle): SketchStyle {
  const next = { ...from, opacity: layer.opacity };
  if (layer.kind === "shape") return { ...next, stroke: layer.stroke, fill: layer.fill };
  if (layer.kind === "text") return { ...next, stroke: layer.color };
  if (layer.kind === "paint") {
    const ink = layer.strokes.find((s) => !s.erase);
    return ink ? { ...next, stroke: ink.color } : next;
  }
  return next;
}

// ---- Resizing ---------------------------------------------------------------------------------------------------------------

export const HANDLES = ["nw", "ne", "se", "sw"] as const;
export type Handle = (typeof HANDLES)[number];

export function handlePoints(rect: Rect): Record<Handle, Point> {
  return {
    nw: { x: rect.x, y: rect.y },
    ne: { x: rect.x + rect.w, y: rect.y },
    se: { x: rect.x + rect.w, y: rect.y + rect.h },
    sw: { x: rect.x, y: rect.y + rect.h },
  };
}
const OPPOSITE: Record<Handle, Handle> = { nw: "se", ne: "sw", se: "nw", sw: "ne" };

export function hitHandle(rect: Rect, p: Point, radius: number): Handle | undefined {
  const points = handlePoints(rect);
  return HANDLES.find((h) => Math.hypot(points[h].x - p.x, points[h].y - p.y) <= radius);
}

/** A rotated layer can be moved but not resized from its corners. */
export const canResize = (layer: DrawingLayer) => editable(layer) && layer.rotation === 0;

/**
 * `scene` (as it was when the drag began) with the layer resized so the corner `handle` follows `to` and the opposite corner stays. A
 * shape stretches freely (Shift keeps its proportions); an image, a text and ink scale evenly.
 */
export function resizeLayer(
  scene: DrawingScene,
  id: string,
  handle: Handle,
  to: Point,
  keepRatio: boolean,
  measure: MeasureLine,
): DrawingScene {
  const layer = layerById(scene, id);
  const rect = layer && layerRect(scene, layer);
  if (!layer || !rect || !canResize(layer)) return scene;
  const corner = handlePoints(rect)[handle];
  const anchor = handlePoints(rect)[OPPOSITE[handle]];
  const east = corner.x > anchor.x;
  const south = corner.y > anchor.y;
  const fx = (to.x - anchor.x) / (corner.x - anchor.x || 1);
  const fy = (to.y - anchor.y) / (corner.y - anchor.y || 1);
  const even = clamp((Math.max(fx, 0) + Math.max(fy, 0)) / 2, 0.02, 40);
  const place = (w: number, h: number) => ({
    x: round(east ? anchor.x : anchor.x - w, 1),
    y: round(south ? anchor.y : anchor.y - h, 1),
  });
  if (layer.kind === "paint") {
    try {
      return transformDrawingLayers(scene, [id], { kind: "scale", factor: even, origin: anchor });
    } catch {
      return scene;
    }
  }
  if (layer.kind === "text") {
    const fontSize = Math.round(clamp(layer.fontSize * even, 6, 400));
    const size = textSize(layer.text, fontSize, measure);
    return updateLayer(scene, id, {
      ...layer,
      fontSize,
      ...size,
      ...place(size.width, size.height),
    });
  }
  if (layer.kind === "shape" && !keepRatio) {
    const r = dragRect(anchor, to, false);
    return updateLayer(scene, id, {
      ...layer,
      x: round(r.x, 1),
      y: round(r.y, 1),
      width: Math.max(4, round(r.w, 1)),
      height: Math.max(4, round(r.h, 1)),
    });
  }
  const w = Math.max(4, layer.width * even);
  const h = Math.max(4, layer.height * even);
  return updateLayer(scene, id, {
    ...layer,
    ...place(w, h),
    width: round(w, 1),
    height: round(h, 1),
  });
}

/** A rectangle from two corners of a drag; Shift makes it a square. */
export function dragRect(a: Point, b: Point, square: boolean): Rect {
  let dx = b.x - a.x;
  let dy = b.y - a.y;
  if (square) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * side;
    dy = Math.sign(dy || 1) * side;
  }
  return {
    x: Math.min(a.x, a.x + dx),
    y: Math.min(a.y, a.y + dy),
    w: Math.abs(dx),
    h: Math.abs(dy),
  };
}

// ---- The view ---------------------------------------------------------------------------------------------------------------

/** `x` and `y` are where the page's top left sits on screen, in CSS pixels. */
export type View = { zoom: number; x: number; y: number };
/** The width the style panel takes at the left edge, which a fitted page keeps clear of. */
const PANEL_SPACE = 150;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

export const toPage = (view: View, sx: number, sy: number): Point => ({
  x: (sx - view.x) / view.zoom,
  y: (sy - view.y) / view.zoom,
});
export const toScreen = (view: View, p: Point): Point => ({
  x: p.x * view.zoom + view.x,
  y: p.y * view.zoom + view.y,
});

export function fitView(
  stage: { width: number; height: number },
  scene: { width: number; height: number },
  margin = 72,
): View {
  // On a wide screen the page is centred beside the style panel on the left, not under it.
  const left = stage.width >= 900 ? PANEL_SPACE : 0;
  const room = { width: stage.width - left, height: stage.height };
  const zoom = clamp(
    Math.min((room.width - margin * 2) / scene.width, (room.height - margin * 2) / scene.height),
    MIN_ZOOM,
    2,
  );
  return {
    zoom,
    x: left + (room.width - scene.width * zoom) / 2,
    y: (room.height - scene.height * zoom) / 2,
  };
}

/** Zooms to `zoom` keeping the page point under the screen point (sx, sy) where it is. */
export function zoomAt(view: View, zoom: number, sx: number, sy: number): View {
  const next = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  const page = toPage(view, sx, sy);
  return { zoom: next, x: sx - page.x * next, y: sy - page.y * next };
}

// ---- The style panel --------------------------------------------------------------------------------------------------------

export type StyleField = keyof SketchStyle;

/** The settings the panel offers: those of the active tool, or of the selected layer when the arrow is active. */
export function panelFields(tool: SketchTool, selected: DrawingLayer | undefined): StyleField[] {
  if (tool === "select") {
    if (!selected || !isPlain(selected)) return [];
    if (selected.kind === "shape") return ["stroke", "fill", "size", "opacity"];
    if (selected.kind === "text") return ["stroke", "size", "opacity"];
    if (selected.kind === "paint") return ["stroke", "opacity"];
    return ["opacity"];
  }
  if (tool === "pencil") return ["stroke", "size", "opacity"];
  if (tool === "eraser") return ["size"];
  if (tool === "rectangle" || tool === "ellipse") return ["stroke", "fill", "size", "opacity"];
  if (tool === "text") return ["stroke", "size", "opacity"];
  return [];
}
