import { BaseEdge, getBezierPath, type EdgeProps } from "@xyflow/react";

import type { BoardEdge } from "./canvas-graph";

/**
 * A wire. A reference (it carries something into a chat) is drawn in the primary colour and moves; a plain line is quiet. Selecting it
 * thickens it, so it can be seen before it is removed.
 */
export function CanvasEdge(props: EdgeProps<BoardEdge>) {
  const [path] = getBezierPath(props);
  const reference = props.data?.kind === "reference";
  return (
    <BaseEdge
      id={props.id}
      path={path}
      markerEnd={props.markerEnd}
      style={{
        stroke: reference ? "var(--color-primary, #6366f1)" : "var(--color-muted-foreground, #888)",
        strokeWidth: props.selected ? 3 : reference ? 2 : 1.5,
        strokeDasharray: reference ? "6 4" : undefined,
        opacity: reference || props.selected ? 1 : 0.7,
      }}
    />
  );
}
