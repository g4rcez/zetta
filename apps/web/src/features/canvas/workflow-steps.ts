/** The steps of a saved workflow in the order a run reaches them, for the card a board shows. Pure, so it is tested without a browser. */
export type StepType =
  | "prompt"
  | "browse"
  | "decision"
  | "condition"
  | "sources"
  | "tool"
  | "workflow"
  | "approval"
  | "wait"
  | "for_each"
  | "item_end"
  | "end";
type GraphNode = {
  type: StepType;
  next?: string;
  then?: string;
  else?: string;
  body?: string;
  choices?: Record<string, string>;
};
export type WorkflowGraph = { start: string; nodes: Record<string, GraphNode> };
export type StepLine = { id: string; type: StepType };

/** Where a step goes next, first branch first. A loop's body comes before what follows the loop. */
const nextOf = (n: GraphNode): string[] =>
  [n.body, n.next, n.then, n.else, ...Object.values(n.choices ?? {})].filter(
    (id): id is string => typeof id === "string",
  );

/** Steps from the start, each once, following the first branch before the others; at most `max`. */
export function stepsOf(graph: WorkflowGraph, max = 12): StepLine[] {
  const out: StepLine[] = [];
  const seen = new Set<string>();
  const queue = [graph.start];
  while (queue.length && out.length < max) {
    const id = queue.shift()!;
    const node = graph.nodes[id];
    if (!node || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, type: node.type });
    queue.unshift(...nextOf(node));
  }
  return out;
}

/** Whether the graph has more steps than `stepsOf` listed. */
export const stepCount = (graph: WorkflowGraph) => Object.keys(graph.nodes).length;
