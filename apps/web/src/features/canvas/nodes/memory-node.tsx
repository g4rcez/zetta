import { useQuery } from "@tanstack/react-query";
import { BooksIcon } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { NodeResizer, type NodeProps } from "@xyflow/react";

import { useTranslation } from "@/i18n";
import { memoryQueries } from "../../memory/memory-api";
import { useCanvasCommands } from "../canvas-context";
import type { BoardNode } from "../canvas-graph";
import { NodeShell, NodeTitle } from "./node-shell";

/** An item of memory. The board keeps only a pointer to it: who may read it stays decided by memory itself. */
export function MemoryNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas"]);
  const commands = useCanvasCommands();
  const slug = typeof data.row.data.slug === "string" ? data.row.data.slug : "";
  const hint = typeof data.row.data.title === "string" ? data.row.data.title : "";
  const item = useQuery({ ...memoryQueries.item(slug), enabled: !!slug, retry: false });
  const page = item.data?.page;
  return (
    <>
      <NodeResizer
        isVisible={selected && commands.editable}
        minWidth={180}
        minHeight={90}
        onResizeEnd={(_, p) => commands.resize(id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <NodeShell nodeId={id} selected={selected} editable={commands.editable}>
        <NodeTitle icon={<BooksIcon size={14} />}>
          {page?.title ?? (hint || t("node.memory"))}
        </NodeTitle>
        <div className="nowheel min-h-0 flex-1 overflow-auto p-2.5 text-xs text-muted-foreground">
          {page ? (
            <p className="line-clamp-6 whitespace-pre-wrap">{page.content}</p>
          ) : item.isError ? (
            <p>{t("node.memoryPrivate")}</p>
          ) : (
            <p>{t("node.loading")}</p>
          )}
        </div>
        {page ? (
          <Link
            to="/memory/$slug"
            params={{ slug }}
            className="nodrag shrink-0 border-t px-2.5 py-1.5 text-xs text-primary hover:underline"
          >
            {t("node.openMemory")}
          </Link>
        ) : null}
      </NodeShell>
    </>
  );
}
