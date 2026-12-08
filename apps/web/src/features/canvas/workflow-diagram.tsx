import { Handle, Position, ReactFlow, ReactFlowProvider, type NodeProps } from "@xyflow/react";
import { useMemo } from "react";

import { useTranslation } from "@/i18n";
import {
  graphToFlow,
  handlesOf,
  KIND_KEY,
  type FlowNode,
  type ServerGraph,
} from "../studio/workflow-graph";

/** What one run did with each step it reached. A step the run never reached has no state. */
export type StepState = "done" | "failed" | "skipped";
export type TraceLite = { node: string; error?: string; skipped?: boolean };

/** The state of each step from a run's trace: what ran, what failed, what was left out. */
export function statesOf(trace: readonly TraceLite[] | undefined): Map<string, StepState> {
  const out = new Map<string, StepState>();
  for (const step of trace ?? [])
    out.set(step.node, step.error ? "failed" : step.skipped ? "skipped" : "done");
  return out;
}

const STATE_STYLE: Record<StepState, string> = {
  done: "border-success",
  failed: "border-destructive",
  skipped: "opacity-50",
};

function StepPill({ data }: NodeProps<FlowNode & { data: { state?: StepState } }>) {
  const { t } = useTranslation(["studio"]);
  const state = data.state as StepState | undefined;
  // The same outputs as in Studio (a condition has two, a loop two, a decision one per choice), so every edge finds its handle.
  const outs = handlesOf(data);
  return (
    <div
      className={`rounded border bg-card px-2 py-1 text-[11px] shadow-sm ${state ? STATE_STYLE[state] : ""}`}
    >
      <Handle type="target" position={Position.Left} className="!size-1 !opacity-0" />
      {t(KIND_KEY[data.kind])}
      {outs.map((id, i) => (
        <Handle
          key={id}
          id={id}
          type="source"
          position={Position.Right}
          style={{ top: `${((i + 1) / (outs.length + 1)) * 100}%` }}
          className="!size-1 !opacity-0"
        />
      ))}
    </div>
  );
}
const nodeTypes = { step: StepPill };

/**
 * The steps of a workflow drawn as they are in Studio, small, with how the last run went: a green edge for a step that ran, red for the one
 * that failed, faded for one that was skipped. Only a picture: it takes no clicks, so the card can be selected and moved through it.
 */
export function WorkflowDiagram({
  graph,
  trace,
}: {
  graph: ServerGraph;
  trace?: readonly TraceLite[] | undefined;
}) {
  const flow = useMemo(() => {
    const drawn = graphToFlow(graph);
    const states = statesOf(trace);
    return {
      nodes: drawn.nodes.map((n) => ({
        ...n,
        type: "step",
        draggable: false,
        data: { ...n.data, state: states.get(n.id) },
      })),
      edges: drawn.edges,
    };
  }, [graph, trace]);
  return (
    <div className="pointer-events-none h-32 shrink-0 rounded border bg-muted/20">
      <ReactFlowProvider>
        <ReactFlow
          nodes={flow.nodes}
          edges={flow.edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.15 }}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          panOnDrag={false}
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          zoomOnPinch={false}
          preventScrolling={false}
          proOptions={{ hideAttribution: true }}
        />
      </ReactFlowProvider>
    </div>
  );
}
