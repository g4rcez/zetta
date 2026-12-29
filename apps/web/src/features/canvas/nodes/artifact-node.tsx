import { useQuery } from "@tanstack/react-query";
import { PackageIcon } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { NodeResizer, type NodeProps } from "@xyflow/react";
import { useState } from "react";

import { useTranslation } from "@/i18n";
import { formatBytes } from "@/features/server-monitor/format";
import { artifactsQueries, contentUrl } from "../../artifacts/artifacts-api";
import { useCanvasCommands } from "../canvas-context";
import type { BoardNode } from "../canvas-graph";
import { NodeShell, NodeTitle } from "./node-shell";

/** A file a bot delivered. Artifacts belong to one person: someone else sees the title and a note that it is not theirs to open. */
export function ArtifactNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas"]);
  const commands = useCanvasCommands();
  const artifactId = data.row.refId ?? "";
  const hint = typeof data.row.data.title === "string" ? data.row.data.title : "";
  const [broken, setBroken] = useState(false);
  const artifact = useQuery({
    ...artifactsQueries.detail(artifactId),
    enabled: !!artifactId,
    retry: false,
  });
  const found = artifact.data;
  return (
    <>
      <NodeResizer
        isVisible={selected && commands.editable}
        minWidth={180}
        minHeight={90}
        onResizeEnd={(_, p) => commands.resize(id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <NodeShell nodeId={id} selected={selected} editable={commands.editable}>
        <NodeTitle icon={<PackageIcon size={14} />}>
          {found?.title ?? (hint || t("node.artifact"))}
        </NodeTitle>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted/30 p-2 text-xs text-muted-foreground">
          {found && found.kind === "image" && !broken ? (
            // No zoom: a click or a drag on a picture selects or moves its node, and the board itself zooms.
            <img
              src={contentUrl(found.id)}
              alt={found.title}
              draggable={false}
              className="max-h-full max-w-full object-contain"
              onError={() => setBroken(true)}
            />
          ) : found ? (
            <p>{t("node.artifactMeta", { kind: found.kind, size: formatBytes(found.size) })}</p>
          ) : artifact.isError ? (
            <p>{t("node.artifactPrivate")}</p>
          ) : (
            <p>{t("node.loading")}</p>
          )}
        </div>
        {found ? (
          <Link
            to="/artifacts/$artifactId"
            params={{ artifactId: found.id }}
            className="nodrag shrink-0 border-t px-2.5 py-1.5 text-xs text-primary hover:underline"
          >
            {t("node.openArtifact")}
          </Link>
        ) : null}
      </NodeShell>
    </>
  );
}
