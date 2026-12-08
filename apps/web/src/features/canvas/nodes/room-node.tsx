import { HashIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { NodeResizer, type NodeProps } from "@xyflow/react";

import { BotIdentity, useBotIdentity } from "@/components/bot-identity";
import { useTranslation } from "@/i18n";
import { discussionsQueries, STATUS_KEY } from "../../discussions/discussions-api";
import { useCanvasCommands } from "../canvas-context";
import type { BoardNode } from "../canvas-graph";
import { NodeShell, NodeTitle } from "./node-shell";

/** One member of the room, drawn with the bot's own face. */
function Member({ botId, name }: { botId: string; name: string }) {
  const identity = useBotIdentity(botId, name);
  return (
    <li className="min-w-0">
      <BotIdentity bot={identity} size={22} />
    </li>
  );
}

/** A room, on the board: its goal, who is in it and where it stands, with a way into it. The board keeps only a pointer to the room. */
export function RoomNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas", "discussions"]);
  const commands = useCanvasCommands();
  const roomId = data.row.refId ?? "";
  const hint = typeof data.row.data.title === "string" ? data.row.data.title : "";
  const room = useQuery({ ...discussionsQueries.detail(roomId), enabled: !!roomId, retry: false });
  const found = room.data;
  return (
    <>
      <NodeResizer
        isVisible={selected && commands.editable}
        minWidth={220}
        minHeight={140}
        onResizeEnd={(_, p) => commands.resize(id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <NodeShell nodeId={id} selected={selected} editable={commands.editable}>
        <NodeTitle icon={<HashIcon size={14} />}>
          {found?.discussion.title ?? (hint || t("node.room"))}
        </NodeTitle>
        <div className="nowheel min-h-0 flex-1 space-y-2 overflow-auto p-2.5 text-xs">
          {found ? (
            <>
              {found.discussion.goal ? (
                <p className="line-clamp-3 text-muted-foreground">{found.discussion.goal}</p>
              ) : null}
              <p className="font-medium">{t(STATUS_KEY[found.discussion.status])}</p>
              <ul className="grid gap-1">
                {found.members.map((m) => (
                  <Member key={m.botId} botId={m.botId} name={m.name} />
                ))}
              </ul>
            </>
          ) : room.isError ? (
            <p className="text-muted-foreground">{t("node.roomPrivate")}</p>
          ) : (
            <p className="text-muted-foreground">{t("node.loading")}</p>
          )}
        </div>
        {found ? (
          <Link
            to="/rooms"
            search={{ id: roomId }}
            className="nodrag shrink-0 border-t px-2.5 py-1.5 text-xs text-primary hover:underline"
          >
            {t("node.openRoom")}
          </Link>
        ) : null}
      </NodeShell>
    </>
  );
}
