import { ClockCountdownIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { uuidv7 } from "@zetta/core/uuid";
import { NodeResizer, type NodeProps } from "@xyflow/react";
import { useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { call, errorMessage } from "../../chat/chat-client";
import { RoutineTriggers } from "../../routines/routine-triggers";
import { routinesQueries } from "../../routines/routines-api";
import { useCanvasCommands } from "../canvas-context";
import type { BoardNode } from "../canvas-graph";
import { NodeShell, NodeTitle } from "./node-shell";

/**
 * A routine, on the board: whether it is on, and what starts it besides its schedule (an event in the app, a webhook, a mail, a device).
 * The person adds and removes those triggers here with the same form the Routines page has, because it is that form. The board keeps only
 * a pointer to the routine.
 */
export function RoutineNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas"]);
  const commands = useCanvasCommands();
  const queryClient = useQueryClient();
  const routineId = data.row.refId ?? "";
  const hint = typeof data.row.data.title === "string" ? data.row.data.title : "";
  const routine = useQuery({ ...routinesQueries.one(routineId), enabled: !!routineId });
  const found = routine.data;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function run() {
    setBusy(true);
    setError(undefined);
    try {
      await call(`/api/routines/${routineId}/run`, "POST", { requestKey: uuidv7(), wait: "start" });
      await queryClient.invalidateQueries({ queryKey: ["routines"] });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <NodeResizer
        isVisible={selected && commands.editable}
        minWidth={260}
        minHeight={180}
        onResizeEnd={(_, p) => commands.resize(id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <NodeShell nodeId={id} selected={selected} editable={commands.editable}>
        <NodeTitle icon={<ClockCountdownIcon size={14} />}>
          {found?.title ?? (hint || t("node.routine"))}
        </NodeTitle>
        <div className="nodrag nowheel min-h-0 flex-1 space-y-2 overflow-auto p-2.5 text-xs">
          {found ? (
            <>
              <p className="font-medium">
                {t(found.paused ? "node.routinePaused" : "node.routineOn")}
              </p>
              {commands.editable ? (
                <RoutineTriggers routineId={routineId} paused={found.paused} />
              ) : null}
            </>
          ) : routine.isError ? (
            <p className="text-muted-foreground">{t("node.routinePrivate")}</p>
          ) : (
            <p className="text-muted-foreground">{t("node.loading")}</p>
          )}
          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        {found ? (
          <div className="nodrag flex shrink-0 items-center justify-between gap-2 border-t p-1.5">
            <Link
              to="/routines"
              search={{ routine: routineId }}
              className="px-1 text-xs text-primary hover:underline"
            >
              {t("node.openRoutine")}
            </Link>
            {commands.editable ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void run()}
              >
                {t(busy ? "node.workflowRunning" : "node.workflowRun")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </NodeShell>
    </>
  );
}
