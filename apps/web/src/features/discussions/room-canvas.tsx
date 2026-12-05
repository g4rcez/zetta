import "@xyflow/react/dist/style.css";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  type NodeProps,
} from "@xyflow/react";
import { CrownIcon } from "@phosphor-icons/react";
import { useMemo } from "react";

import { cn } from "@zetta/ui/lib/utils";
import { BotIdentity, BotsContext, useBotIdentity } from "@/components/bot-identity";
import type { Bot } from "../chat/chat-client";
import { useTheme } from "../../components/theme-provider";
import type { DiscussionMember, RoomTask, RoomTaskCounts, RoomTurn } from "./discussions-api";
import { NODE_W, roomToFlow, type MemberNode, type MemberState } from "./room-graph";
import { IconHint } from "@/components/icon-hint";
import { useTranslation } from "@/i18n";
import { flowLabels } from "../org/flow-labels";

const STATE_KEY = {
  idle: "discussions:canvas.state.idle",
  queued: "discussions:canvas.state.queued",
  running: "discussions:canvas.state.running",
  done: "discussions:canvas.state.done",
  failed: "discussions:canvas.state.failed",
} as const satisfies Record<MemberState, string>;
const STATE_CLASS: Record<MemberState, string> = {
  idle: "bg-muted text-muted-foreground",
  queued: "bg-warn/15 text-warn",
  running: "bg-info/15 text-info",
  done: "bg-success/15 text-success",
  failed: "bg-destructive/15 text-destructive",
};
/** "2 in progress": how many of a bot's tasks are in each column. */
const COUNT_KEY = {
  backlog: "discussions:canvas.count.backlog",
  in_progress: "discussions:canvas.count.inProgress",
  blocked: "discussions:canvas.count.blocked",
  review: "discussions:canvas.count.review",
  done: "discussions:canvas.count.done",
} as const satisfies Record<RoomTask["status"], string>;

function MemberCard({ data, selected }: NodeProps<MemberNode>) {
  const { t } = useTranslation(["discussions"]);
  const bot = useBotIdentity(data.botId, data.name);
  const counts = Object.entries(data.tasks.counts) as [keyof typeof COUNT_KEY, number][];
  return (
    <div
      style={{ width: NODE_W }}
      className={cn(
        "space-y-1.5 rounded-lg border bg-card p-3 text-xs shadow",
        data.kind === "chief" && "border-warn",
        selected && "ring-2 ring-primary",
      )}
    >
      <Handle type="target" position={Position.Top} isConnectable={false} className="opacity-0" />
      <BotIdentity
        bot={bot}
        sub={data.role || (data.kind === "chief" ? t("canvas.chief") : t("canvas.member"))}
        trailing={
          <>
            {data.kind === "chief" && (
              <IconHint label={t("canvas.chief")}>
                <CrownIcon className="size-3.5 shrink-0 text-warn" />
              </IconHint>
            )}
            <span
              className={cn("shrink-0 rounded px-1.5 py-0.5 font-medium", STATE_CLASS[data.state])}
            >
              {t(STATE_KEY[data.state])}
            </span>
          </>
        }
      />
      {data.lastStep && <p className="truncate italic">{data.lastStep}</p>}
      <div className="border-t pt-1.5">
        <p className="font-medium text-muted-foreground">{t("canvas.tasks")}</p>
        {counts.length === 0 ? (
          <p className="text-muted-foreground">{t("canvas.noTasks")}</p>
        ) : (
          <>
            <p>{counts.map(([s, n]) => t(COUNT_KEY[s], { count: n })).join(" · ")}</p>
            <ul className="list-disc pl-4 text-muted-foreground">
              {data.tasks.open.map((title) => (
                <li key={title} className="truncate">
                  {title}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <Handle
        type="source"
        position={Position.Bottom}
        isConnectable={false}
        className="opacity-0"
      />
    </div>
  );
}
const nodeTypes = { member: MemberCard };

/** Read-only view of a team room: the chief on top, members below, each card showing state, latest step and task report. */
export function RoomCanvas({
  bots,
  members,
  chiefId,
  turns,
  tasks,
  taskCounts,
  onOpen,
}: {
  bots: Bot[];
  members: DiscussionMember[];
  chiefId: string | null;
  turns: RoomTurn[];
  tasks: RoomTask[];
  /** The count over every task of the room; `tasks` holds one page of them. */
  taskCounts?: RoomTaskCounts | undefined;
  onOpen: (botId: string) => void;
}) {
  const { t } = useTranslation(["discussions"]);
  const { resolvedTheme } = useTheme();
  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const flow = useMemo(
    () => roomToFlow(members, chiefId, turns, tasks, taskCounts),
    [members, chiefId, turns, tasks, taskCounts],
  );
  return (
    <div className="min-h-0 flex-1" role="application" aria-label={t("canvas.label")}>
      <BotsContext.Provider value={botsById}>
        <ReactFlowProvider>
          <ReactFlow
            colorMode={resolvedTheme === "light" ? "light" : "dark"}
            nodes={flow.nodes}
            edges={flow.edges}
            nodeTypes={nodeTypes}
            ariaLabelConfig={flowLabels()}
            nodesDraggable={false}
            nodesConnectable={false}
            onNodeClick={(_, n) => onOpen(n.id)}
            fitView
            proOptions={{ hideAttribution: true }}
          >
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </ReactFlowProvider>
      </BotsContext.Provider>
    </div>
  );
}
