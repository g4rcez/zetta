import { ActionHint } from "@/components/action-hint";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { uuidv7 } from "@zetta/core/uuid";
import { Suspense, lazy, useState, type FormEvent } from "react";
import { SearchBotSelect } from "@/components/bot-picker-pages";
import { LoadMore } from "@/components/load-more";
import { Button, Input, Select } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { flatItems, pageInfiniteOptions } from "@/lib/page";
import { MentionTextarea } from "../chat/mention";
import { useBotsById } from "../chat/use-bots";

import { ApiError, call, errorMessage, type Bot } from "../chat/chat-client";
import { Empty, Loading, when } from "../shared/ui";
import { LayaOffNote } from "./laya-switch";
import { useLoadError } from "./studio-queries";
import { graphToSteps, stepsToGraph, type Step } from "./workflow-steps";

// The canvas pulls in @xyflow/react: load it only when someone opens it.
const WorkflowCanvas = lazy(() =>
  import("./workflow-canvas").then((m) => ({ default: m.WorkflowCanvas })),
);
import type { ServerGraph } from "./workflow-graph";
import { useTimeFormat } from "@/features/preferences/preferences";

type Flow = { id: string; name: string; version: number };
type TraceItem = {
  node: string;
  type: string;
  botId?: string;
  output?: string;
  error?: string;
  branch?: "then" | "else";
  skipped?: boolean;
  /** The pass of a loop this step ran in (0 is the first). */
  item?: number;
  /** How many tries the step needed, when more than one. */
  attempts?: number;
};
type RunResult = { status: string; trace: TraceItem[] };
type PastRun = {
  id: string;
  status: string;
  trace: TraceItem[];
  workflowVersion: number;
  createdAt: string;
};

const TYPE_KEY = {
  prompt: "studio:step.prompt",
  browse: "studio:step.browse",
  decision: "studio:step.decide",
  condition: "studio:step.condition",
  sources: "studio:step.sources",
  tool: "studio:step.tool",
  approval: "studio:step.approval",
  wait: "studio:step.wait",
  for_each: "studio:step.for_each",
  item_end: "studio:step.item_end",
  end: "studio:step.end",
} as const;
const STEP_TYPES = [
  { kind: "prompt", labelKey: "studio:step.prompt" },
  { kind: "browse", labelKey: "studio:step.browse" },
  { kind: "decision", labelKey: "studio:step.decideLaya" },
  { kind: "condition", labelKey: "studio:step.condition" },
] as const satisfies readonly { kind: Step["kind"]; labelKey: string }[];
const blankStep = (kind: Step["kind"], botId: string): Step =>
  kind === "prompt"
    ? { kind, botId, template: "{{prev}}" }
    : kind === "browse"
      ? { kind, url: "https://" }
      : kind === "decision"
        ? // Not translated: sent to the decision model, and the options name the step's outputs.
          { kind, question: "Which?", options: "yes, no", continueOn: "yes" }
        : { kind, contains: "" };
const RUN_STATUS_KEY = {
  running: "studio:workflows.runStatus.running",
  waiting: "studio:workflows.runStatus.waiting",
  succeeded: "studio:workflows.runStatus.succeeded",
  failed: "studio:workflows.runStatus.failed",
  interrupted: "studio:workflows.runStatus.interrupted",
  cancelled: "studio:workflows.runStatus.cancelled",
} as const;
const runStatus = (status: string) =>
  Object.hasOwn(RUN_STATUS_KEY, status)
    ? t(RUN_STATUS_KEY[status as keyof typeof RUN_STATUS_KEY])
    : status;
const stepType = (type: string) =>
  Object.hasOwn(TYPE_KEY, type) ? t(TYPE_KEY[type as keyof typeof TYPE_KEY]) : type;

