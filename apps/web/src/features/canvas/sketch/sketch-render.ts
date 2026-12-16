import type {
  DrawingLayer,
  DrawingPoint,
  DrawingScene,
  DrawingStroke,
} from "@g4rcez/components/drawing-editor-scene";

import {
  HANDLES,
  canResize,
  handlePoints,
  isPlain,
  layerQuad,
  layerRect,
  toScreen,
  type View,
} from "./sketch-model";

/**
 * Draws a scene on a canvas. The layer drawing follows the library's renderer step by step (the same transforms and the same order), so
 * what is on screen is what `exportDrawingPng` writes. Only plain layers are drawn; see `isPlain`.
 */

export type SketchImages = ReadonlyMap<string, CanvasImageSource>;

const SELECTION = "#6965db";
const HANDLE_SIZE = 9;

function clipPath(ctx: CanvasRenderingContext2D, points: DrawingPoint[]) {
  ctx.beginPath();
  points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
  ctx.clip("evenodd");
}

function strokePath(ctx: CanvasRenderingContext2D, stroke: DrawingStroke, scene: DrawingScene) {
  ctx.save();
  if (stroke.mask) clipPath(ctx, stroke.mask);
  ctx.scale(1 / scene.width, 1 / scene.height);
  ctx.globalCompositeOperation = stroke.erase ? "destination-out" : "source-over";
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = stroke.size;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (stroke.dynamics) {
    for (let i = 0; i < stroke.points.length; i++) {
      const point = stroke.points[i]!;
      const previous = stroke.points[Math.max(0, i - 1)]!;
      const distance = Math.hypot(
        (point.x - previous.x) * scene.width,
        (point.y - previous.y) * scene.height,
      );
      const steps = Math.max(1, Math.ceil(distance / Math.max(0.25, stroke.size / 8)));
      for (let step = 0; step <= steps; step++) {
        const t = step / steps;
        const pressure = (previous.pressure ?? 1) * (1 - t) + (point.pressure ?? 1) * t;
        ctx.beginPath();
        ctx.arc(
          (previous.x + (point.x - previous.x) * t) * scene.width,
          (previous.y + (point.y - previous.y) * t) * scene.height,
          (stroke.size * Math.max(0.05, pressure)) / 2,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    }
  } else {
    ctx.beginPath();
    stroke.points.forEach((p, i) =>
      i === 0
        ? ctx.moveTo(p.x * scene.width, p.y * scene.height)
        : ctx.lineTo(p.x * scene.width, p.y * scene.height),
    );
    if (stroke.points.length === 1) {
      const p = stroke.points[0]!;
      ctx.arc(p.x * scene.width, p.y * scene.height, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else ctx.stroke();
  }
  ctx.restore();
}

function drawLayer(
  ctx: CanvasRenderingContext2D,
  layer: DrawingLayer,
  scene: DrawingScene,
  images: SketchImages,
) {
  ctx.save();
  ctx.translate(layer.x + layer.width / 2, layer.y + layer.height / 2);
  ctx.rotate((layer.rotation * Math.PI) / 180);
  ctx.scale(layer.width, layer.height);
  ctx.translate(-0.5, -0.5);
  if (layer.kind === "image") {
    const image = images.get(layer.asset);
    if (image) ctx.drawImage(image, 0, 0, 1, 1);
  } else if (layer.kind === "paint") {
    for (const stroke of layer.strokes) strokePath(ctx, stroke, scene);
  } else if (layer.kind === "text") {
    ctx.scale(1 / layer.width, 1 / layer.height);
    ctx.fillStyle = layer.color;
    ctx.font = `${layer.fontSize}px sans-serif`;
    ctx.textBaseline = "top";
    layer.text
      .split("\n")
      .forEach((line, i) => ctx.fillText(line, 0, i * layer.fontSize * 1.2, layer.width));
  } else if (layer.kind === "shape") {
    ctx.beginPath();
    if (layer.shape === "ellipse") ctx.ellipse(0.5, 0.5, 0.5, 0.5, 0, 0, Math.PI * 2);
    else ctx.rect(0, 0, 1, 1);
    ctx.fillStyle = layer.fill;
    ctx.fill();
    if (layer.strokeWidth) {
      ctx.lineWidth = layer.strokeWidth / layer.width;
      ctx.strokeStyle = layer.stroke;
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** Ink that erases, or that is see-through, is drawn on its own surface first so the layer is composited once, as the library does. */
const needsSurface = (layer: DrawingLayer) =>
  layer.kind === "paint" && (layer.opacity < 1 || layer.strokes.some((s) => s.erase));

/** Draws the layers in the context's current transform (the page's coordinates). `scratch` is a canvas of the same pixel size. */
export function drawLayers(
  ctx: CanvasRenderingContext2D,
  scene: DrawingScene,
  images: SketchImages,
  scratch: HTMLCanvasElement,
) {
  for (const layer of scene.layers) {
    if (!layer.visible || !layer.opacity || !isPlain(layer)) continue;
    if (!needsSurface(layer)) {
      ctx.save();
      ctx.globalAlpha = layer.opacity;
      drawLayer(ctx, layer, scene, images);
      ctx.restore();
      continue;
    }
    const surface = scratch.getContext("2d")!;
    surface.setTransform(1, 0, 0, 1, 0, 0);
    surface.clearRect(0, 0, scratch.width, scratch.height);
    surface.setTransform(ctx.getTransform());
    drawLayer(surface, layer, scene, images);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = layer.opacity;
    ctx.drawImage(scratch, 0, 0);
    ctx.restore();
  }
}

export type SketchFrame = {
  scene: DrawingScene;
  images: SketchImages;
  view: View;
  selected: string | undefined;
  /** The device pixel ratio the canvas was sized with. */
  ratio: number;
};

/** One frame: the page with its shadow, the layers clipped to the page, and the selection with its handles. */
export function drawFrame(
  canvas: HTMLCanvasElement,
  scratch: HTMLCanvasElement,
  frame: SketchFrame,
) {
  const { scene, images, view, selected, ratio } = frame;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (scratch.width !== canvas.width || scratch.height !== canvas.height) {
    scratch.width = canvas.width;
    scratch.height = canvas.height;
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(ratio * view.zoom, 0, 0, ratio * view.zoom, ratio * view.x, ratio * view.y);
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.28)";
  ctx.shadowBlur = 24 * ratio;
  ctx.shadowOffsetY = 4 * ratio;
  ctx.fillStyle = scene.background === "transparent" ? "#ffffff" : scene.background;
  ctx.fillRect(0, 0, scene.width, scene.height);
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, scene.width, scene.height);
  ctx.clip();
  drawLayers(ctx, scene, images, scratch);
  ctx.restore();

  const layer = selected ? scene.layers.find((l) => l.id === selected) : undefined;
  const quad = layer && isPlain(layer) ? layerQuad(scene, layer) : undefined;
  if (!layer || !quad) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.strokeStyle = SELECTION;
  ctx.fillStyle = "#ffffff";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  quad
    .map((p) => toScreen(view, p))
    .forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.stroke();
  const rect = layerRect(scene, layer);
  if (!rect || !canResize(layer)) return;
  const points = handlePoints(rect);
  for (const handle of HANDLES) {
    const p = toScreen(view, points[handle]);
    ctx.beginPath();
    ctx.rect(p.x - HANDLE_SIZE / 2, p.y - HANDLE_SIZE / 2, HANDLE_SIZE, HANDLE_SIZE);
    ctx.fill();
    ctx.stroke();
  }
}

let measuring: CanvasRenderingContext2D | null | undefined;
/** The width of a line of text as the renderer draws it (system sans-serif). */
export function measureLine(line: string, fontSize: number): number {
  measuring ??= document.createElement("canvas").getContext("2d");
  if (!measuring) return line.length * fontSize * 0.6;
  measuring.font = `${fontSize}px sans-serif`;
  return measuring.measureText(line).width;
}

/** Decodes the pictures of a scene (data URLs) for drawing; one that fails to decode is left out and the rest still show. */
export async function loadImages(scene: DrawingScene, known: SketchImages): Promise<SketchImages> {
  const out = new Map<string, CanvasImageSource>();
  const jobs = Object.entries(scene.assets).map(async ([key, source]) => {
    const cached = known.get(key);
    if (cached) return void out.set(key, cached);
    try {
      const image = new Image();
      image.src = source;
      await image.decode();
      out.set(key, image);
    } catch {
      /* an asset that cannot be decoded stays blank */
    }
  });
  await Promise.all(jobs);
  return out;
}
