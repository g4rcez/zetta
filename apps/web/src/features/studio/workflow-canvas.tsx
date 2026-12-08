import { uuidv7 } from "@zetta/core/uuid";
import "@xyflow/react/dist/style.css";
import {
  addEdge,
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type NodeProps,
} from "@xyflow/react";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { routinesQueries } from "../routines/routines-api";
import { SearchBotSelect } from "@/components/bot-picker-pages";
import { Button, Input, Select } from "@/components/ui";
import { t as translate, useTranslation } from "@/i18n";

import { ApiError, call, errorMessage, type Bot } from "../chat/chat-client";
import { useTheme } from "../../components/theme-provider";

import {
  flowToGraph,
  freshId,
  graphToFlow,
  handlesOf,
  hasRetry,
  KIND_KEY,
  localProblems,
  newNode,
  parseArgs,
  type FlowNode,
  type NodeData,
  type NodeKind,
  type ServerGraph,
  type ToolKind,
} from "./workflow-graph";

const STATE_STYLE: Record<string, string> = {
  done: "border-success",
  failed: "border-destructive",
  skipped: "opacity-50",
  waiting: "border-dashed",
};
/** The names of the outputs of a step on the canvas. */
const HANDLE_KEY = {
  body: "studio:canvas.handle.body",
  next: "studio:canvas.handle.next",
  // oxlint-disable-next-line unicorn/no-thenable
  then: "studio:canvas.handle.whenTrue",
  else: "studio:canvas.handle.whenFalse",
} as const;
/** The same outputs by their own name. */
const PORT_KEY = {
  body: "studio:canvas.port.body",
  next: "studio:canvas.port.next",
  // oxlint-disable-next-line unicorn/no-thenable
  then: "studio:canvas.port.whenTrue",
  else: "studio:canvas.port.whenFalse",
} as const;
const isPort = (handle: string): handle is keyof typeof PORT_KEY => Object.hasOwn(PORT_KEY, handle);
/** An output of a step as it is named: a fixed one in words, a decision's choice as typed. */
const handleName = (handle: string) =>
  isPort(handle) ? translate(HANDLE_KEY[handle]) : handle.replace("choice:", "");
const portName = (handle: string) =>
  isPort(handle)
    ? translate(PORT_KEY[handle])
    : handle.startsWith("choice:")
      ? translate("studio:canvas.choiceOutput", { name: handle.slice("choice:".length) })
      : handle;
const RUN_RESULT_KEY = {
  done: "studio:canvas.runResult.done",
  failed: "studio:canvas.runResult.failed",
  skipped: "studio:canvas.runResult.skipped",
  waiting: "studio:canvas.runResult.waiting",
} as const;
const STATE_KEY = {
  done: "studio:canvas.state.done",
  failed: "studio:canvas.state.failed",
  skipped: "studio:canvas.state.skipped",
  waiting: "studio:canvas.state.waiting",
} as const;
const RAN_KEY = {
  succeeded: "studio:canvas.ran.succeeded",
  failed: "studio:canvas.ran.failed",
  interrupted: "studio:canvas.ran.interrupted",
  cancelled: "studio:canvas.ran.cancelled",
  running: "studio:canvas.ran.running",
} as const;
const ranText = (status: string) =>
  Object.hasOwn(RAN_KEY, status)
    ? translate(RAN_KEY[status as keyof typeof RAN_KEY])
    : translate("studio:canvas.ran.other", { status });
