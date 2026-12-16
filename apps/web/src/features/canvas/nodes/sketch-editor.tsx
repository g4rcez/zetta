import { exportDrawingPng } from "@g4rcez/components/drawing-editor";
import {
  drawingCommit,
  drawingRedo,
  drawingUndo,
  type DrawingHistory,
  type DrawingScene,
} from "@g4rcez/components/drawing-editor-scene";
import { XIcon } from "@phosphor-icons/react";
import { CANVAS_LIMITS } from "@zetta/core/canvas";
import { uuidv7 } from "@zetta/core/uuid";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

import { ActionHint } from "@/components/action-hint";
import { Editor } from "@/components/editor/editor";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../../chat/chat-client";
import { SketchToolbar, StylePanel, ZoomBar, type SketchActions } from "../sketch/sketch-chrome";
import {
  DEFAULT_STYLE,
  fitView,
  hasRoom,
  imageLayer,
  layerById,
  moveLayer,
  panelFields,
  pruneAssets,
  removeLayers,
  reorderLayer,
  duplicateLayer,
  restyleLayer,
  sceneBytes,
  sceneFrom,
  styleOf,
  textLayer,
  textSize,
  toScreen,
  updateLayer,
  withLayer,
  zoomAt,
  type SketchStyle,
  type SketchTool,
  type StyleField,
  type View,
} from "../sketch/sketch-model";
import { readPicture } from "../sketch/sketch-picture";
import { loadImages, measureLine, type SketchImages } from "../sketch/sketch-render";
import { isTyping, SketchSurface, type TextRequest } from "../sketch/sketch-surface";

const NO_IMAGES: SketchImages = new Map();
const TOOL_KEYS: Record<string, SketchTool> = {
  v: "select",
  h: "hand",
  p: "pencil",
  e: "eraser",
  r: "rectangle",
  o: "ellipse",
  t: "text",
};
const ZOOM_STEP = 1.25;
const NUDGE: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
const PICTURE_TYPES = "image/png,image/jpeg,image/webp,image/gif";
/** A picture put on the page takes at most this share of it. */
const PICTURE_SHARE = 0.6;

function useElementSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () =>
      setSize((s) =>
        s.width === el.clientWidth && s.height === el.clientHeight
          ? s
          : { width: el.clientWidth, height: el.clientHeight },
      );
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** The small box that opens where a text is placed: the text box of the app, taken plain because a drawing label is not a chat message. */
function TextPopover({
  request,
  view,
  stage,
  onDone,
}: {
  request: TextRequest;
  view: View;
  stage: { width: number; height: number };
  onDone: (text: string | undefined) => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const [draft, setDraft] = useState(request.text);
  const done = useRef(false);
  const at = toScreen(view, request.at);
  const finish = (text: string | undefined) => {
    if (done.current) return;
    done.current = true;
    onDone(text);
  };
  return (
    <div
      style={{
        left: Math.max(8, Math.min(at.x, stage.width - 296)),
        top: Math.max(64, Math.min(at.y, stage.height - 140)),
      }}
      className="absolute z-20 flex w-72 flex-col gap-1 rounded-xl border bg-card p-2 text-sm shadow-lg"
    >
      {/* Plain on purpose: the words written on a drawing belong to the picture, so a mention of a bot or a room would mean nothing in it. */}
      <Editor
        autoFocus
        language="text"
        rows={2}
        maxLength={1000}
        value={draft}
        onChange={setDraft}
        aria-label={t("sketch.text.label")}
        placeholder={t("sketch.text.placeholder")}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            finish(undefined);
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            finish(draft);
          }
        }}
        onBlur={() => finish(draft)}
      />
      <p className="px-1 text-xs text-muted-foreground">{t("sketch.text.hint")}</p>
    </div>
  );
}

