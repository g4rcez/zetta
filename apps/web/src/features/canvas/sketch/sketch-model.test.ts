import { parseDrawingScene } from "@g4rcez/components/drawing-editor-scene";
import { expect, test } from "bun:test";

import {
  DEFAULT_STYLE,
  erasable,
  fitView,
  hasRoom,
  hitLayer,
  imageLayer,
  layerRect,
  panelFields,
  pruneAssets,
  removeLayers,
  resizeLayer,
  restyleLayer,
  sceneFrom,
  shapeLayer,
  textLayer,
  toPage,
  toScreen,
  withErase,
  withLayer,
  withStroke,
  zoomAt,
  type Ink,
  type PaintLayer,
  type Point,
} from "./sketch-model";

const ink: Ink = { color: "#1e1e1e", size: 5, erase: false, pen: false };
const line: Point[] = [
  { x: 100, y: 100 },
  { x: 200, y: 100 },
  { x: 300, y: 150 },
];
const measure = (text: string, size: number) => text.length * size * 0.5;

test("a missing or unreadable scene opens as a blank white page", () => {
  for (const saved of [undefined, null, "nope", { version: 9 }]) {
    const scene = sceneFrom(saved);
    expect(scene.layers).toEqual([]);
    expect(scene.background).toBe("#ffffff");
  }
});

test("a saved scene opens as it was saved", () => {
  const scene = withStroke(sceneFrom(undefined), line, ink, 1);
  expect(sceneFrom(JSON.parse(JSON.stringify(scene)))).toEqual(scene);
});

test("pencil strokes of the same look go into one layer; a different opacity starts another", () => {
  let scene = withStroke(sceneFrom(undefined), line, ink, 1);
  scene = withStroke(scene, line, ink, 1);
  expect(scene.layers).toHaveLength(1);
  expect((scene.layers[0] as PaintLayer).strokes).toHaveLength(2);
  scene = withStroke(scene, line, ink, 0.5);
  expect(scene.layers).toHaveLength(2);
  scene = withLayer(scene, shapeLayer("rectangle", { x: 0, y: 0, w: 50, h: 50 }, DEFAULT_STYLE));
  scene = withStroke(scene, line, ink, 0.5);
  expect(scene.layers).toHaveLength(4);
});

test("everything the editor makes is accepted by the library's parser", () => {
  let scene = withStroke(sceneFrom(undefined), line, { ...ink, pen: true }, 1);
  scene = withLayer(scene, shapeLayer("ellipse", { x: 10, y: 10, w: 80, h: 40 }, DEFAULT_STYLE));
  scene = withLayer(scene, textLayer({ x: 5, y: 5 }, "hello\nworld", DEFAULT_STYLE, measure));
  scene = withLayer(scene, imageLayer("a1", { x: 0, y: 0, w: 10, h: 10 }, 1), {
    a1: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  });
  scene = withErase(scene, line, 20, new Set());
  expect(() => parseDrawingScene(scene)).not.toThrow();
});

test("stroke points are stored relative to the page and kept short", () => {
  const scene = withStroke(sceneFrom(undefined), [{ x: 500, y: 350 }], ink, 1);
  const stroke = (scene.layers[0] as PaintLayer).strokes[0]!;
  expect(stroke.points).toEqual([{ x: 0.5, y: 0.5 }]);
});

test("the eraser wipes ink it reaches and removes a shape it touches", () => {
  let scene = withStroke(sceneFrom(undefined), line, ink, 1);
  scene = withLayer(
    scene,
    shapeLayer(
      "rectangle",
      { x: 600, y: 400, w: 100, h: 100 },
      { ...DEFAULT_STYLE, fill: "#ffc9c9" },
    ),
  );
  const shape = scene.layers[1]!;
  const near = [{ x: 150, y: 100 }];
  const erased = withErase(scene, near, 30, new Set());
  expect((erased.layers[0] as PaintLayer).strokes.at(-1)?.erase).toBe(true);
  expect(erased.layers).toHaveLength(2);
  expect(erasable(scene, { x: 650, y: 450 }, 30)).toEqual([shape.id]);
  expect(withErase(scene, [{ x: 650, y: 450 }], 30, new Set([shape.id])).layers).toHaveLength(1);
  // Ink the path does not reach is left alone.
  const far = withErase(scene, [{ x: 900, y: 650 }], 10, new Set());
  expect((far.layers[0] as PaintLayer).strokes).toHaveLength(1);
});

test("a shape without fill is picked on its outline, a filled one anywhere inside", () => {
  let scene = withLayer(
    sceneFrom(undefined),
    shapeLayer("rectangle", { x: 100, y: 100, w: 200, h: 100 }, DEFAULT_STYLE),
  );
  expect(hitLayer(scene, { x: 200, y: 150 }, 4)).toBeUndefined();
  expect(hitLayer(scene, { x: 100, y: 150 }, 4)?.kind).toBe("shape");
  scene = withLayer(
    sceneFrom(undefined),
    shapeLayer(
      "rectangle",
      { x: 100, y: 100, w: 200, h: 100 },
      { ...DEFAULT_STYLE, fill: "#a5d8ff" },
    ),
  );
  expect(hitLayer(scene, { x: 200, y: 150 }, 4)?.kind).toBe("shape");
  expect(hitLayer(scene, { x: 500, y: 500 }, 4)).toBeUndefined();
});

test("ink is picked near its line, and the top layer wins", () => {
  let scene = withStroke(sceneFrom(undefined), line, ink, 1);
  expect(hitLayer(scene, { x: 150, y: 101 }, 4)?.kind).toBe("paint");
  expect(hitLayer(scene, { x: 150, y: 300 }, 4)).toBeUndefined();
  scene = withLayer(
    scene,
    shapeLayer(
      "rectangle",
      { x: 100, y: 90, w: 300, h: 100 },
      { ...DEFAULT_STYLE, fill: "#a5d8ff" },
    ),
  );
  expect(hitLayer(scene, { x: 150, y: 101 }, 4)?.kind).toBe("shape");
});