const DIRECTION_KEY = {
  up: "studio:canvas.flowLibrary.direction.up",
  down: "studio:canvas.flowLibrary.direction.down",
  left: "studio:canvas.flowLibrary.direction.left",
  right: "studio:canvas.flowLibrary.direction.right",
} as const;
/** The words @xyflow/react itself puts on the canvas. */
const flowLabels = () => ({
  "node.a11yDescription.default": translate("studio:canvas.flowLibrary.nodeHelp"),
  "node.a11yDescription.keyboardDisabled": translate("studio:canvas.flowLibrary.nodeKeyboardHelp"),
  "node.a11yDescription.ariaLiveMessage": ({
    direction,
    x,
    y,
  }: {
    direction: string;
    x: number;
    y: number;
  }) =>
    translate("studio:canvas.flowLibrary.moved", {
      direction: Object.hasOwn(DIRECTION_KEY, direction)
        ? translate(DIRECTION_KEY[direction as keyof typeof DIRECTION_KEY])
        : direction,
      x,
      y,
    }),
  "edge.a11yDescription.default": translate("studio:canvas.flowLibrary.edgeHelp"),
  "controls.ariaLabel": translate("studio:canvas.flowLibrary.controls"),
  "controls.zoomIn.ariaLabel": translate("studio:canvas.flowLibrary.zoomIn"),
  "controls.zoomOut.ariaLabel": translate("studio:canvas.flowLibrary.zoomOut"),
  "controls.fitView.ariaLabel": translate("studio:canvas.flowLibrary.fitView"),
  "controls.interactive.ariaLabel": translate("studio:canvas.flowLibrary.interactive"),
  "minimap.ariaLabel": translate("studio:canvas.flowLibrary.miniMap"),
  "handle.ariaLabel": translate("studio:canvas.flowLibrary.handle"),
});
const summaryOf = (data: NodeData) =>
  data.kind === "prompt"
    ? (data.template ?? "").slice(0, 40)
    : data.kind === "browse"
      ? data.url
      : data.kind === "decision"
        ? data.question
        : data.kind === "condition"
          ? translate("studio:canvas.contains", { text: data.contains ?? "" })
          : data.kind === "tool"
            ? `${data.tool || "…"} (${data.toolKind ?? "plugin"} ${data.target || "…"})`
            : data.kind === "workflow"
              ? ""
              : data.kind === "approval"
                ? data.message
                : data.kind === "wait"
                  ? data.until
                    ? translate("studio:canvas.until", { time: data.until })
                    : `${data.seconds ?? 0} s`
                  : data.kind === "for_each"
                    ? translate(
                        data.items === "json" ? "studio:canvas.perEntry" : "studio:canvas.perLine",
                      )
                    : "";

function ZettaNode({ data, selected }: NodeProps<FlowNode>) {
  const { t } = useTranslation(["studio"]);
  const handles = handlesOf(data);
  const summary = summaryOf(data);
  return (
    <div
      className={`min-w-40 rounded border bg-card px-3 py-2 text-xs shadow ${selected ? "ring-2 ring-primary" : ""} ${data.state ? STATE_STYLE[data.state] : ""}`}
    >
      <Handle type="target" position={Position.Left} aria-label={t("canvas.input")} />
      <p className="font-medium">
        {t(KIND_KEY[data.kind])}{" "}
        {data.isStart && (
          <span className="rounded bg-primary px-1 text-primary-foreground">
            {t("canvas.start")}
          </span>
        )}
      </p>
      {summary && <p className="max-w-48 truncate text-muted-foreground">{summary}</p>}
      {data.state && <p aria-label={t(RUN_RESULT_KEY[data.state])}>{t(STATE_KEY[data.state])}</p>}
      {handles.map((h, i) => (
        <div key={h} className="relative mt-1 flex justify-end text-xs text-muted-foreground">
          {handles.length > 1 && <span className="pr-2">{handleName(h)}</span>}
          <Handle
            type="source"
            id={h}
            position={Position.Right}
            style={
              handles.length > 1
                ? {
                    top: "auto",
                    bottom: "auto",
                    position: "relative",
                    transform: "none",
                    marginTop: i === 0 ? 0 : 2,
                  }
                : undefined
            }
            aria-label={t("canvas.output", { name: portName(h) })}
          />
        </div>
      ))}
    </div>
  );
}
const nodeTypes = { zetta: ZettaNode };
type Trace = { node: string; type?: string; error?: string; skipped?: boolean }[];

