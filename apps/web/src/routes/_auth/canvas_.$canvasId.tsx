import { createFileRoute } from "@tanstack/react-router";
import { t } from "@/i18n";
import { CanvasBoardPage } from "@/features/canvas/canvas-board";

export const Route = createFileRoute("/_auth/canvas_/$canvasId")({
  head: () => ({ meta: [{ title: `${t("shell:titles.canvas")} · zetta` }] }),
  component: RouteComponent,
});

function RouteComponent() {
  const { canvasId } = Route.useParams();
  // `key`: opening another canvas starts a new board (and a new socket), not a patched copy of the last one.
  return <CanvasBoardPage key={canvasId} canvasId={canvasId} />;
}