function traceState(item: TraceItem): { icon: string; text: string; tone: string } {
  if (item.error)
    return {
      icon: "✗",
      text: t("studio:workflows.trace.failed", { error: item.error.replace(/_/g, " ") }),
      tone: "text-destructive",
    };
  if (item.skipped)
    return { icon: "–", text: t("studio:workflows.trace.skipped"), tone: "text-muted-foreground" };
  if (item.type === "wait") return { icon: "⏸", text: t("studio:workflows.trace.waits"), tone: "" };
  if (item.type === "approval")
    return { icon: "?", text: t("studio:workflows.trace.asked"), tone: "" };
  if (item.attempts && item.attempts > 1)
    return {
      icon: "✓",
      text: t("studio:workflows.trace.doneAfter", { count: item.attempts }),
      tone: "",
    };
  if (item.branch)
    return {
      icon: "↳",
      text:
        item.branch === "then"
          ? t("studio:workflows.trace.matched")
          : t("studio:workflows.trace.notMatched"),
      tone: "",
    };
  return { icon: "✓", text: t("studio:workflows.trace.done"), tone: "" };
}
export function TraceView({ run }: { run: RunResult }) {
  const { t } = useTranslation(["studio"]);
  return (
    <div className="space-y-1">
      <p className="font-medium">{t("workflows.result", { status: runStatus(run.status) })}</p>
      <ol aria-label={t("workflows.stepsThatRan")} className="space-y-1">
        {run.trace.map((item, i) => {
          const s = traceState(item);
          return (
            <li key={i} className="min-w-0 rounded-md border bg-card p-2 text-xs">
              <span className={s.tone}>
                <span aria-hidden>{s.icon} </span>
                {stepType(item.type)}{" "}
                <span className="text-muted-foreground">
                  {item.item !== undefined
                    ? t("workflows.traceNodeItem", { node: item.node, number: item.item + 1 })
                    : t("workflows.traceNode", { node: item.node })}
                </span>
                : {s.text}
              </span>
              {item.output && (
                <details>
                  <summary className="cursor-pointer">{t("workflows.output")}</summary>
                  <pre className="max-w-full whitespace-pre-wrap break-words">
                    {item.output.slice(0, 2000)}
                  </pre>
                </details>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const NO_RUNS: PastRun[] = [];
const RUNS_PAGE = 20;

function RunPanel({ flow }: { flow: Flow }) {
  const { t } = useTranslation(["studio"]);
  const tf = useTimeFormat();
  const [input, setInput] = useState("");
  const [result, setResult] = useState<{ run: RunResult; output: string; replayed: boolean }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const runsKey = ["workflows", flow.id, "runs"];
  const runs = useInfiniteQuery(
    pageInfiniteOptions<PastRun>(runsKey, `/api/workflows/${flow.id}/runs`, { limit: RUNS_PAGE }),
  );
  // A failed first read of the history shows an empty history.
  const past = runs.data ? flatItems(runs.data) : runs.isError ? NO_RUNS : undefined;
  // The count of the loaded runs; "20+" while there are older ones.
  const total = past && `${past.length}${runs.hasNextPage ? "+" : ""}`;
  async function run(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    try {
      setResult(
        await call(`/api/workflows/${flow.id}/run`, "POST", { input, requestKey: uuidv7() }),
      );
      void qc.invalidateQueries({ queryKey: runsKey });
    } catch (x) {
      setError(
        x instanceof ApiError && x.code === "BOT_NOT_READY"
          ? t("workflows.botNotReady", { message: x.message })
          : errorMessage(x),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-2 space-y-2 rounded-md border bg-card p-3">
      <form onSubmit={(e) => void run(e)} className="space-y-1">
        <MentionTextarea
          title={t("workflows.input", { name: flow.name })}
          value={input}
          onChange={setInput}
          rows={2}
        />
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? t("workflows.running") : t("workflows.run")}
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {result && (
        <div role="status" className="space-y-1 text-sm">
          {result.replayed && <p className="text-xs">{t("workflows.replayed")}</p>}
          <TraceView run={result.run} />
          {result.output && (
            <div>
              <p className="font-medium">{t("workflows.finalAnswer")}</p>
              <pre className="max-w-full whitespace-pre-wrap break-words rounded bg-muted p-2 text-xs">
                {result.output}
              </pre>
            </div>
          )}
        </div>
      )}
      <details>
        <summary className="cursor-pointer text-sm">
          {t("workflows.history", { total: total ?? "…" })}
        </summary>
        <ul className="mt-1 space-y-1">
          {past?.map((r) => (
            <li key={r.id} className="rounded-md border bg-card p-2 text-sm">
              <details>
                <summary className="cursor-pointer">
                  {t("workflows.pastRun", {
                    status: runStatus(r.status),
                    when: when(r.createdAt, tf),
                    version: r.workflowVersion,
                  })}
                </summary>
                <TraceView run={r} />
                {r.status === "waiting" && (
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    onClick={() => {
                      call(`/api/workflow-runs/${r.id}/cancel`, "POST")
                        .then(() => qc.invalidateQueries({ queryKey: runsKey }))
                        .catch((x) => setError(errorMessage(x)));
                    }}
                  >
                    {t("workflows.stopRun")}
                  </Button>
                )}
              </details>
            </li>
          ))}
          {past?.length === 0 && (
            <li>
              <Empty>{t("workflows.noRuns")}</Empty>
            </li>
          )}
          {runs.hasNextPage && (
            <LoadMore
              as="li"
              hasMore
              // The history is folded away: only the button loads more.
              trigger="press"
              loading={runs.isFetchingNextPage}
              onMore={() => void runs.fetchNextPage()}
            />
          )}
        </ul>
      </details>
    </div>
  );
}

function Editor({
  bots,
  initial,
  onSaved,
  onCancel,
}: {
  bots: Bot[];
  initial?: { id: string; name: string; version: number; graph: unknown };
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["studio", "common"]);
  const fromGraph = initial ? graphToSteps(initial.graph) : null;
  const [name, setName] = useState(initial?.name ?? "");
  const [steps, setSteps] = useState<Step[]>(fromGraph ?? [blankStep("prompt", bots[0]?.id ?? "")]);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const readOnly = !!initial && !fromGraph;
  const patch = (i: number, p: Partial<Step>) =>
    setSteps((s) => s.map((x, k) => (k === i ? ({ ...x, ...p } as Step) : x)));
  const move = (i: number, d: -1 | 1) =>
    setSteps((s) => {
      const n = [...s],
        j = i + d;
      if (j < 0 || j >= n.length) return s;
      [n[i], n[j]] = [n[j]!, n[i]!];
      return n;
    });
  // A step may name a bot that no loaded page holds.
  const named = useBotsById(steps.map((s) => (s.kind === "prompt" ? s.botId : undefined)));
  const nameOf = (id: string) =>
    named.byId.get(id)?.name ?? bots.find((b) => b.id === id)?.name ?? t("workflows.aBot");
  const describe = (s: Step) =>
    s.kind === "prompt"
      ? t("workflows.askNamed", { name: nameOf(s.botId) })
      : s.kind === "browse"
        ? t("workflows.readPage")
        : s.kind === "decision"
          ? t("workflows.decide")
          : t("workflows.ifAnswerHas", { text: s.contains || "…" });
  const problem = (r: unknown) =>
    (r as { ok: boolean; problems?: unknown[] }).problems
      ?.map((p) => (typeof p === "string" ? p : JSON.stringify(p)))
      .join(" ");

  async function validate() {
    setError(undefined);
    setStatus(undefined);
    try {
      const r = await call<{ ok: boolean; problems?: unknown[] }>(
        "/api/workflows/validate",
        "POST",
        { graph: stepsToGraph(steps) },
      );
      if (r.ok) setStatus(t("workflows.valid"));
      else setError(problem(r) || t("workflows.invalid"));
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    setStatus(undefined);
    try {
      await call("/api/workflows", "POST", {
        name: name.trim(),
        graph: stepsToGraph(steps),
        ...(initial ? { id: initial.id, expectedVersion: initial.version } : {}),
      });
      onSaved();
    } catch (x) {
      setError(
        x instanceof ApiError && x.code === "STALE_VERSION"
          ? t("workflows.stale")
          : errorMessage(x),
      );
    }
  }
  if (readOnly) {
    return (
      <div
        className="space-y-2 rounded-lg border bg-card p-4"
        aria-label={t("workflows.readOnlyRegion")}
      >
        <p className="text-sm">{t("workflows.readOnly")}</p>
        <pre className="max-h-80 max-w-full overflow-auto rounded bg-muted p-2 text-xs">
          {JSON.stringify(initial.graph, null, 2)}
        </pre>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          {t("common:close")}
        </Button>
      </div>
    );
  }
  return (
    <form
      onSubmit={(e) => void save(e)}
      className="space-y-2 rounded-lg border bg-card p-4"
      aria-label={initial ? t("workflows.edit", { name: initial.name }) : t("workflows.new")}
    >
      <Input
        title={t("workflows.name")}
        value={name}
        onChange={(e) => setName(e.target.value)}
        required
        maxLength={120}
      />
      <ol aria-label={t("workflows.flow")} className="flex flex-wrap items-center gap-1 text-xs">
        {steps.map((s, i) => (
          <li key={i} className="flex items-center gap-1">
            <span className="rounded-lg border px-2 py-0.5">
              {i + 1}. {describe(s)}
            </span>
            <span aria-hidden>→</span>
          </li>
        ))}
        <li className="rounded-lg border px-2 py-0.5">{t("workflows.done")}</li>
      </ol>
      {steps.map((s, i) => (
        <fieldset
          key={i}
          className="grid min-w-0 gap-2 rounded-md border bg-card p-3 sm:grid-cols-[10rem_1fr]"
        >
          <legend className="px-1 text-xs">{t("workflows.stepNumber", { number: i + 1 })}</legend>
          <Select
            title={t("workflows.stepType", { number: i + 1 })}
            hiddenLabel
            required={false}
            value={s.kind}
            onChange={(e) =>
              setSteps(
                steps.map((x, k) =>
                  k === i ? blankStep(e.target.value as Step["kind"], bots[0]?.id ?? "") : x,
                ),
              )
            }
            options={STEP_TYPES.map((x) => ({ value: x.kind, label: t(x.labelKey) }))}
          />
          {s.kind === "prompt" && (
            <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
              <SearchBotSelect
                label={t("workflows.stepBot", { number: i + 1 })}
                value={s.botId}
                onChange={(botId) => patch(i, { botId })}
              />
              <Input
                title={t("workflows.stepPrompt", { number: i + 1 })}
                value={s.template}
                onChange={(e) => patch(i, { template: e.target.value })}
              />
            </div>
          )}
          {s.kind === "browse" && (
            <Input
              title={t("workflows.stepAddress", { number: i + 1 })}
              hiddenLabel
              value={s.url}
              onChange={(e) => patch(i, { url: e.target.value })}
            />
          )}
          {s.kind === "decision" && <LayaOffNote />}
          {s.kind === "decision" && (
            <div className="grid gap-2 sm:grid-cols-3">
              <Input
                title={t("workflows.stepQuestion", { number: i + 1 })}
                hiddenLabel
                placeholder={t("workflows.question")}
                value={s.question}
                onChange={(e) => patch(i, { question: e.target.value })}
              />
              <Input
                title={t("workflows.stepOptions", { number: i + 1 })}
                hiddenLabel
                placeholder={t("workflows.options")}
                value={s.options}
                onChange={(e) => patch(i, { options: e.target.value })}
              />
              <Input
                title={t("workflows.stepContinueWhen", { number: i + 1 })}
                hiddenLabel
                placeholder={t("workflows.continueWhen")}
                value={s.continueOn}
                onChange={(e) => patch(i, { continueOn: e.target.value })}
              />
            </div>
          )}
          {s.kind === "condition" && (
            <div className="space-y-1">
              <Input
                title={t("workflows.stepText", { number: i + 1 })}
                hiddenLabel
                placeholder={t("workflows.lookFor")}
                value={s.contains}
                onChange={(e) => patch(i, { contains: e.target.value })}
              />
              <p className="text-xs text-muted-foreground">{t("workflows.conditionHelp")}</p>
            </div>
          )}
          <div className="flex flex-wrap gap-1 sm:col-span-2">
            <ActionHint label={t("workflows.moveUp", { number: i + 1 })}>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={i === 0}
                onClick={() => move(i, -1)}
                aria-label={t("workflows.moveUp", { number: i + 1 })}
              >
                ↑
              </Button>
            </ActionHint>
            <ActionHint label={t("workflows.moveDown", { number: i + 1 })}>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={i === steps.length - 1}
                onClick={() => move(i, 1)}
                aria-label={t("workflows.moveDown", { number: i + 1 })}
              >
                ↓
              </Button>
            </ActionHint>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={steps.length <= 1}
              onClick={() => setSteps(steps.filter((_, k) => k !== i))}
            >
              {t("workflows.removeStep", { number: i + 1 })}
            </Button>
          </div>
        </fieldset>
      ))}
      <p className="text-xs text-muted-foreground">
        {t("workflows.help", { inputToken: "{{input}}", prevToken: "{{prev}}" })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={steps.length >= 15}
          onClick={() => setSteps([...steps, blankStep("prompt", bots[0]?.id ?? "")])}
        >
          {t("workflows.addStep")}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => void validate()}>
          {t("workflows.check")}
        </Button>
        <Button type="submit" size="sm">
          {initial ? t("workflows.saveVersion") : t("workflows.save")}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          {t("common:cancel")}
        </Button>
      </div>
      <p role="status" className="text-sm empty:hidden">
        {status}
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

export function Workflows({ bots, onError }: { bots: Bot[]; onError: (m: string) => void }) {
  const { t } = useTranslation(["studio", "common"]);
  const qc = useQueryClient();
  const list = useInfiniteQuery(pageInfiniteOptions<Flow>(["workflows", "list"], "/api/workflows"));
  useLoadError(list.error, onError);
  const rows = list.data && flatItems(list.data);
  // The whole prefix: the list, the count, the routine form's picker and a saved workflow's own read.
  const reload = () => qc.invalidateQueries({ queryKey: ["workflows"] });
  const [editor, setEditor] = useState<
    { id?: string; name: string; version: number; graph: unknown } | "new"
  >();
  const [canvas, setCanvas] = useState<
    { id: string; name: string; version: number; graph: ServerGraph } | "new"
  >();
  // A click always reads the latest version, because the editor saves with `expectedVersion`.
  const detail = (id: string) =>
    qc.fetchQuery({
      queryKey: ["workflows", id],
      queryFn: () =>
        call<{
          workflow: { id: string; name: string; graph: ServerGraph; version: number };
        }>(`/api/workflows/${id}`).then((r) => r.workflow),
      staleTime: 0,
    });
  async function editCanvas(id: string) {
    try {
      setCanvas(await detail(id));
    } catch (e) {
      onError(errorMessage(e));
    }
  }
  const [running, setRunning] = useState<string>();
  async function edit(id: string) {
    try {
      setEditor(await detail(id));
    } catch (e) {
      onError(errorMessage(e));
    }
  }
  return (
    <section aria-label={t("workflows.region")} className="space-y-3">
      {canvas ? (
        <div className="space-y-2">
          <Button size="sm" variant="outline" onClick={() => setCanvas(undefined)}>
            {t("workflows.closeCanvas")}
          </Button>
          <Suspense fallback={<Loading />}>
            <WorkflowCanvas
              key={canvas === "new" ? "new" : `${canvas.id}-${canvas.version}`}
              bots={bots}
              {...(canvas === "new"
                ? {}
                : {
                    initial: canvas.graph,
                    workflow: { id: canvas.id, name: canvas.name, version: canvas.version },
                  })}
              onError={onError}
              onSaved={() => {
                setCanvas(undefined);
                void reload();
              }}
            />
          </Suspense>
        </div>
      ) : editor ? (
        <Editor
          key={editor === "new" ? "new" : `${editor.id}-${editor.version}`}
          bots={bots}
          {...(editor === "new"
            ? {}
            : {
                initial: {
                  id: editor.id!,
                  name: editor.name,
                  version: editor.version,
                  graph: editor.graph,
                },
              })}
          onCancel={() => setEditor(undefined)}
          onSaved={() => {
            setEditor(undefined);
            void reload();
          }}
        />
      ) : (
        <span className="flex gap-2">
          <Button size="sm" onClick={() => setEditor("new")}>
            {t("workflows.newSteps")}
          </Button>
          {!canvas && (
            <Button size="sm" variant="outline" onClick={() => setCanvas("new")}>
              {t("workflows.newCanvas")}
            </Button>
          )}
        </span>
      )}
      {rows?.length === 0 && <Empty>{t("workflows.empty")}</Empty>}
      <ul className="space-y-1">
        {rows?.map((w) => (
          <li key={w.id} className="min-w-0 rounded-md border bg-card p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words font-medium">
                {w.name}{" "}
                <span className="font-normal text-muted-foreground">
                  {t("workflows.version", { version: w.version })}
                </span>
              </span>
              <span className="flex gap-1">
                <Button size="sm" variant="outline" onClick={() => void edit(w.id)}>
                  {t("common:edit")}
                  <span className="sr-only"> {w.name}</span>
                </Button>
                <Button size="sm" variant="outline" onClick={() => void editCanvas(w.id)}>
                  {t("workflows.canvas")}
                  <span className="sr-only"> {t("workflows.forName", { name: w.name })}</span>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  aria-expanded={running === w.id}
                  onClick={() => setRunning(running === w.id ? undefined : w.id)}
                >
                  {t("workflows.run")}
                  <span className="sr-only"> {w.name}</span>
                </Button>
              </span>
            </div>
            {running === w.id && <RunPanel flow={w} />}
          </li>
        ))}
        {list.hasNextPage && (
          <LoadMore
            as="li"
            hasMore
            loading={list.isFetchingNextPage}
            onMore={() => void list.fetchNextPage()}
          />
        )}
      </ul>
    </section>
  );
}
