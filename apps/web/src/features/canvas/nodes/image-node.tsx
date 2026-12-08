import { NodeResizer, type NodeProps } from "@xyflow/react";
import { ImageSquareIcon } from "@phosphor-icons/react";

import { useTranslation } from "@/i18n";
import { assetUrl } from "../canvas-api";
import { useCanvasCommands } from "../canvas-context";
import type { BoardNode } from "../canvas-graph";
import { NodeShell, NodeTitle } from "./node-shell";

/** A picture on the board. It stays when it is wired into a chat: each message that carries it gets its own copy of the reference. */
export function ImageNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas"]);
  const commands = useCanvasCommands();
  const assetId = typeof data.row.data.assetId === "string" ? data.row.data.assetId : undefined;
  const name = typeof data.row.data.name === "string" ? data.row.data.name : t("node.image");
  return (
    <>
      <NodeResizer
        isVisible={selected && commands.editable}
        keepAspectRatio
        minWidth={80}
        minHeight={60}
        onResizeEnd={(_, p) => commands.resize(id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <NodeShell nodeId={id} selected={selected} editable={commands.editable}>
        <NodeTitle icon={<ImageSquareIcon size={14} />}>{name}</NodeTitle>
        <div className="min-h-0 flex-1 bg-muted/40">
          {assetId ? (
            // No zoom: a click or a drag on a picture selects or moves its node, and the board itself zooms.
            <img
              src={assetUrl(commands.canvasId, assetId)}
              alt={name}
              draggable={false}
              className="size-full object-contain"
            />
          ) : (
            <p className="p-3 text-xs text-muted-foreground">{t("node.imageMissing")}</p>
          )}
        </div>
      </NodeShell>
    </>
  );
}
