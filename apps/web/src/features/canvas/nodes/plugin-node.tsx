import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { NodeResizer, type NodeProps } from "@xyflow/react";

import { useTranslation } from "@/i18n";
import { PluginIcon } from "../../plugins/plugin-icon";
import { pluginsQueries } from "../../plugins/plugins-api";
import { useCanvasCommands } from "../canvas-context";
import type { BoardNode } from "../canvas-graph";
import { NodeShell, NodeTitle } from "./node-shell";

/**
 * A plugin, on the board: what it is, how many tools it gives, and whether the person has it set up. `ref_id` is the plugin's id in the
 * catalog. Wire it to a bot or a workflow to show what that one uses; the wire is a line, and the plugin is still connected in Studio.
 */
export function PluginNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas"]);
  const commands = useCanvasCommands();
  const pluginId = data.row.refId ?? "";
  const hint = typeof data.row.data.title === "string" ? data.row.data.title : "";
  const catalog = useQuery(pluginsQueries.catalog());
  const meta = catalog.data?.find((p) => p.id === pluginId);
  return (
    <>
      <NodeResizer
        isVisible={selected && commands.editable}
        minWidth={200}
        minHeight={90}
        onResizeEnd={(_, p) => commands.resize(id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <NodeShell nodeId={id} selected={selected} editable={commands.editable}>
        <NodeTitle
          icon={meta ? <PluginIcon id={meta.id} name={meta.icon} className="size-4" /> : null}
        >
          {meta?.name ?? (hint || t("node.plugin"))}
        </NodeTitle>
        <div className="nowheel min-h-0 flex-1 space-y-1.5 overflow-auto p-2.5 text-xs">
          {meta ? (
            <>
              <p className="line-clamp-3 text-muted-foreground">{meta.description}</p>
              <p>{t("node.pluginTools", { count: meta.tools.length })}</p>
              <p className="font-medium">
                {t(meta.installed.length || meta.builtin ? "node.pluginOn" : "node.pluginOff")}
              </p>
            </>
          ) : catalog.isSuccess ? (
            <p className="text-muted-foreground">{t("node.pluginMissing")}</p>
          ) : (
            <p className="text-muted-foreground">{t("node.loading")}</p>
          )}
        </div>
        {meta ? (
          <Link
            to="/studio/$tab"
            params={{ tab: "plugins" }}
            className="nodrag shrink-0 border-t px-2.5 py-1.5 text-xs text-primary hover:underline"
          >
            {t("node.openPlugins")}
          </Link>
        ) : null}
      </NodeShell>
    </>
  );
}