/**
 * Where a sketch is drawn: a full-screen page with the tools floating over it, in the manner of Excalidraw and tldraw. The tools sit at
 * the top, the style of the tool or selection on the left, zoom and undo at the bottom left, and Save at the top right. Saving flattens
 * the drawing to a picture, which is what is sent when the sketch is wired into a chat, and keeps the scene so it can be edited again.
 */
export default function SketchEditor({
  saved,
  onSave,
  onClose,
}: {
  saved: unknown;
  onSave: (scene: DrawingScene, png: Blob) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation(["canvas", "common"]);
  const dialog = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [history, setHistory] = useState<DrawingHistory>(() => ({
    past: [],
    present: sceneFrom(saved),
    future: [],
  }));
  const scene = history.present;
  const [tool, setTool] = useState<SketchTool>("pencil");
  const [style, setStyle] = useState<SketchStyle>(DEFAULT_STYLE);
  const [pick, setPick] = useState<string>();
  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0 });
  const [images, setImages] = useState<SketchImages>(NO_IMAGES);
  const [text, setText] = useState<TextRequest>();
  const [notice, setNotice] = useState<string>();
  const [phase, setPhase] = useState<"idle" | "saving">("idle");
  const [leaving, setLeaving] = useState<"idle" | "asking">("idle");
  const size = useElementSize(stageRef);
  const fitted = useRef(false);

  // The page is a plain fixed layer in `document.body`, not a native modal dialog: a native one sits in the browser's top layer, above the
  // hints of the buttons (they are drawn in the body, under it). It is also outside the board, whose nodes are transformed and would
  // otherwise make `fixed` mean "inside the node". The focus goes in on open and comes back to the button that opened it.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => before?.focus?.();
  }, []);
  useEffect(() => {
    if (fitted.current || !size.width) return;
    fitted.current = true;
    setView(fitView(size, scene));
  }, [size, scene]);
  // The pictures of the scene are decoded once and kept while they are still in it.
  useEffect(() => {
    let live = true;
    void loadImages(scene, images).then((next) => live && setImages(next));
    return () => {
      live = false;
    };
    // `images` is the cache this effect refills: listing it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene.assets]);

  const selected = layerById(scene, pick);
  const fields = panelFields(tool, selected);
  const dirty = history.past.length > 0;

  function commit(next: DrawingScene, select?: string | null) {
    setHistory((h) => drawingCommit(h, next));
    if (select !== undefined) setPick(select ?? undefined);
    setNotice(undefined);
  }
  function limit() {
    setNotice(t("sketch.limit"));
  }
  function chooseTool(next: SketchTool) {
    setTool(next);
    if (next !== "select") setPick(undefined);
  }
  function select(id: string | undefined) {
    setPick(id);
    const layer = layerById(scene, id);
    if (layer) setStyle((s) => styleOf(layer, s));
  }
  function changeStyle(patch: Partial<SketchStyle>, changed: StyleField) {
    const next = { ...style, ...patch };
    setStyle(next);
    if (!selected || tool !== "select") return;
    const result = restyleLayer(scene, selected.id, next, changed, measureLine);
    if (result !== scene) commit(result);
  }
  function undo() {
    setHistory(drawingUndo);
  }
  function redo() {
    setHistory(drawingRedo);
  }
  function remove() {
    if (selected) commit(removeLayers(scene, [selected.id]), null);
  }
  function duplicate() {
    const copy = selected && duplicateLayer(scene, selected.id);
    if (copy) commit(copy.scene, copy.id);
    else limit();
  }
  const actions: SketchActions | undefined =
    tool === "select" && selected
      ? {
          onDelete: remove,
          onDuplicate: duplicate,
          onForward: () => commit(reorderLayer(scene, selected.id, 1)),
          onBackward: () => commit(reorderLayer(scene, selected.id, -1)),
        }
      : undefined;

  function zoomBy(factor: number) {
    setView((v) => zoomAt(v, v.zoom * factor, size.width / 2, size.height / 2));
  }
  function fit() {
    setView(fitView(size, scene));
  }

  function finishText(value: string | undefined) {
    const request = text;
    setText(undefined);
    if (!request || value === undefined) return;
    const body = value.trimEnd();
    const layer = request.id ? layerById(scene, request.id) : undefined;
    if (layer?.kind === "text") {
      if (!body) commit(removeLayers(scene, [layer.id]), null);
      else if (body !== layer.text)
        commit(
          updateLayer(scene, layer.id, {
            ...layer,
            text: body,
            ...textSize(body, layer.fontSize, measureLine),
          }),
          layer.id,
        );
      return;
    }
    if (!body) return;
    if (!hasRoom(scene, { layers: 1 })) return limit();
    const created = textLayer(request.at, body, style, measureLine);
    commit(withLayer(scene, created), created.id);
    setTool("select");
  }

  async function addPicture(file: File) {
    try {
      const picture = await readPicture(file);
      if (!hasRoom(scene, { layers: 1, assets: 1 })) return limit();
      const fit = Math.min(
        1,
        (scene.width * PICTURE_SHARE) / picture.width,
        (scene.height * PICTURE_SHARE) / picture.height,
      );
      const w = picture.width * fit;
      const h = picture.height * fit;
      const asset = uuidv7();
      const layer = imageLayer(
        asset,
        { x: (scene.width - w) / 2, y: (scene.height - h) / 2, w, h },
        style.opacity,
      );
      commit(withLayer(scene, layer, { [asset]: picture.dataUrl }), layer.id);
      setTool("select");
    } catch {
      setNotice(t("sketch.pictureFailed"));
    }
  }

  async function save() {
    setNotice(undefined);
    const out = pruneAssets(scene);
    if (sceneBytes(out) > CANVAS_LIMITS.sketchBytes)
      return setNotice(t("sketch.tooLarge", { kb: Math.floor(CANVAS_LIMITS.sketchBytes / 1024) }));
    setPhase("saving");
    try {
      const png = await exportDrawingPng(out);
      await onSave(out, png);
      onClose();
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setPhase("idle");
    }
  }

  function requestClose() {
    if (dirty) setLeaving("asking");
    else onClose();
  }
  /** Escape steps back one level: the open text, a selection, the tool, and last the editor. */
  function escape() {
    if (text) return;
    if (leaving === "asking") setLeaving("idle");
    else if (pick) setPick(undefined);
    else if (tool !== "select") setTool("select");
    else requestClose();
  }

  function keys(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      escape();
      return;
    }
    if (isTyping(e.target) || e.altKey) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod) {
      if (key === "z") (e.shiftKey ? redo : undo)();
      else if (key === "y") redo();
      else if (key === "d") duplicate();
      else return;
      e.preventDefault();
      return;
    }
    if (key in TOOL_KEYS) chooseTool(TOOL_KEYS[key]!);
    else if (key === "i") picker.current?.click();
    else if (e.key === "Delete" || e.key === "Backspace") remove();
    else if (e.key === "+" || e.key === "=") zoomBy(ZOOM_STEP);
    else if (e.key === "-" || e.key === "_") zoomBy(1 / ZOOM_STEP);
    else if (e.key === "0") fit();
    else if (selected && e.key in NUDGE) {
      const [dx, dy] = NUDGE[e.key]!;
      const step = e.shiftKey ? 10 : 1;
      commit(moveLayer(scene, selected.id, dx * step, dy * step));
    } else return;
    e.preventDefault();
  }

  // The shortcuts listen on the document: while the page is open nothing else is reachable, and the focus falls to the body when the text
  // box closes.
  const onKeys = useRef(keys);
  useEffect(() => {
    onKeys.current = keys;
  });
  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKeys.current(e);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  const gap = Math.max(8, 24 * view.zoom);
  return createPortal(
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={t("sketch.title")}
      tabIndex={-1}
      className="fixed inset-0 z-20 overflow-hidden bg-muted text-foreground outline-none"
    >
      <div
        ref={stageRef}
        className="absolute inset-0 text-foreground"
        style={{
          backgroundImage:
            "radial-gradient(circle, color-mix(in srgb, currentColor 20%, transparent) 1px, transparent 1.4px)",
          backgroundSize: `${gap}px ${gap}px`,
          backgroundPosition: `${view.x}px ${view.y}px`,
        }}
      >
        {size.width ? (
          <SketchSurface
            label={t("sketch.label")}
            scene={scene}
            images={images}
            tool={tool}
            style={style}
            selected={selected?.id}
            view={view}
            size={size}
            disabled={phase === "saving"}
            editing={text ? "text" : "none"}
            onView={setView}
            onCommit={commit}
            onSelect={select}
            onTool={chooseTool}
            onEditText={setText}
            onLimit={limit}
          />
        ) : null}
        {text ? (
          <TextPopover
            key={text.id ?? `${text.at.x}:${text.at.y}`}
            request={text}
            view={view}
            stage={size}
            onDone={finishText}
          />
        ) : null}
      </div>

      <div className="pointer-events-none absolute inset-x-0 top-0 grid grid-cols-[1fr_auto_1fr] items-start gap-3 p-3 max-sm:grid-cols-2">
        <div className="pointer-events-auto justify-self-start">
          <ActionHint label={t("common:close")} side="bottom">
            <button
              type="button"
              aria-label={t("common:close")}
              onClick={requestClose}
              className="grid size-10 place-items-center rounded-xl border bg-card text-muted-foreground shadow-lg outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
            >
              <XIcon size={18} />
            </button>
          </ActionHint>
        </div>
        <div className="pointer-events-none max-sm:col-span-2 max-sm:row-start-2 max-sm:justify-self-center">
          <SketchToolbar
            tool={tool}
            onTool={chooseTool}
            onImage={() => picker.current?.click()}
            disabled={phase === "saving"}
          />
        </div>
        <div className="pointer-events-auto justify-self-end">
          <Button type="button" onClick={() => void save()} disabled={phase === "saving"}>
            {t("sketch.save")}
          </Button>
        </div>
      </div>

      <div className="pointer-events-none absolute left-3 top-20 max-sm:inset-x-3 max-sm:bottom-16 max-sm:top-auto">
        <StylePanel fields={fields} style={style} onChange={changeStyle} actions={actions} />
      </div>
      <div className="pointer-events-none absolute bottom-3 left-3">
        <ZoomBar
          zoom={view.zoom}
          canUndo={history.past.length > 0}
          canRedo={history.future.length > 0}
          onUndo={undo}
          onRedo={redo}
          onZoomIn={() => zoomBy(ZOOM_STEP)}
          onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
          onFit={fit}
        />
      </div>

      {notice ? (
        <p
          role="alert"
          className="absolute bottom-16 left-1/2 z-20 max-w-[min(32rem,90vw)] -translate-x-1/2 rounded-xl border border-destructive/40 bg-card px-4 py-2 text-sm text-destructive shadow-lg"
        >
          {notice}
        </p>
      ) : null}
      {leaving === "asking" ? (
        <div
          role="alertdialog"
          aria-label={t("sketch.discard.title")}
          className="absolute left-1/2 top-1/2 z-30 flex w-[min(24rem,90vw)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-xl border bg-card p-4 shadow-lg"
        >
          <p className="text-sm">{t("sketch.discard.title")}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" autoFocus onClick={() => setLeaving("idle")}>
              {t("sketch.discard.keep")}
            </Button>
            <Button type="button" variant="destructive" onClick={onClose}>
              {t("sketch.discard.leave")}
            </Button>
          </div>
        </div>
      ) : null}
      <input
        ref={picker}
        type="file"
        accept={PICTURE_TYPES}
        hidden
        aria-label={t("sketch.tools.image")}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void addPicture(file);
        }}
      />
    </div>,
    document.body,
  );
}
