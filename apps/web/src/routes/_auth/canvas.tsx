import { createFileRoute } from "@tanstack/react-router";
import { t } from "@/i18n";
import { CanvasPage } from "@/features/canvas/canvas-page";
import { parseCanvasSearch } from "@/features/canvas/canvas-filters";

export const Route = createFileRoute("/_auth/canvas")({
  head: () => ({ meta: [{ title: `${t("shell:titles.canvas")} · zetta` }] }),
  component: RouteComponent,
  validateSearch: parseCanvasSearch,
});

function RouteComponent() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <CanvasPage
      search={search}
      onSearch={(next, opts) => void navigate({ search: next, replace: opts?.replace ?? false })}
    />
  );
}
