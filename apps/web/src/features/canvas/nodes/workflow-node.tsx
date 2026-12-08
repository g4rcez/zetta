import { FlowArrowIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { uuidv7 } from "@zetta/core/uuid";
import { NodeResizer, type NodeProps } from "@xyflow/react";
import { useState } from "react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { call, errorMessage } from "../../chat/chat-client";
import { useBoard, useCanvasCommands } from "../canvas-context";
import { referencesInto, type BoardNode } from "../canvas-graph";
import type { ServerGraph } from "../../studio/workflow-graph";
import { stepCount, stepsOf, type StepType } from "../workflow-steps";
import { WorkflowDiagram, type TraceLite } from "../workflow-diagram";
import { WorkflowEditorDialog } from "../workflow-editor";
import { NodeShell, NodeTitle } from "./node-shell";

type Workflow = { id: string; name: string; version: number; graph: ServerGraph };
type Run = { id: string; status: string; trace?: TraceLite[] };
const STEP_KEY = {
  prompt: "studio:step.prompt",
  browse: "studio:step.browse",
  decision: "studio:step.decide",
  condition: "studio:step.condition",
  sources: "studio:step.sources",
  tool: "studio:step.tool",
  workflow: "studio:step.workflow",
  approval: "studio:step.approval",
  wait: "studio:step.wait",
  for_each: "studio:step.for_each",
  item_end: "studio:step.item_end",
  end: "studio:step.end",
} as const satisfies Record<StepType, string>;
export const WORKFLOW_STATUS_KEY = {
  running: "studio:workflows.runStatus.running",
  waiting: "studio:workflows.runStatus.waiting",
  succeeded: "studio:workflows.runStatus.succeeded",
  failed: "studio:workflows.runStatus.failed",
  interrupted: "studio:workflows.runStatus.interrupted",
  cancelled: "studio:workflows.runStatus.cancelled",
} as const;
export const isWorkflowStatus = (value: string): value is keyof typeof WORKFLOW_STATUS_KEY =>
  value in WORKFLOW_STATUS_KEY;

/** One line of the card: the step, in the words Studio uses for it. */
function StepLine({ type, index }: { type: StepType; index: number }) {
  const { t } = useTranslation(["studio"]);
  return (
    <li className="flex items-center gap-1.5">
      <span className="w-4 shrink-0 text-right text-muted-foreground tabular-nums">
        {index + 1}
      </span>
      <span className="truncate">{t(STEP_KEY[type])}</span>
    </li>
  );
}

/**
 * A saved workflow, on the board: its steps in order, how its last run went, and a way to run it now. Notes wired into it are what the run
 * starts with. The board keeps only a pointer: the workflow is read and run through the Workflows routes, so it is still edited in Studio.
 */
export function WorkflowNode({ id, data, selected }: NodeProps<BoardNode>) {
  const { t } = useTranslation(["canvas", "studio"]);
  const commands = useCanvasCommands();
  const board = useBoard();
  const queryClient = useQueryClient();
  const workflowId = data.row.refId ?? "";
  const hint = typeof data.row.data.title === "string" ? data.row.data.title : "";
  const flow = useQuery({
    queryKey: ["workflows", workflowId],
    queryFn: () =>
      call<{ workflow: Workflow }>(`/api/workflows/${workflowId}`).then((r) => r.workflow),
    enabled: !!workflowId,
    retry: false,
  });
  const latest = useQuery({
    queryKey: ["workflows", workflowId, "runs", "latest"],
    queryFn: () =>
      call<{ items: Run[] }>(`/api/workflows/${workflowId}/runs?limit=1`).then(
        (r) => r.items[0] ?? null,
      ),
    enabled: !!flow.data,
    retry: false,
    // A run that is going shows how it ends without a reload.
    refetchInterval: (q) => (q.state.data?.status === "running" ? 2000 : false),
  });
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string>();
  const inputs = referencesInto(board, id).filter((s) => s.node.kind === "note");
  async function run() {
    setBusy(true);
    setError(undefined);
    try {
      const input = inputs
        .map((s) => (typeof s.node.data.text === "string" ? s.node.data.text.trim() : ""))
        .filter(Boolean)
        .join("\n\n");
      await call(`/api/workflows/${workflowId}/run`, "POST", { input, requestKey: uuidv7() });
      await queryClient.invalidateQueries({ queryKey: ["workflows", workflowId, "runs"] });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const steps = flow.data ? stepsOf(flow.data.graph) : [];
  const total = flow.data ? stepCount(flow.data.graph) : 0;
  const status = latest.data?.status;
  return (
    <>
      <NodeResizer
        isVisible={selected && commands.editable}
        minWidth={220}
        minHeight={160}
        onResizeEnd={(_, p) => commands.resize(id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <NodeShell nodeId={id} selected={selected} editable={commands.editable}>
        <NodeTitle icon={<FlowArrowIcon size={14} />}>
          {flow.data?.name ?? (hint || t("node.workflow"))}
        </NodeTitle>
        <div className="nowheel min-h-0 flex-1 space-y-2 overflow-auto p-2.5 text-xs">
          {flow.data ? (
            <>
              <WorkflowDiagram graph={flow.data.graph} trace={latest.data?.trace} />
              <ol className="sr-only">
                {steps.map((s, i) => (
                  <StepLine key={s.id} type={s.type} index={i} />
                ))}
              </ol>
              {total > steps.length ? (
                <p className="text-muted-foreground">
                  {t("node.workflowMore", { count: total - steps.length })}
                </p>
              ) : null}
              <p className="text-muted-foreground">
                {status && isWorkflowStatus(status)
                  ? t("node.workflowLast", { status: t(WORKFLOW_STATUS_KEY[status]) })
                  : t("node.workflowNeverRun")}
              </p>
              {inputs.length ? (
                <p className="text-muted-foreground">
                  {t("node.workflowInputs", { count: inputs.length })}
                </p>
              ) : null}
            </>
          ) : flow.isError ? (
            <p className="text-muted-foreground">{t("node.workflowPrivate")}</p>
          ) : (
            <p className="text-muted-foreground">{t("node.loading")}</p>
          )}
          {error ? (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        {flow.data ? (
          <div className="nodrag flex shrink-0 items-center justify-between gap-2 border-t p-1.5">
            <Link
              to="/studio/$tab"
              params={{ tab: "workflows" }}
              className="px-1 text-xs text-primary hover:underline"
            >
              {t("node.openWorkflow")}
            </Link>
            {commands.editable ? (
              <div className="flex gap-1.5">
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(true)}>
                  {t("node.workflowEdit")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void run()}
                >
                  {t(busy ? "node.workflowRunning" : "node.workflowRun")}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </NodeShell>
      {editing && flow.data ? (
        <WorkflowEditorDialog workflow={flow.data} onClose={() => setEditing(false)} />
      ) : null}
    </>
  );
}
