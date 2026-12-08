import {
  createDrawingScene,
  DrawingEditor,
  type DrawingEditorHandle,
  type DrawingScene,
} from "@g4rcez/components/drawing-editor";
import { parseDrawingScene } from "@g4rcez/components/drawing-editor-scene";
import "@g4rcez/components/drawing-editor.css";
import { CANVAS_LIMITS } from "@zetta/core/canvas";
import { useRef, useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../../chat/chat-client";
import { Modal } from "../../shared/ui";

/** A scene saved earlier, or a blank one when there is none (or what is saved cannot be read any more). */
function sceneFrom(saved: unknown): DrawingScene {
  if (saved) {
    try {
      return parseDrawingScene(saved);
    } catch {
      /* a scene that does not parse starts over */
    }
  }
  return createDrawingScene(1000, 700);
}

/**
 * Where a sketch is drawn: the library's editor in a dialog. Saving flattens the drawing to a picture, which is what is sent when the
 * sketch is wired into a chat, and keeps the scene so it can be edited again.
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
  const [scene, setScene] = useState(() => sceneFrom(saved));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const editor = useRef<DrawingEditorHandle>(null);
  async function save() {
    setError(undefined);
    if (new TextEncoder().encode(JSON.stringify(scene)).length > CANVAS_LIMITS.sketchBytes) {
      return setError(t("sketch.tooLarge", { kb: Math.floor(CANVAS_LIMITS.sketchBytes / 1024) }));
    }
    setBusy(true);
    try {
      const png = await editor.current!.exportPng();
      await onSave(scene, png);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={t("sketch.title")} onClose={onClose}>
      <div className="w-[min(88vw,1040px)]">
        <DrawingEditor ref={editor} label={t("sketch.label")} value={scene} onChange={setScene} />
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          {t("common:cancel")}
        </Button>
        <Button type="button" onClick={() => void save()} disabled={busy}>
          {t("sketch.save")}
        </Button>
      </div>
    </Modal>
  );
}