function Editor({
  bots,
  initial,
  workflow,
  onSaved,
  onError,
}: {
  bots: Bot[];
  initial: ServerGraph;
  workflow?: { id: string; name: string; version: number };
  onSaved: () => void;
  onError: (m: string) => void;
}) {
  const { t } = useTranslation(["studio"]);
  const { resolvedTheme } = useTheme();
  // The other workflows, for the step that runs one.
  const flows = useQuery(routinesQueries.flows());
  const seed = useMemo(() => graphToFlow(initial), [initial]);
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(seed.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(seed.edges);
  const [start, setStart] = useState(initial.start);
  const [name, setName] = useState(workflow?.name ?? "");
  const [selectedId, setSelectedId] = useState<string>();
  const [problems, setProblems] = useState<string[]>([]);
  const [info, setInfo] = useState<string>();
  const selected = nodes.find((n) => n.id === selectedId);

  const graph = useCallback(
    () =>
      flowToGraph(
        nodes.map((n) => ({ ...n, data: { ...n.data, state: undefined, isStart: undefined } })),
        edges,
        start,
      ),
    [nodes, edges, start],
  );
  const patch = (id: string, p: Partial<NodeData>) =>
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...p } } : n)));
  const onConnect = useCallback(
    (c: Connection) =>
      setEdges((es) =>
        addEdge(
          {
            ...c,
            id: `${c.source}:${c.sourceHandle ?? "next"}`,
            label: c.sourceHandle
              ? isPort(c.sourceHandle)
                ? translate(PORT_KEY[c.sourceHandle])
                : c.sourceHandle.replace("choice:", "")
              : undefined,
          },
          es.filter((e) => !(e.source === c.source && e.sourceHandle === c.sourceHandle)),
        ),
      ),
    [setEdges],
  );
  const add = (kind: NodeKind) => {
    const id = freshId(nodes.map((n) => n.id));
    const x = 40 + (nodes.length % 3) * 280,
      y = 40 + Math.floor(nodes.length / 3) * 150;
    setNodes((ns) => [...ns, newNode(id, kind, { x, y }, bots[0]?.id ?? "")]);
    if (nodes.length === 0) setStart(id);
    setSelectedId(id);
  };
  const remove = () => {
    if (!selectedId) return;
    setNodes((ns) => ns.filter((n) => n.id !== selectedId));
    setEdges((es) => es.filter((e) => e.source !== selectedId && e.target !== selectedId));
    if (start === selectedId) setStart(nodes.find((n) => n.id !== selectedId)?.id ?? "");
    setSelectedId(undefined);
  };
  const marked = nodes.map((n) => ({ ...n, data: { ...n.data, isStart: n.id === start } }));

  async function validate() {
    const g = graph();
    const badArgs = nodes
      .filter((n) => n.data.kind === "tool" && parseArgs(n.data.argsText) === undefined)
      .map((n) => t("canvas.badArgs", { id: n.id }));
    const local = [...badArgs, ...localProblems(g)];
    if (local.length) {
      setProblems(local);
      return false;
    }
    try {
      const r = await call<{ ok: boolean; problems?: string[] }>(
        "/api/workflows/validate",
        "POST",
        { graph: g },
      );
      setProblems(r.ok ? [] : (r.problems ?? []));
      if (r.ok) setInfo(t("canvas.valid"));
      return r.ok;
    } catch (e) {
      onError(errorMessage(e));
      return false;
    }
  }
  async function save() {
    setInfo(undefined);
    if (!name.trim()) {
      setProblems([t("canvas.needsName")]);
      return;
    }
    if (!(await validate())) return;
    try {
      await call("/api/workflows", "POST", {
        ...(workflow ? { id: workflow.id, expectedVersion: workflow.version } : {}),
        name: name.trim(),
        graph: graph(),
      });
      setInfo(t("form.saved"));
      onSaved();
    } catch (e) {
      if (e instanceof ApiError && e.code === "STALE_VERSION") setProblems([t("canvas.stale")]);
      else onError(errorMessage(e));
    }
  }
  async function run() {
    if (!workflow) {
      setInfo(t("canvas.saveFirst"));
      return;
    }
    try {
      const r = await call<{ run: { status: string; trace: Trace } }>(
        `/api/workflows/${workflow.id}/run`,
        "POST",
        { input: "", requestKey: uuidv7() },
      );
      const byNode = new Map(r.run.trace.map((t) => [t.node, t]));
      // A run that is waiting stopped at its last step (a wait, or a question for you): that one is drawn as waiting.
      const last = r.run.status === "waiting" ? r.run.trace.at(-1)?.node : undefined;
      setNodes((ns) =>
        ns.map((n) => {
          const ran = byNode.get(n.id);
          return {
            ...n,
            data: {
              ...n.data,
              state: !ran
                ? undefined
                : ran.error
                  ? "failed"
                  : ran.skipped
                    ? "skipped"
                    : n.id === last
                      ? "waiting"
                      : "done",
            },
          };
        }),
      );
      setInfo(r.run.status === "waiting" ? t("canvas.waiting") : ranText(r.run.status));
    } catch (e) {
      onError(errorMessage(e));
    }
  }

  return (
    <div className="space-y-2" aria-label={t("canvas.editor")}>
      <div className="flex flex-wrap items-end gap-2">
        <Input
          title={t("canvas.name")}
          container="w-56"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={120}
        />
        {(Object.keys(KIND_KEY) as NodeKind[]).map((k) => (
          <Button key={k} size="sm" variant="outline" type="button" onClick={() => add(k)}>
            + {t(KIND_KEY[k])}
          </Button>
        ))}
      </div>
      <div className="h-[420px] rounded border" role="application" aria-label={t("canvas.flow")}>
        <ReactFlow
          colorMode={resolvedTheme === "light" ? "light" : "dark"}
          ariaLabelConfig={flowLabels()}
          nodes={marked}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={(_, n) => setSelectedId(n.id)}
          onPaneClick={() => setSelectedId(undefined)}
          fitView
          deleteKeyCode={["Backspace", "Delete"]}
        >
          <Background />
          <Controls />
          <MiniMap pannable zoomable />
        </ReactFlow>
      </div>
      {selected && (
        <fieldset
          className="grid gap-2 rounded-lg border bg-card p-4 sm:grid-cols-2"
          aria-label={t("canvas.editStep", { kind: t(KIND_KEY[selected.data.kind]) })}
        >
          <legend className="px-1 text-sm">
            {t("canvas.stepTitle", { kind: t(KIND_KEY[selected.data.kind]), id: selected.id })}
          </legend>
          {selected.data.kind === "prompt" && (
            <>
              <SearchBotSelect
                label={t("canvas.bot")}
                value={selected.data.botId}
                onChange={(botId) => patch(selected.id, { botId })}
              />
              <Input
                title={t("canvas.instruction", { prevToken: "{{prev}}", inputToken: "{{input}}" })}
                value={selected.data.template}
                onChange={(e) => patch(selected.id, { template: e.target.value })}
              />
            </>
          )}
          {selected.data.kind === "browse" && (
            <Input
              title={t("canvas.webAddress")}
              container="sm:col-span-2"
              value={selected.data.url}
              onChange={(e) => patch(selected.id, { url: e.target.value })}
            />
          )}
          {selected.data.kind === "condition" && (
            <Input
              title={t("canvas.continueWhen")}
              container="sm:col-span-2"
              value={selected.data.contains}
              onChange={(e) => patch(selected.id, { contains: e.target.value })}
            />
          )}
          {selected.data.kind === "decision" && (
            <>
              <Input
                title={t("canvas.question")}
                value={selected.data.question}
                onChange={(e) => patch(selected.id, { question: e.target.value })}
              />
              <Input
                title={t("canvas.choices")}
                value={(selected.data.choices ?? []).join(", ")}
                onChange={(e) => {
                  const choices = e.target.value
                    .split(",")
                    .map((x) => x.trim())
                    .filter(Boolean)
                    .slice(0, 12);
                  patch(selected.id, { choices });
                  setEdges((es) =>
                    es.filter(
                      (x) =>
                        x.source !== selected.id ||
                        choices.includes((x.sourceHandle ?? "").replace("choice:", "")),
                    ),
                  );
                }}
              />
            </>
          )}
          {selected.data.kind === "tool" && (
            <>
              <SearchBotSelect
                label={t("canvas.toolBot")}
                value={selected.data.botId}
                onChange={(botId) => patch(selected.id, { botId })}
              />
              <Select
                title={t("canvas.toolKind")}
                required={false}
                value={selected.data.toolKind ?? "plugin"}
                onChange={(e) => patch(selected.id, { toolKind: e.target.value as ToolKind })}
                options={[
                  { value: "plugin", label: t("canvas.toolKindOption.plugin") },
                  { value: "mcp", label: t("canvas.toolKindOption.mcp") },
                  { value: "app", label: t("canvas.toolKindOption.app") },
                  { value: "zetta", label: t("canvas.toolKindOption.zetta") },
                ]}
              />
              <Input
                title={t("canvas.toolTarget")}
                value={selected.data.target ?? ""}
                onChange={(e) => patch(selected.id, { target: e.target.value })}
              />
              <Input
                title={t("canvas.toolName")}
                value={selected.data.tool ?? ""}
                onChange={(e) => patch(selected.id, { tool: e.target.value })}
              />
              <Input
                title={t("canvas.toolArgs", {
                  prevToken: "{{prev}}",
                  inputToken: "{{input}}",
                  itemToken: "{{item}}",
                  stepsToken: "{{steps.id}}",
                })}
                container="sm:col-span-2"
                value={selected.data.argsText ?? "{}"}
                onChange={(e) => patch(selected.id, { argsText: e.target.value })}
              />
              <p className="text-xs text-muted-foreground sm:col-span-2">{t("canvas.toolNote")}</p>
            </>
          )}
          {selected.data.kind === "approval" && (
            <Input
              title={t("canvas.approvalMessage")}
              container="sm:col-span-2"
              value={selected.data.message ?? ""}
              maxLength={500}
              onChange={(e) => patch(selected.id, { message: e.target.value })}
            />
          )}
          {selected.data.kind === "wait" && (
            <>
              <Input
                title={t("canvas.waitSeconds")}
                type="number"
                min={1}
                max={604800}
                value={selected.data.until ? "" : String(selected.data.seconds ?? "")}
                onChange={(e) => {
                  const seconds = Number(e.target.value);
                  patch(selected.id, {
                    seconds:
                      Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : undefined,
                    until: undefined,
                  });
                }}
              />
              <Input
                title={t("canvas.waitUntil")}
                value={selected.data.until ?? ""}
                onChange={(e) =>
                  patch(
                    selected.id,
                    e.target.value
                      ? { until: e.target.value, seconds: undefined }
                      : { until: undefined },
                  )
                }
              />
            </>
          )}
          {selected.data.kind === "workflow" && (
            <>
              <Select
                title={t("canvas.subflow")}
                required={false}
                value={selected.data.workflowId ?? ""}
                onChange={(e) => patch(selected.id, { workflowId: e.target.value })}
                options={[
                  { value: "", label: t("canvas.subflowPick") },
                  ...(flows.data ?? [])
                    .filter((f) => f.id !== workflow?.id)
                    .map((f) => ({ value: f.id, label: f.name })),
                ]}
              />
              <p className="text-xs text-muted-foreground sm:col-span-2">
                {t("canvas.subflowHelp")}
              </p>
            </>
          )}
          {selected.data.kind === "for_each" && (
            <>
              <Select
                title={t("canvas.split")}
                required={false}
                value={selected.data.items ?? "lines"}
                onChange={(e) => patch(selected.id, { items: e.target.value as "lines" | "json" })}
                options={[
                  { value: "lines", label: t("canvas.splitLines") },
                  { value: "json", label: t("canvas.splitJson") },
                ]}
              />
              <Input
                title={t("canvas.maxItems")}
                type="number"
                min={1}
                max={20}
                value={String(selected.data.max ?? 20)}
                onChange={(e) =>
                  patch(selected.id, {
                    max: Math.min(20, Math.max(1, Math.round(Number(e.target.value) || 20))),
                  })
                }
              />
              <p className="text-xs text-muted-foreground sm:col-span-2">
                {t("canvas.loopHelp", { itemToken: "{{item}}" })}
              </p>
            </>
          )}
          {hasRetry(selected.data.kind) && (
            <>
              <Input
                title={t("canvas.retries")}
                type="number"
                min={0}
                max={3}
                value={String(selected.data.retryMax ?? 0)}
                onChange={(e) =>
                  patch(selected.id, {
                    retryMax: Math.min(3, Math.max(0, Math.round(Number(e.target.value) || 0))),
                  })
                }
              />
              {(selected.data.retryMax ?? 0) > 0 && (
                <Input
                  title={t("canvas.retryDelay")}
                  type="number"
                  min={0}
                  max={60000}
                  value={String(selected.data.retryDelayMs ?? 1000)}
                  onChange={(e) =>
                    patch(selected.id, {
                      retryDelayMs: Math.min(
                        60000,
                        Math.max(0, Math.round(Number(e.target.value) || 0)),
                      ),
                    })
                  }
                />
              )}
            </>
          )}
          <div className="flex gap-2 sm:col-span-2">
            <Button
              size="sm"
              variant="outline"
              type="button"
              onClick={() => setStart(selected.id)}
              disabled={start === selected.id}
            >
              {t("canvas.makeStart")}
            </Button>
            <Button size="sm" variant="destructive" type="button" onClick={remove}>
              {t("canvas.deleteStep")}
            </Button>
          </div>
        </fieldset>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="button" onClick={() => void save()}>
          {t("canvas.saveWorkflow")}
        </Button>
        <Button size="sm" variant="outline" type="button" onClick={() => void validate()}>
          {t("canvas.check")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          type="button"
          onClick={() => void run()}
          disabled={!workflow}
        >
          {t("canvas.run")}
        </Button>
      </div>
      {problems.length > 0 && (
        <ul role="alert" className="list-disc pl-5 text-sm text-destructive">
          {problems.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
      {info && (
        <p role="status" className="text-sm">
          {info}
        </p>
      )}
    </div>
  );
}

export function WorkflowCanvas(props: {
  bots: Bot[];
  initial?: ServerGraph;
  workflow?: { id: string; name: string; version: number };
  onSaved: () => void;
  onError: (m: string) => void;
}) {
  return (
    <ReactFlowProvider>
      <Editor {...props} initial={props.initial ?? { start: "", nodes: {} }} />
    </ReactFlowProvider>
  );
}
