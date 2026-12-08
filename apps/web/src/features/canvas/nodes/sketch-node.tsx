import { PencilSimpleLineIcon } from "@phosphor-icons/react";
import { NodeResizer, type NodeProps } from "@xyflow/react";
import { lazy, Suspense, useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { assetUrl } from "../canvas-api";
import { useCanvasCommands } from "../canvas-context";
import type { BoardNode } from "../canvas-graph";
import { NodeShell, NodeTitle } from "./node-shell";

// The drawing editor is large and only needed to draw: it loads when a sketch is opened.
const SketchEditor = lazy(() => import("./sketch-editor"));

/** A drawing on the board. It shows as a picture; "Draw" opens the editor, and saving keeps both the picture and the scene. */
export function SketchNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas"]);
  const commands = useCanvasCommands();
  const [open, setOpen] = useState(false);
  const assetId = typeof data.row.data.assetId === "string" ? data.row.data.assetId : undefined;
  return (
    <>
      <NodeResizer
        isVisible={selected && commands.editable}
        minWidth={160}
        minHeight={120}
        onResizeEnd={(_, p) => commands.resize(id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <NodeShell nodeId={id} selected={selected} editable={commands.editable}>
        <NodeTitle icon={<PencilSimpleLineIcon size={14} />}>{t("node.sketch")}</NodeTitle>
        <div className="min-h-0 flex-1 bg-white">
          {assetId ? (
            // No zoom: a click or a drag on a picture selects or moves its node, and the board itself zooms.
            <img
              src={assetUrl(commands.canvasId, assetId)}
              alt={t("node.sketch")}
              draggable={false}
              className="size-full object-contain"
            />
          ) : (
            <p className="p-3 text-xs text-neutral-500">{t("node.sketchEmpty")}</p>
          )}
        </div>
        {commands.editable ? (
          // Below the drawing, not on it: the drawing is white, and the button takes the theme's colours.
          <div className="flex shrink-0 justify-end border-t p-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="nodrag"
              onClick={() => setOpen(true)}
            >
              {t("node.sketchDraw")}
            </Button>
          </div>
        ) : null}
      </NodeShell>
      {open ? (
        <Suspense fallback={null}>
          <SketchEditor
            saved={data.row.data.scene}
            onClose={() => setOpen(false)}
            onSave={async (scene, png) => {
              const asset = await commands.uploadImage(png, "sketch.png");
              commands.setData(id, { ...data.row.data, scene, assetId: asset.id });
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}
