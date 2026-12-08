import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";

import { useTranslation } from "@/i18n";
import { useBots } from "../chat/use-bots";
import { Loading, Modal } from "../shared/ui";
import type { ServerGraph } from "../studio/workflow-graph";

// The editor pulls in the flow library: load it only when someone opens it, as Studio does.
const WorkflowCanvas = lazy(() =>
  import("../studio/workflow-canvas").then((m) => ({ default: m.WorkflowCanvas })),
);

/**
 * Studio's own workflow editor, over the workflow a card on the board points at. There is one editor and one store: a save goes through
 * the same route with the version the person read, so a change made elsewhere in the meantime is refused, not overwritten.
 */
export function WorkflowEditorDialog({
  workflow,
  onClose,
}: {
  workflow: { id: string; name: string; version: number; graph: ServerGraph };
  onClose: () => void;
}) {
  const { t } = useTranslation(["canvas"]);
  const queryClient = useQueryClient();
  const { bots } = useBots();
  const [error, setError] = useState<string>();
  return (
    <Modal title={t("node.workflowEdit")} onClose={onClose}>
      <div className="h-[min(78vh,680px)] w-[min(94vw,1100px)]">
        {error ? (
          <p role="alert" className="mb-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <Suspense fallback={<Loading />}>
          <WorkflowCanvas
            bots={bots}
            initial={workflow.graph}
            workflow={{ id: workflow.id, name: workflow.name, version: workflow.version }}
            onError={setError}
            onSaved={() => {
              void queryClient.invalidateQueries({ queryKey: ["workflows"] });
              onClose();
            }}
          />
        </Suspense>
      </div>
    </Modal>
  );
}
