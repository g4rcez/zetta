import { NodeResizer, type NodeProps } from "@xyflow/react";
import { FrameCornersIcon } from "@phosphor-icons/react";
import { useState } from "react";

import { useTranslation } from "@/i18n";
import { useCanvasCommands } from "../canvas-context";
import type { BoardNode } from "../canvas-graph";

/** A box that groups what is inside it: moving the frame moves them. It is dragged by its title, so what is in it stays reachable. */
export function FrameNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas"]);
  const commands = useCanvasCommands();
  const title = typeof data.row.data.title === "string" ? data.row.data.title : "";
  const [draft, setDraft] = useState<string | null>(null);
  const finish = () => {
    if (draft !== null && draft !== title) commands.setData(id, { ...data.row.data, title: draft });
    setDraft(null);
  };
  const rename = () => {
    if (commands.editable) setDraft(title);
  };
  return (
    <>
      <NodeResizer
        isVisible={selected && commands.editable}
        minWidth={160}
        minHeight={120}
        // The frame lets the mouse through its body (canvas-graph.ts): its edges and corners take it back.
        lineStyle={{ pointerEvents: "auto" }}
        handleStyle={{ pointerEvents: "auto" }}
        onResizeEnd={(_, p) => commands.resize(id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <div
        className={`size-full rounded-xl border-2 border-dashed bg-muted/20 ${selected ? "border-primary" : "border-border"}`}
      >
        <div className="canvas-frame-handle pointer-events-auto flex cursor-grab items-center gap-1.5 rounded-t-xl bg-muted/60 px-2.5 py-1.5 text-xs font-medium text-muted-foreground">
          <FrameCornersIcon size={14} aria-hidden="true" />
          {draft === null ? (
            // The title is plain text, so the whole bar drags the frame; it becomes a field on a double click (or Enter).
            <span
              role="button"
              tabIndex={0}
              aria-label={t("node.frameLabel")}
              className={`min-w-0 flex-1 truncate ${title ? "" : "text-muted-foreground/70"}`}
              onDoubleClick={rename}
              onKeyDown={(e) => {
                if (e.key === "Enter") rename();
              }}
            >
              {title || (commands.editable ? t("node.framePlaceholder") : t("node.frame"))}
            </span>
          ) : (
            <input
              autoFocus
              className="nodrag min-w-0 flex-1 bg-transparent outline-none"
              value={draft}
              aria-label={t("node.frameLabel")}
              maxLength={80}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={finish}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") setDraft(null);
              }}
            />
          )}
        </div>
      </div>
    </>
  );
}
