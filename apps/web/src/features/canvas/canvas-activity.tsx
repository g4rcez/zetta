import { useQuery } from "@tanstack/react-query";
import type { CanvasNodeRow } from "@zetta/core/canvas";

import { useTranslation } from "@/i18n";
import { pollEvery } from "@/lib/query-policy";
import { call } from "../chat/chat-client";
import { relativeTime } from "../shared/relative-time";
import { RUN_STATUS_KEY, type Run } from "../routines/routines";
import { runOrigin } from "../routines/routine-triggers";
import { isWorkflowStatus, WORKFLOW_STATUS_KEY } from "./nodes/workflow-node";

/** Runs shown for each workflow or routine on the board, and how often the panel looks again while it is open. */
const RUNS_SHOWN = 5;
const LOOK_AGAIN_MS = 4_000;
type FlowRun = { id: string; status: string; createdAt: string };

/** What a board's automations have been doing: the latest runs of the workflows and routines on it. */
export function nodesWithRuns(nodes: readonly CanvasNodeRow[]) {
  return nodes.filter((n) => (n.kind === "workflow" || n.kind === "routine") && n.refId);
}

function WorkflowRuns({ id }: { id: string }) {
  const { t } = useTranslation(["canvas", "studio"]);
  const runs = useQuery({
    queryKey: ["workflows", id, "runs", "activity"],
    queryFn: () =>
      call<{ items: FlowRun[] }>(`/api/workflows/${id}/runs?limit=${RUNS_SHOWN}`).then(
        (r) => r.items,
      ),
    refetchInterval: () => pollEvery(LOOK_AGAIN_MS, 60_000, true),
  });
  if (runs.isError)
    return (
      <p role="alert" className="text-destructive">
        {t("activity.failed")}
      </p>
    );
  if (!runs.data?.length) return <p className="text-muted-foreground">{t("activity.none")}</p>;
  return (
    <ul className="grid gap-1">
      {runs.data.map((r) => (
        <li key={r.id} className="flex items-baseline justify-between gap-2">
          <span>{isWorkflowStatus(r.status) ? t(WORKFLOW_STATUS_KEY[r.status]) : r.status}</span>
          <span className="shrink-0 text-muted-foreground">{relativeTime(r.createdAt)}</span>
        </li>
      ))}
    </ul>
  );
}

function RoutineRuns({ id }: { id: string }) {
  const { t } = useTranslation(["canvas", "routines"]);
  const runs = useQuery({
    queryKey: ["routines", id, "runs", "activity"],
    queryFn: () =>
      call<{ items: Run[] }>(`/api/routines/${id}/runs?limit=${RUNS_SHOWN}`).then((r) => r.items),
    refetchInterval: () => pollEvery(LOOK_AGAIN_MS, 60_000, true),
  });
  if (runs.isError)
    return (
      <p role="alert" className="text-destructive">
        {t("activity.failed")}
      </p>
    );
  if (!runs.data?.length) return <p className="text-muted-foreground">{t("activity.none")}</p>;
  return (
    <ul className="grid gap-1.5">
      {runs.data.map((r) => (
        <li key={r.id}>
          <div className="flex items-baseline justify-between gap-2">
            <span>{t(RUN_STATUS_KEY[r.status])}</span>
            <span className="shrink-0 text-muted-foreground">{relativeTime(r.startedAt)}</span>
          </div>
          <p className="truncate text-muted-foreground">{runOrigin(r)}</p>
        </li>
      ))}
    </ul>
  );
}

function Group({ node }: { node: CanvasNodeRow }) {
  const { t } = useTranslation(["canvas"]);
  const title =
    typeof node.data.title === "string" && node.data.title
      ? node.data.title
      : t(node.kind === "workflow" ? "node.workflow" : "node.routine");
  return (
    <section className="space-y-1.5 border-b p-3 text-xs">
      <h3 className="truncate font-medium">{title}</h3>
      {node.kind === "workflow" ? (
        <WorkflowRuns id={node.refId!} />
      ) : (
        <RoutineRuns id={node.refId!} />
      )}
    </section>
  );
}

/** The panel at the side of the board: the runs of every workflow and routine on it, kept fresh while it is open. */
export function ActivityPanel({ nodes }: { nodes: readonly CanvasNodeRow[] }) {
  const { t } = useTranslation(["canvas"]);
  const shown = nodesWithRuns(nodes);
  return (
    <aside
      aria-label={t("activity.title")}
      className="flex w-72 shrink-0 flex-col overflow-y-auto border-l bg-background"
    >
      <h2 className="border-b px-3 py-2 text-sm font-medium">{t("activity.title")}</h2>
      {shown.length ? (
        shown.map((n) => <Group key={n.id} node={n} />)
      ) : (
        <p className="p-3 text-xs text-muted-foreground">{t("activity.empty")}</p>
      )}
    </aside>
  );
}