test("the box of ink covers where it was drawn, not the whole page", () => {
  const scene = withStroke(sceneFrom(undefined), line, ink, 1);
  const rect = layerRect(scene, scene.layers[0]!)!;
  expect(rect.x).toBeCloseTo(97.5, 0);
  expect(rect.x + rect.w).toBeCloseTo(302.5, 0);
  expect(rect.h).toBeLessThan(80);
});

test("resizing: a shape stretches, an image and a text keep their proportions", () => {
  let scene = withLayer(
    sceneFrom(undefined),
    shapeLayer("rectangle", { x: 100, y: 100, w: 200, h: 100 }, DEFAULT_STYLE),
  );
  const shapeId = scene.layers[0]!.id;
  const stretched = resizeLayer(scene, shapeId, "se", { x: 500, y: 250 }, false, measure)
    .layers[0]!;
  expect([stretched.x, stretched.y, stretched.width, stretched.height]).toEqual([
    100, 100, 400, 150,
  ]);
  const kept = resizeLayer(scene, shapeId, "se", { x: 500, y: 250 }, true, measure).layers[0]!;
  expect(kept.width / kept.height).toBeCloseTo(2, 1);
  // Dragging past the opposite corner flips the shape instead of giving it a negative size.
  const flipped = resizeLayer(scene, shapeId, "se", { x: 50, y: 60 }, false, measure).layers[0]!;
  expect([flipped.x, flipped.y]).toEqual([50, 60]);
  expect(flipped.width).toBe(50);

  scene = withLayer(sceneFrom(undefined), imageLayer("a", { x: 0, y: 0, w: 200, h: 100 }, 1), {
    a: "data:image/png;base64,AA==",
  });
  const grown = resizeLayer(scene, scene.layers[0]!.id, "se", { x: 400, y: 200 }, false, measure)
    .layers[0]!;
  expect(grown.width / grown.height).toBeCloseTo(2, 1);

  scene = withLayer(
    sceneFrom(undefined),
    textLayer({ x: 100, y: 100 }, "abc", DEFAULT_STYLE, measure),
  );
  const text = scene.layers[0]!;
  const bigger = resizeLayer(
    scene,
    text.id,
    "se",
    { x: text.x + text.width * 2, y: text.y + text.height * 2 },
    false,
    measure,
  ).layers[0]!;
  expect(bigger.kind === "text" && bigger.fontSize).toBe(68);
});

test("changing a style setting changes the selected layer", () => {
  let scene = withLayer(
    sceneFrom(undefined),
    shapeLayer("rectangle", { x: 0, y: 0, w: 50, h: 50 }, DEFAULT_STYLE),
  );
  const id = scene.layers[0]!.id;
  scene = restyleLayer(scene, id, { ...DEFAULT_STYLE, fill: "#ffc9c9" }, "fill", measure);
  expect(scene.layers[0]).toMatchObject({ fill: "#ffc9c9" });
  scene = restyleLayer(scene, id, { ...DEFAULT_STYLE, opacity: 0.5 }, "opacity", measure);
  expect(scene.layers[0]!.opacity).toBe(0.5);
  expect(() => parseDrawingScene(scene)).not.toThrow();
});

test("the library's limits stop more strokes, and a deleted picture leaves the scene", () => {
  let scene = sceneFrom(undefined);
  for (let i = 0; i < 2000; i++) scene = withStroke(scene, [{ x: i % 900, y: 10 }], ink, 1);
  expect(hasRoom(scene, { strokes: 1 })).toBe(false);
  expect(withStroke(scene, line, ink, 1)).toBe(scene);

  let pictures = withLayer(sceneFrom(undefined), imageLayer("a", { x: 0, y: 0, w: 5, h: 5 }, 1), {
    a: "data:image/png;base64,AA==",
  });
  expect(Object.keys(pruneAssets(pictures).assets)).toEqual(["a"]);
  pictures = removeLayers(pictures, [pictures.layers[0]!.id]);
  expect(pictures.assets).toEqual({});
});

test("what the panel offers follows the tool or the selected layer", () => {
  expect(panelFields("eraser", undefined)).toEqual(["size"]);
  expect(panelFields("select", undefined)).toEqual([]);
  expect(panelFields("rectangle", undefined)).toContain("fill");
  const shape = shapeLayer("ellipse", { x: 0, y: 0, w: 10, h: 10 }, DEFAULT_STYLE);
  expect(panelFields("select", shape)).toContain("fill");
  expect(panelFields("hand", shape)).toEqual([]);
});

test("zooming keeps the page point under the pointer, and fitting centres the page", () => {
  const view = { zoom: 1, x: 40, y: 20 };
  const before = toPage(view, 300, 200);
  const zoomed = zoomAt(view, 2.5, 300, 200);
  expect(toPage(zoomed, 300, 200).x).toBeCloseTo(before.x, 6);
  expect(toPage(zoomed, 300, 200).y).toBeCloseTo(before.y, 6);
  expect(toScreen(zoomed, before).x).toBeCloseTo(300, 6);
  expect(zoomAt(view, 100, 0, 0).zoom).toBe(8);
  const fit = fitView({ width: 1200, height: 800 }, { width: 1000, height: 700 });
  expect(fit.x).toBeGreaterThan((1200 - 1000 * fit.zoom) / 2);
  expect(fitView({ width: 600, height: 800 }, { width: 1000, height: 700 }).x).toBeGreaterThan(0);
  expect(fit.zoom).toBeLessThanOrEqual(2);
});
